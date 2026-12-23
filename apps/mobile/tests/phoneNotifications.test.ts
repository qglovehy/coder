import assert from 'node:assert/strict'
import test from 'node:test'
import { installAndroidNativeBridge } from '../src/services/nativeBridge'
import {
  cancelPhoneNotification,
  notifyPhone,
  phoneNotificationsSupported,
} from '../src/services/phoneNotifications'
import { usePhoneNotificationSettings } from '../src/composables/usePhoneNotificationSettings'

const permission = 'android.permission.POST_NOTIFICATIONS'

/** 模拟设备授权和原生通知响应，验证实际业务接口调用及错误传播。
 * @param context 当前测试生命周期。
 * @param sdk Android API 级别。
 */
function notificationEnvironment(context: test.TestContext, sdk = 33) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'plus')
  const state = {
    granted: false,
    accepted: true,
    defer: false,
    requested: [] as string[][],
    posted: [] as string[][],
    cancelled: [] as string[],
    response: '{"ok":true}',
    complete: undefined as ((value: { granted: string[] }) => void) | undefined,
  }

  context.after(() => {
    installAndroidNativeBridge(undefined)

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
        runtimeMainActivity: () => 'activity',
        importClass: () => ({ SDK_INT: sdk }),
        invoke: () => (state.granted ? 0 : -1),
        requestPermissions: (
          permissions: string[],
          done: (value: { granted: string[] }) => void,
        ) => {
          state.requested.push(permissions)

          state.complete = done

          if (!state.defer) {
            state.granted = state.accepted

            done({ granted: state.accepted ? [permission] : [] })
          }
        },
      },
    },
  })

  installAndroidNativeBridge({
    startRecording: () => '',
    readRecording: () => '{}',
    stopRecording: () => '{}',
    pendingShares: () => '[]',
    acknowledgeShare: () => {},
    postNotification: (id, title, content) => {
      state.posted.push([id, title, content])

      return state.response
    },
    cancelNotification: (id) => {
      state.cancelled.push(id)

      return state.response
    },
  })

  return state
}

test('设置测试直接发布系统通知，无需连接电脑，等待授权时防重复且持续展示失败原因', async (context) => {
  const state = notificationEnvironment(context)
  const settings = usePhoneNotificationSettings()

  state.defer = true

  assert.equal(settings.visible.value, true)
  const sending = settings.sendTest()

  await settings.sendTest()

  assert.equal(settings.sending.value, true)

  assert.equal(state.requested.length, 1)

  assert.equal(state.posted.length, 0)

  state.granted = true

  state.complete!({ granted: [permission] })

  await sending

  assert.equal(state.posted.length, 1)

  assert.equal(state.posted[0][1], 'CodeR · 测试通知')

  assert.equal(settings.sending.value, false)

  assert.match(settings.result.value.message, new RegExp('已提交系统通知'))

  state.response = '{"ok":false,"error":"系统已关闭 CodeR 通知"}'

  await settings.sendTest()

  assert.match(settings.result.value.error, new RegExp('已关闭 CodeR 通知'))

  assert.equal(settings.result.value.message, '')

  assert.equal(settings.sending.value, false)
})

for (const sdk of [32, 33]) {
  test(`Android ${sdk} 按需发布通知，稳定 id 可更新并撤销，已授权不重复弹窗`, async (context) => {
    const state = notificationEnvironment(context, sdk)

    assert.equal(phoneNotificationsSupported(), true)

    assert.equal(state.posted.length, 0)

    assert.equal(state.requested.length, 0)

    const id = await notifyPhone({
      id: ' task:1 ',
      title: ' 完成 ',
      content: ' 文件生成成功 ',
    })

    assert.equal(id, 'task:1')

    assert.deepEqual(state.posted, [['task:1', '完成', '文件生成成功']])

    assert.deepEqual(state.requested, sdk >= 33 ? [[permission]] : [])

    await notifyPhone({ id, title: '完成', content: '内容更新' })

    cancelPhoneNotification(id)

    assert.equal(state.posted[1][0], id)

    assert.deepEqual(state.cancelled, [id])

    assert.equal(state.requested.length, sdk >= 33 ? 1 : 0)
  })
}

test('通知被拒绝时不发布；撤销已有通知不再次申请权限', async (context) => {
  const state = notificationEnvironment(context)

  state.accepted = false

  await assert.rejects(
    notifyPhone({ title: '完成', content: '消息' }),
    new RegExp('未获得手机通知权限'),
  )

  assert.equal(state.posted.length, 0)

  cancelPhoneNotification('old-notification')

  assert.equal(state.requested.length, 1)
})

test('同时到达的消息共用一次通知权限申请，授权后分别发布', async (context) => {
  const state = notificationEnvironment(context)

  state.defer = true
  const first = notifyPhone({ id: '1', title: '完成', content: '第一条' })
  const second = notifyPhone({ id: '2', title: '完成', content: '第二条' })

  assert.equal(state.requested.length, 1)

  assert.equal(state.posted.length, 0)

  state.complete!({ granted: [permission] })

  assert.deepEqual(await Promise.all([first, second]), ['1', '2'])

  assert.equal(state.posted.length, 2)
})

test('空通知先校验，不触发系统授权；原生拒绝或坏响应不报告成功', async (context) => {
  const state = notificationEnvironment(context)

  await assert.rejects(
    notifyPhone({ title: ' ', content: '消息' }),
    new RegExp('通知标题'),
  )

  assert.equal(state.requested.length, 0)

  state.response = '{"ok":false,"error":"手机消息通知渠道已关闭"}'

  await assert.rejects(
    notifyPhone({ title: '完成', content: '消息' }),
    new RegExp('渠道已关闭'),
  )

  state.response = 'not-json'

  await assert.rejects(
    notifyPhone({ title: '完成', content: '消息' }),
    new RegExp('无效结果'),
  )
})

test('未注册原生实现和非 Android 平台明确拒绝，不用 App 内提示冒充系统通知', async (context) => {
  const state = notificationEnvironment(context)

  installAndroidNativeBridge(undefined)

  assert.equal(phoneNotificationsSupported(), false)

  await assert.rejects(
    notifyPhone({ title: '完成', content: '消息' }),
    new RegExp('完整打包'),
  )

  assert.equal(state.requested.length, 0)

  Object.defineProperty(globalThis, 'plus', {
    configurable: true,
    value: undefined,
  })

  assert.equal(phoneNotificationsSupported(), false)
})
