import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureAndroidShare,
  sharedError,
  sharedText,
  takeSharedFiles,
} from '../src/services/incomingShares'
import { parseShareArguments } from '../src/services/shareArguments'

interface ShareIntent {
  action: string
  uris?: string[]
  clip?: string[]
  data?: string
  text?: string
  mime?: string
}

/** 模拟原生分享边界，保留复制顺序和 Intent 消费行为。
 * @param context 当前测试上下文。
 * @param intent 系统当前 Intent。
 * @param raw DCloud 序列化的分享参数。
 */
function mockAndroid(context: test.TestContext, intent: ShareIntent, raw = '') {
  const reads: string[] = []
  const runtime = { arguments: raw }
  const activity = { id: 'activity' }
  const native = {
    os: { name: 'Android' },
    runtime,
    io: { convertLocalFileSystemURL: () => '/private/doc/' },
    android: {
      runtimeMainActivity: () => activity,
      newObject: (name: string) => ({ id: name }),
      invoke: (object: unknown, method: string, ...args: unknown[]) => {
        switch (method) {
          case 'getIntent':
            return intent
          case 'getAction':
            return intent.action
          case 'getParcelableExtra':
            return intent.uris?.[0]
          case 'getParcelableArrayListExtra':
            return intent.uris
          case 'getData':
            return intent.data
          case 'getClipData':
            return intent.clip
          case 'size':
          case 'getItemCount':
            return (object as string[]).length
          case 'get':
          case 'getItemAt':
            return (object as string[])[Number(args[0])]
          case 'getUri':
          case 'parse':
            return method === 'parse' ? args[0] : object
          case 'getCharSequenceExtra':
            return intent.text || ''
          case 'getType':
            return object === intent ? intent.mime : 'image/png'
          case 'getScheme':
            return 'content'
          case 'query':
            return null
          case 'openInputStream':
            // 分享读取时仍须保留原始 Intent 的授权信息。
            assert.equal(
              intent.action === 'android.intent.action.MAIN' &&
                !!intent.uris?.length,
              false,
            )

            reads.push(String(args[0]))

            return { id: 'stream' }
          case 'newChannel':
          case 'getChannel':
            return { id: 'channel' }
          case 'transferFrom':
            return Number(args[1]) === 0 ? 12 : 0
          case 'length':
            return 12
          case 'setAction':
            intent.action = String(args[0])

            return undefined
          case 'removeExtra':
            if (args[0] === 'android.intent.extra.STREAM') {
              intent.uris = []
            }

            return undefined
          case 'setData':
            intent.data = undefined

            return undefined
          case 'setClipData':
            intent.clip = undefined

            return undefined
          default:
            return undefined
        }
      },
    },
  }

  Object.defineProperty(globalThis, 'plus', {
    value: native,
    writable: true,
    configurable: true,
  })

  sharedText.value = ''

  sharedError.value = ''

  takeSharedFiles()

  context.after(() => {
    takeSharedFiles()

    sharedText.value = ''

    Object.defineProperty(globalThis, 'plus', {
      value: undefined,
      writable: true,
      configurable: true,
    })
  })

  return { reads, runtime }
}

test('runtime 分享参数在主 Intent 未更新时仍接收文件和文字，轮询不重复导入', (context) => {
  const raw = JSON.stringify({
    'android.intent.extra.STREAM': 'content://provider/runtime.png',
    'android.intent.extra.TEXT': '分享说明',
    type: 'image/png',
  })
  const { reads } = mockAndroid(
    context,
    { action: 'android.intent.action.MAIN' },
    raw,
  )

  captureAndroidShare(true)

  const files = takeSharedFiles()

  assert.equal(files.length, 1)

  assert.equal(files[0].mime, 'image/png')

  assert.ok(files[0].preview)

  assert.equal(sharedText.value, '分享说明')

  captureAndroidShare()

  assert.deepEqual(reads, ['content://provider/runtime.png'])

  assert.equal(takeSharedFiles().length, 0)
})

test('SEND_MULTIPLE 和 ClipData 去重，先复制全部文件再消费 Intent', (context) => {
  const intent = {
    action: 'android.intent.action.SEND_MULTIPLE',
    uris: ['content://provider/one.png', 'content://provider/two.png'],
    clip: ['content://provider/one.png', 'content://provider/three.png'],
    mime: 'image/png',
  }
  const { reads } = mockAndroid(context, intent)

  captureAndroidShare(true)

  assert.equal(takeSharedFiles().length, 3)

  assert.equal(reads.length, 3)

  assert.equal(intent.action, 'android.intent.action.MAIN')

  captureAndroidShare()

  assert.equal(reads.length, 3)
})

test('同一文件的新分享可再次导入，普通前台恢复不重新消费旧参数', (context) => {
  context.mock.timers.enable({ apis: ['Date'] })
  const raw = 'content://provider/repeated.png'
  const { reads } = mockAndroid(
    context,
    { action: 'android.intent.action.MAIN' },
    raw,
  )

  captureAndroidShare(true)

  takeSharedFiles()

  context.mock.timers.tick(3000)

  captureAndroidShare()

  assert.equal(reads.length, 1)

  captureAndroidShare(true)

  assert.equal(takeSharedFiles().length, 1)

  assert.equal(reads.length, 2)
})

test('识别到分享但没有文件 URI 时明确返回错误', (context) => {
  mockAndroid(context, {
    action: 'android.intent.action.SEND',
    mime: 'image/png',
  })

  captureAndroidShare(true)

  assert.match(sharedError.value, new RegExp('未收到文件地址'))
})

test('分享参数接受嵌套 STREAM 数组，忽略网页地址和无关启动参数', () => {
  const result = parseShareArguments(
    JSON.stringify({
      extras: {
        'android.intent.extra.STREAM': [
          'content://provider/a.png',
          'content://provider/a.png',
          'file:///shared/b.pdf',
          'https://example.com/remote.png',
        ],
      },
    }),
  )

  assert.deepEqual(result.uris, [
    'content://provider/a.png',
    'file:///shared/b.pdf',
  ])

  assert.equal(result.shared, true)

  assert.equal(parseShareArguments('{"text":"ordinary startup"}').shared, false)

  assert.equal(parseShareArguments('coder://open').shared, false)
})
