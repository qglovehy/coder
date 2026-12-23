import assert from 'node:assert/strict'
import test from 'node:test'
import { watch } from 'vue'
import {
  dialogNotice,
  resolveDialog,
  dismissDialogs,
} from '../src/services/dialog'
import {
  imageAccess,
  initializeAttachmentPermissions,
  requestFileAccess,
  requestImageAccess,
  initializeFileAccessGuide,
  showFileAccessGuide,
  openAttachmentPermissionSettings,
} from '../src/services/attachmentPermissions'
import { isAndroidApp } from '../src/services/platform'

const legacyRead = 'android.permission.READ_EXTERNAL_STORAGE'
const imageRead = 'android.permission.READ_MEDIA_IMAGES'
const selectedRead = 'android.permission.READ_MEDIA_VISUAL_USER_SELECTED'
const audioRead = 'android.permission.READ_MEDIA_AUDIO'
const legacyWrite = 'android.permission.WRITE_EXTERNAL_STORAGE'

test('文件授权说明首次展示一次，拒绝权限后仍提供宿主入口，说明不当作获得授权', async (context) => {
  const state = permissionEnvironment(context)

  await Promise.all([initializeFileAccessGuide(), initializeFileAccessGuide()])

  assert.equal(state.modalCalls, 1)

  assert.equal(state.granted.size, 0)

  assert.equal(state.requests.length, 0)

  await showFileAccessGuide()

  assert.equal(state.modalCalls, 2)

  openAttachmentPermissionSettings()

  assert.equal(state.settingsOpened, true)

  Reflect.deleteProperty(globalThis, 'plus')

  await initializeFileAccessGuide()

  openAttachmentPermissionSettings()

  assert.equal(state.modalCalls, 2)
})

/** 模拟真实运行时授权与本机持久化，记录申请次数而非只检查声明字符串。
 * @param context 当前测试生命周期。
 * @param sdk 设备 Android API 级别。
 */
function permissionEnvironment(context: test.TestContext, sdk = 34) {
  const state = {
    requests: [] as string[][],
    granted: new Set<string>(),
    accepted: sdk >= 33 ? [imageRead, audioRead] : [legacyRead, legacyWrite],
    settings: new Map<string, string>(),
    defer: false,
    deniedAlways: [] as string[],
    openSettings: false,
    settingsOpened: false,
    modalCalls: 0,
    complete: undefined as
      ((result: { granted: string[] }) => void) | undefined,
  }

  const stopDialogs = watch(
    dialogNotice,
    (notice) => {
      if (notice) {
        state.modalCalls++

        resolveDialog(notice.id, state.openSettings)
      }
    },
    { flush: 'sync' },
  )

  context.after(() => {
    stopDialogs()

    dismissDialogs()
  })

  for (const key of ['plus', 'uni']) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)

    context.after(() => {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    })
  }

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      getStorageSync: (key: string) => state.settings.get(key),
      setStorageSync: (key: string, value: string) =>
        state.settings.set(key, value),
    },
  })

  Object.defineProperty(globalThis, 'plus', {
    configurable: true,
    value: {
      os: { name: 'Android' },
      android: {
        importClass: () => ({ SDK_INT: sdk }),
        runtimeMainActivity: () => 'activity',
        newObject: () => 'intent',
        invoke: (_object: unknown, method: string, permission: string) => {
          if (method === 'getPackageName') {
            return 'com.coder.app'
          }

          if (method === 'parse') {
            assert.equal(permission, 'package:com.coder.app')

            return 'package-uri'
          }

          if (method === 'setData') {
            return undefined
          }

          if (method === 'startActivity') {
            state.settingsOpened = true

            return undefined
          }

          assert.equal(method, 'checkSelfPermission')

          return state.granted.has(permission) ? 0 : -1
        },
        requestPermissions: (
          permissions: string[],
          done: (result: { granted: string[] }) => void,
        ) => {
          state.requests.push(permissions)

          state.complete = done

          if (!state.defer) {
            state.accepted.forEach((permission) =>
              state.granted.add(permission),
            )

            done({
              granted: state.accepted,
              deniedAlways: state.deniedAlways,
            } as { granted: string[] })
          }
        },
      },
    },
  })

  return state
}

for (const sdk of [32, 33, 34]) {
  test(`Android ${sdk} 首次进入申请相应权限，再次启动和已授权添加图片不重复弹窗`, async (context) => {
    const state = permissionEnvironment(context, sdk)

    assert.equal(imageAccess(), 'denied')

    assert.equal(await initializeAttachmentPermissions(), 'full')

    assert.deepEqual(state.requests, [
      sdk >= 34
        ? [imageRead, selectedRead, audioRead]
        : sdk >= 33
          ? [imageRead, audioRead]
          : [legacyRead, legacyWrite],
    ])

    assert.equal(imageAccess(), 'full')

    await initializeAttachmentPermissions()

    await requestImageAccess()

    assert.equal(state.requests.length, 1)
  })
}

test('首次启动与添加附件的并发申请合并为一次，授权后一起继续', async (context) => {
  const state = permissionEnvironment(context)

  state.defer = true
  const startup = initializeAttachmentPermissions()
  const selecting = requestImageAccess()

  assert.equal(state.requests.length, 1)

  state.granted.add(imageRead)

  state.complete!({ granted: [imageRead] })

  assert.deepEqual(await Promise.all([startup, selecting]), ['full', 'full'])
})

test('拒绝后不在每次进入重弹，使用前可重新申请；文件选择也检查老版存储权限', async (context) => {
  const state = permissionEnvironment(context, 32)

  state.accepted = []

  await assert.rejects(
    initializeAttachmentPermissions(),
    new RegExp('系统设置'),
  )

  await initializeAttachmentPermissions()

  assert.equal(state.requests.length, 1)

  state.accepted = [legacyRead, legacyWrite]

  await requestFileAccess()

  assert.equal(state.requests.length, 2)

  assert.equal(imageAccess(), 'full')
})

test('部分照片授权与完整授权分开，新版文件选择不依赖全相册授权', async (context) => {
  const state = permissionEnvironment(context)

  state.accepted = [selectedRead, audioRead]

  assert.equal(await requestImageAccess(), 'partial')

  assert.equal(imageAccess(), 'partial')

  await requestFileAccess()

  assert.equal(state.requests.length, 1)
})

test('非 Android 平台不发起或保存原生权限申请', async (context) => {
  const state = permissionEnvironment(context)

  Object.defineProperty(globalThis, 'plus', {
    configurable: true,
    value: undefined,
  })

  assert.equal(isAndroidApp(), false)

  await initializeAttachmentPermissions()

  await requestFileAccess()

  assert.equal(state.requests.length, 0)

  assert.equal(state.settings.size, 0)
})

test('升级旧版已初始化的 App，图片已授权时仍补申请音频；以后不重复启动申请', async (context) => {
  const state = permissionEnvironment(context, 33)

  state.settings.set('coder-attachment-permission-initialized', '1')

  state.granted.add(imageRead)

  state.accepted = [audioRead]

  assert.equal(await initializeAttachmentPermissions(), 'full')

  assert.deepEqual(state.requests, [[audioRead]])

  await initializeAttachmentPermissions()

  await requestImageAccess()

  await requestFileAccess()

  assert.equal(state.requests.length, 1)
})

test('Android 13 添加附件补申请音频，不请求已失效的旧存储权限；拒绝音频仍可选普通文档', async (context) => {
  const state = permissionEnvironment(context, 33)

  state.accepted = []

  await requestFileAccess()

  assert.deepEqual(state.requests, [[audioRead]])

  assert.equal(imageAccess(), 'denied')
})

test('老系统图片已授权仍补申请文件写权限，普通 Android 写权限失效不阻止读取文档', async (context) => {
  const state = permissionEnvironment(context, 32)

  state.granted.add(legacyRead)

  state.accepted = []

  await requestFileAccess()

  assert.deepEqual(state.requests, [[legacyWrite]])

  state.accepted = [legacyWrite]

  assert.equal(await requestImageAccess(), 'full')

  assert.deepEqual(state.requests[1], [legacyWrite])
})

test('同时开始文件与图片选择时串行授权，图片被拒绝不连带阻止文件 URI 选择', async (context) => {
  const state = permissionEnvironment(context, 33)

  state.defer = true
  const images = requestImageAccess()
  const files = requestFileAccess()

  assert.equal(state.requests.length, 1)

  state.defer = false

  state.accepted = [audioRead]

  const refusedImages = assert.rejects(images, new RegExp('系统设置'))

  state.complete!({ granted: [] })

  await Promise.all([refusedImages, files])

  assert.deepEqual(state.requests, [[imageRead, audioRead], [audioRead]])
})

test('音乐和音频被永久拒绝时给出设置入口，打开设置后停止本次选择并提示重试', async (context) => {
  const state = permissionEnvironment(context, 33)

  state.granted.add(imageRead)

  state.accepted = []

  state.deniedAlways = [audioRead]

  state.openSettings = true

  const imageSelection = requestImageAccess()
  const fileSelection = requestFileAccess()

  await Promise.all([
    assert.rejects(imageSelection, new RegExp('返回 APP 后重新添加')),
    assert.rejects(fileSelection, new RegExp('返回 APP 后重新添加')),
  ])

  assert.equal(state.modalCalls, 1)

  assert.equal(state.settingsOpened, true)

  assert.equal(state.requests.length, 1)
})

test('取消音频设置跳转不使已授权图片失效', async (context) => {
  const state = permissionEnvironment(context, 33)

  state.granted.add(imageRead)

  state.accepted = []

  state.deniedAlways = [audioRead]

  assert.equal(await requestImageAccess(), 'full')

  assert.equal(state.modalCalls, 1)

  assert.equal(state.settingsOpened, false)
})
