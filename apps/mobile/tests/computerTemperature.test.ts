import assert from 'node:assert/strict'
import { runMonitor } from './helpers/runMonitor'
import test from 'node:test'
import { nextTick, ref, watch } from 'vue'
import type { RemoteMessage, RemoteTemperature } from '../src/types/protocol'
import * as reminders from '@coder/protocol/temperatureReminders'

/** 构造实时的系统热区快照。
 * @param celsius 本次采样温度。
 * @param updatedAt 本次采样时间。
 */
function sample(celsius = 70, updatedAt = Date.now()): RemoteTemperature {
  return {
    status: 'available',
    source: 'acpi',
    celsius,
    sensors: [
      { id: 'acpi:zone', label: '系统热区', kind: 'thermal-zone', celsius },
    ],
    alertCelsius: 60,
    recoveryCelsius: 55,
    updatedAt,
  }
}

/** 运行真实 composable，只替换网络、页面生命周期和弹窗边界。
 * @param request 可控制时间和失败状态的查询。
 * @param capabilities 当前电脑代理提供的接口能力。
 * @param configuration 电脑已保存的温度提醒状态。
 */
function fixture(
  request: () => Promise<RemoteTemperature>,
  capabilities: () => string[] = () => ['device.temperature'],
  configuration: () => Promise<{
    temperatureReminderEnabled: boolean
  }> = async () => ({ temperatureReminderEnabled: true }),
) {
  const hooks: Record<string, () => void> = {}
  const status = ref('disconnected')
  const applicationVisible = ref(true)
  const applicationLocked = ref(false)
  const preferences = { agentUrl: 'ws://computer-1' }
  const listeners = new Set<(message: RemoteMessage) => void>()
  const timers = new Map<number, () => void>()
  const dialogs: { title: string; content: string }[] = []
  const requests: string[] = []
  let timerId = 0
  const result = {
    exports: {} as {
      useComputerTemperature: () => {
        snapshot: { value: RemoteTemperature | null }
        now: { value: number }
        setReminderEnabled: (enabled: boolean) => void
      }
    },
  }

  runMonitor('useComputerTemperature', {
    Error,
    exports: result.exports,
    module: result,
    /** 注入平台边界，保留实际提醒和状态处理。
     * @param name 源码导入路径。
     */
    require(name: string) {
      if (name === 'vue') {
        return {
          ref,
          watch,
          onBeforeUnmount: (callback: () => void) => {
            hooks.dispose = callback
          },
        }
      }

      if (name === '@dcloudio/uni-app') {
        return {
          onShow: (callback: () => void) => {
            hooks.show = callback
          },
          onHide: (callback: () => void) => {
            hooks.hide = callback
          },
        }
      }

      if (name === '../services/transport') {
        return {
          transport: {
            status,
            request: (action: string) => {
              requests.push(action)

              if (action === 'device.status') {
                return Promise.resolve({ capabilities: capabilities() })
              }

              return action === 'mail.configuration'
                ? configuration()
                : request()
            },
            subscribe: (listener: (message: RemoteMessage) => void) => {
              listeners.add(listener)

              return () => listeners.delete(listener)
            },
          },
        }
      }

      if (name === '../services/platform') {
        return {
          applicationVisible,
          applicationLocked,
          pageVisible: () => true,
        }
      }

      if (name === '../store/preferences') {
        return { usePreferencesStore: () => preferences }
      }

      if (name === '@coder/protocol/temperatureReminders') {
        return reminders
      }

      if (name === '../services/dialog') {
        return {
          showDialog: async (options: { title: string; content: string }) => {
            dialogs.push(options)

            return { confirm: true }
          },
        }
      }

      throw new Error('未实现模块: ' + name)
    },
    document: { addEventListener: () => {}, removeEventListener: () => {} },
    setInterval: (callback: () => void) => {
      timers.set(++timerId, callback)

      return timerId
    },
    clearInterval: (id: number) => timers.delete(id),
    console,
  })
  const state = result.exports.useComputerTemperature()

  /** 将连接和采样事件提交给真实订阅逻辑。
   * @param action 本次事件名称。
   * @param payload 温度事件数据。
   */
  function emit(action: string, payload: unknown = null) {
    if (action === 'transport.connected') {
      status.value = 'connected'
    } else if (action === 'transport.disconnected') {
      status.value = 'disconnected'
    }

    for (const listener of listeners) {
      listener({ version: 1, type: 'event', action, payload })
    }
  }

  return {
    state,
    requests,
    emit,
    hooks,
    dialogs,
    timers,
    listeners,
    applicationVisible,
    applicationLocked,
    preferences,
  }
}

/** 等待请求、弹窗 Promise 和 Vue watch 完成。 */
async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

test('前台按 60/70/80/90 档升级弹窗，降级不重复，55°C 冷却后重新允许提醒', async (context) => {
  const view = fixture(async () => sample(60))

  context.after(view.hooks.dispose)

  view.emit('transport.connected')

  await flush()

  assert.equal(view.dialogs[0].title, '电脑温度提醒')

  view.emit('device.temperature.changed', sample(59))

  view.emit('device.temperature.changed', sample(60))

  await flush()

  assert.equal(view.dialogs.length, 1)

  view.emit('device.temperature.changed', sample(70))

  await flush()

  assert.equal(view.dialogs[1].title, '电脑温度偏高')

  view.emit('device.temperature.changed', sample(80))

  await flush()

  assert.equal(view.dialogs[2].title, '电脑高温提醒')

  view.emit('device.temperature.changed', sample(90))

  await flush()

  assert.equal(view.dialogs[3].title, '电脑高温警告')

  view.emit('device.temperature.changed', sample(80))

  assert.equal(view.dialogs.length, 4)

  view.emit('device.temperature.changed', sample(55))

  view.emit('device.temperature.changed', sample(60))

  assert.equal(view.dialogs.length, 5)
})

test('关闭电脑温度提醒后刷新和收到高温推送均不弹窗，保存开启后立即按当前温度提醒', async (context) => {
  let completeSetting!: (value: { temperatureReminderEnabled: boolean }) => void
  const view = fixture(
    async () => sample(70),
    undefined,
    () =>
      new Promise((resolve) => {
        completeSetting = resolve
      }),
  )

  context.after(view.hooks.dispose)

  view.emit('transport.connected')

  await flush()

  assert.equal(view.state.snapshot.value?.celsius, 70)

  assert.equal(view.dialogs.length, 0, '提醒配置未返回前不能抢先弹窗')

  completeSetting({ temperatureReminderEnabled: false })

  await flush()

  view.emit('device.temperature.changed', sample(80))

  view.hooks.hide()

  view.hooks.show()

  await flush()

  assert.equal(view.dialogs.length, 0)

  view.state.setReminderEnabled(true)

  assert.equal(view.dialogs.length, 1)

  view.state.setReminderEnabled(false)

  view.emit('device.temperature.changed', sample(90))

  await flush()

  assert.equal(view.dialogs.length, 1)
})

test('保存关闭提醒后，迟到的旧配置读取不能重新开启高温弹窗', async (context) => {
  let completeSetting!: (value: { temperatureReminderEnabled: boolean }) => void
  const view = fixture(
    async () => sample(80),
    undefined,
    () =>
      new Promise((resolve) => {
        completeSetting = resolve
      }),
  )

  context.after(view.hooks.dispose)

  view.emit('transport.connected')

  await flush()

  view.state.setReminderEnabled(false)

  completeSetting({ temperatureReminderEnabled: true })

  await flush()

  view.emit('device.temperature.changed', sample(90))

  assert.equal(view.dialogs.length, 0)
})

test('提醒设置读取失败时不弹窗，连续恢复事件不密集重试', async (context) => {
  const view = fixture(
    async () => sample(80),
    undefined,
    async () => {
      throw new Error('配置暂不可读')
    },
  )

  context.after(view.hooks.dispose)

  const warning = context.mock.method(console, 'warn', () => {})

  view.emit('transport.connected')

  await flush()

  for (let index = 0; index < 20; index++) {
    view.emit('transport.resumed')
  }

  await flush()

  assert.equal(view.dialogs.length, 0)

  assert.equal(
    view.requests.filter((action) => action === 'mail.configuration').length,
    1,
  )

  assert.equal(warning.mock.callCount(), 1)
})

test('后台及锁屏不消耗提醒，返回前台显示最新温度，更换电脑重置提醒并释放计时器', async (context) => {
  let current = sample(80)
  const view = fixture(async () => current)

  context.after(view.hooks.dispose)

  view.applicationLocked.value = true

  view.emit('transport.connected')

  await flush()

  assert.equal(view.dialogs.length, 0)

  view.applicationLocked.value = false

  await flush()

  assert.equal(view.dialogs.length, 1)

  view.hooks.hide()

  current = sample(90)

  view.emit('device.temperature.changed', current)

  assert.equal(view.dialogs.length, 1)

  assert.equal(view.timers.size, 0)

  view.hooks.show()

  await flush()

  assert.equal(view.dialogs.length, 2)

  view.emit('transport.disconnected')

  assert.equal(view.state.snapshot.value, null)

  view.preferences.agentUrl = 'ws://computer-2'

  view.emit('transport.connected')

  await flush()

  assert.equal(view.dialogs.length, 3)

  view.hooks.dispose()

  assert.equal(view.timers.size, 0)

  assert.equal(view.listeners.size, 0)
})

test('迟到请求不覆盖新推送，断线清空显示，旧连接的响应不能写入新电脑', async (context) => {
  let resolve!: (value: RemoteTemperature) => void
  const view = fixture(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )

  context.after(view.hooks.dispose)

  view.emit('transport.connected')

  await flush()
  const now = Date.now()

  view.emit('device.temperature.changed', sample(60, now))

  resolve(sample(40, now - 1000))

  await flush()

  assert.equal(view.state.snapshot.value?.celsius, 60)

  view.emit('transport.resumed')
  const oldResolve = resolve

  view.emit('transport.disconnected')

  view.emit('transport.connected')

  await flush()

  oldResolve(sample(90))

  await nextTick()

  assert.equal(view.state.snapshot.value, null)

  resolve(sample(50))

  await flush()

  assert.equal(view.state.snapshot.value?.celsius, 50)

  assert.equal(view.dialogs.length, 1)

  assert.equal(view.dialogs[0].title, '电脑温度提醒')
})

test('旧电脑代理明确提示重启，能力只查询一次，重连到更新代理后自动恢复温度', async (context) => {
  let supported = false
  const view = fixture(
    async () => sample(40),
    () => (supported ? ['device.temperature'] : ['device.battery']),
  )

  context.after(view.hooks.dispose)

  view.emit('transport.connected')

  await flush()

  assert.equal(view.state.snapshot.value?.status, 'unsupported')

  assert.match(
    view.state.snapshot.value?.reason || '',
    new RegExp('重启电脑代理'),
  )

  assert.equal(
    view.requests.filter((action) => action === 'device.temperature').length,
    0,
  )

  for (const timer of view.timers.values()) {
    timer()
  }

  await flush()

  assert.equal(
    view.requests.filter((action) => action === 'device.status').length,
    1,
  )

  view.emit('transport.disconnected')

  supported = true

  view.emit('transport.connected')

  await flush()

  assert.equal(view.state.snapshot.value?.status, 'available')

  assert.equal(view.state.snapshot.value?.celsius, 40)
})

test('真正的请求错误保留原因，重试恢复后清除错误，不把失败当作传感器不可用', async (context) => {
  let failed = true
  const view = fixture(async () => {
    if (failed) {
      throw new Error('电脑温度采集服务未启动')
    }

    return sample(42)
  })

  context.after(view.hooks.dispose)

  view.emit('transport.connected')

  await flush()

  assert.equal(view.state.snapshot.value?.status, 'error')

  assert.equal(view.state.snapshot.value?.reason, '电脑温度采集服务未启动')

  failed = false

  for (const timer of view.timers.values()) {
    timer()
  }

  await flush()

  assert.equal(view.state.snapshot.value?.celsius, 42)

  assert.equal(view.state.snapshot.value?.reason, undefined)
})
