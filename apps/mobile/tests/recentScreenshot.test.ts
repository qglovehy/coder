import assert from 'node:assert/strict'
import test from 'node:test'
import {
  readRecentScreenshot,
  requestScreenshotPermission,
  screenshotSupported,
} from '../src/services/recentScreenshot'

const now = 1800000000000
const screenshot = {
  _id: '42',
  _display_name: 'Screenshot_20261003.png',
  _size: '1000',
  mime_type: 'image/png',
  date_added: String((now - 1000) / 1000),
}

/** 模拟原生相册边界，记录是否查询和关闭游标。
 * @param context 测试生命周期。
 * @param rows 系统相册提供的元数据行。
 * @param granted 是否授予完整相册权限。
 * @param version Android SDK 版本。
 */
function mockGallery(
  context: test.TestContext,
  rows: Record<string, string>[],
  granted = true,
  version = 34,
) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'plus')
  const calls = {
    queries: 0,
    closed: 0,
    requested: [] as string[],
    permission: '',
    failRead: false,
  }
  let index = -1
  let column = ''

  context.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'plus', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'plus')
    }
  })

  Object.defineProperty(globalThis, 'plus', {
    configurable: true,
    value: {
      os: { name: 'Android' },
      android: {
        importClass: () => ({ SDK_INT: version }),
        runtimeMainActivity: () => 'activity',
        requestPermissions: (
          permissions: string[],
          done: (result: { granted: string[] }) => void,
        ) => {
          calls.requested = permissions

          done({
            granted: granted
              ? permissions
              : ['android.permission.READ_MEDIA_VISUAL_USER_SELECTED'],
          })
        },
        invoke: (_object: unknown, method: string, ...args: unknown[]) => {
          switch (method) {
            case 'checkSelfPermission': {
              calls.permission = String(args[0])

              return granted ? 0 : -1
            }
            case 'getContentResolver':
              return 'resolver'
            case 'parse':
              return args[0]
            case 'query': {
              calls.queries++

              assert.equal(args[2], 'date_added >= ' + (now / 1000 - 120))

              return 'cursor'
            }
            case 'moveToNext':
              return ++index < rows.length
            case 'getColumnIndex': {
              column = String(args[0])

              return column in rows[index] ? 0 : -1
            }
            case 'getString': {
              if (calls.failRead) {
                throw new Error('相册暂时不可用')
              }

              return rows[index][column]
            }
            case 'close': {
              calls.closed++

              return undefined
            }
            default:
              throw new Error('Unexpected native call: ' + method)
          }
        },
      },
    },
  })

  return calls
}

test('读取最近截图只返回元数据，缺少路径列时也可识别，并关闭游标', (context) => {
  const calls = mockGallery(context, [screenshot])

  assert.deepEqual(readRecentScreenshot(now), {
    id: '42:' + (now - 1000),
    uri: 'content://media/external/images/media/42',
    name: screenshot._display_name,
    createdAt: now - 1000,
  })

  assert.equal(calls.queries, 1)

  assert.equal(calls.closed, 1)

  assert.deepEqual(calls.requested, [])
})

test('跳过普通照片、旧截图、未来时间、未保存完和超限图片', (context) => {
  const calls = mockGallery(context, [
    { ...screenshot, _display_name: 'IMG_001.png' },
    { ...screenshot, date_added: String(now / 1000 - 121) },
    { ...screenshot, date_added: String(now / 1000 + 10) },
    { ...screenshot, date_added: 'invalid' },
    { ...screenshot, _size: '0' },
    { ...screenshot, _size: String(21 * 1024 * 1024) },
    { ...screenshot, mime_type: 'video/mp4' },
    {
      ...screenshot,
      _display_name: 'image.png',
      relative_path: 'Pictures/Screenshots/',
    },
  ])

  assert.equal(readRecentScreenshot(now)?.name, 'image.png')

  assert.equal(calls.closed, 1)
})

test('拒绝或部分相册授权时不查询，也不自动请求权限', async (context) => {
  const calls = mockGallery(context, [screenshot], false)

  assert.equal(readRecentScreenshot(now), null)

  assert.equal(calls.queries, 0)

  assert.deepEqual(calls.requested, [])

  await assert.rejects(
    requestScreenshotPermission(),
    new RegExp('仅授权部分照片'),
  )

  assert.deepEqual(calls.requested, [
    'android.permission.READ_MEDIA_IMAGES',
    'android.permission.READ_MEDIA_VISUAL_USER_SELECTED',
    'android.permission.READ_MEDIA_AUDIO',
  ])
})

test('Android 12 使用旧相册权限，已经授权时开启提醒不重复申请', async (context) => {
  const calls = mockGallery(context, [screenshot], true, 32)

  assert.ok(readRecentScreenshot(now))

  assert.equal(calls.permission, 'android.permission.READ_EXTERNAL_STORAGE')

  assert.deepEqual(calls.requested, [])

  await requestScreenshotPermission()

  assert.deepEqual(calls.requested, [])
})

test('非 Android 环境不访问相册，保留手动添加入口', (context) => {
  mockGallery(context, [])

  Object.defineProperty(globalThis, 'plus', {
    configurable: true,
    value: undefined,
  })

  assert.equal(screenshotSupported(), false)

  assert.equal(readRecentScreenshot(now), null)
})

test('相册读取异常仍关闭游标，错误交给提醒界面处理', (context) => {
  const calls = mockGallery(context, [screenshot])

  calls.failRead = true

  assert.throws(() => readRecentScreenshot(now), new RegExp('相册暂时不可用'))

  assert.equal(calls.closed, 1)
})
