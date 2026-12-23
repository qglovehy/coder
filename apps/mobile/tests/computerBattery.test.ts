import assert from 'node:assert/strict'
import { runMonitor } from './helpers/runMonitor'
import { test } from 'node:test'
import { ref, watch } from 'vue'
import {
  BATTERY_REFRESH_INTERVAL,
  ChargingBatteryReminder,
  LowBatteryReminder,
} from '../src/services/computerBattery'
import type { RemoteBattery, RemoteMessage } from '../src/types/protocol'

interface ModalOptions {
  title: string
  content: string
  confirmText?: string
  actionText?: string
  actionLoadingText?: string
  action?: () => Promise<string>
  closed: boolean
  complete: (confirm?: boolean) => void
}

/** 构造真实 composable，仅替换网络和跨端生命周期边界。
 * @param request 可控制完成时机的电量读取请求。
 * @param modalResult 模拟弹窗关闭、保持打开或调用失败。
 */
function fixture(
  request: () => Promise<RemoteBattery>,
  modalResult: 'complete' | 'pending' | 'fail' = 'complete',
) {
  const hooks: Record<string, () => void> = {}
  const listeners = new Set<(message: RemoteMessage) => void>()
  const status = ref('disconnected')
  const preferences = { agentUrl: 'ws://computer-1' }
  const applicationVisible = ref(true)
  const modals: ModalOptions[] = []
  const warnings: string[] = []
  const timers = new Map<number, { callback: () => void; interval: number }>()
  let timerSequence = 0
  const result = {
    exports: {} as {
      useComputerBattery: () => { snapshot: { value: RemoteBattery | null } }
    },
  }

  runMonitor('useComputerBattery', {
    exports: result.exports,
    module: result,
    /** 替换原生边界，电量逻辑仍运行源码。
     * @param name composable 导入的模块路径。
     */
    require(name: string) {
      if (name === '../store/preferences') {
        return { usePreferencesStore: () => preferences }
      }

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
            request,
            subscribe: (listener: (message: RemoteMessage) => void) => {
              listeners.add(listener)

              return () => {
                listeners.delete(listener)
              }
            },
          },
        }
      }

      if (name === '../services/platform') {
        return {
          applicationVisible,
          applicationLocked: ref(false),
          pageVisible: () => true,
        }
      }

      if (name === '../services/computerBattery') {
        return {
          BATTERY_REFRESH_INTERVAL,
          ChargingBatteryReminder,
          LowBatteryReminder,
        }
      }

      if (name === '../services/dialog') {
        return {
          showDialog: (options: Omit<ModalOptions, 'complete' | 'closed'>) =>
            new Promise<{ confirm: boolean }>((resolve, reject) => {
              const modal: ModalOptions = {
                ...options,
                closed: false,
                complete: (confirm = true) => {
                  modal.closed = true

                  resolve({ confirm })
                },
              }

              modals.push(modal)

              if (modalResult === 'fail') {
                reject(new Error('模拟弹窗失败'))
              } else if (modalResult === 'complete') {
                modal.complete()
              }
            }),
        }
      }

      throw new Error('未实现的模块: ' + name)
    },
    document: { addEventListener: () => {}, removeEventListener: () => {} },
    setInterval: (callback: () => void, interval: number) => {
      timers.set(++timerSequence, { callback, interval })

      return timerSequence
    },
    clearInterval: (id: number) => timers.delete(id),
    console: {
      warn: (message: string) => {
        warnings.push(message)
      },
    },
  })
  const state = result.exports.useComputerBattery()

  /** 将认证连接事件和电量推送交给真实订阅回调。
   * @param action 连接或电量事件名称。
   * @param payload 电量快照。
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
    preferences,
    emit,
    hooks,
    modals,
    listeners,
    applicationVisible,
    warnings,
    timers,
    tick: () => {
      for (const timer of [...timers.values()]) {
        timer.callback()
      }
    },
  }
}

/** 创建测试的当前电脑状态。
 * @param fields 本次采样覆盖的字段。
 */
function sample(fields: Partial<RemoteBattery> = {}): RemoteBattery {
  return {
    status: 'available',
    percent: 20,
    charging: false,
    pluggedIn: false,
    updatedAt: 1000,
    ...fields,
  }
}

/** 等待网络 Promise 的订阅处理完成。 */
async function flush() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

for (const charging of [false, true]) {
  test(`${charging ? '停止充电' : '低电量'}提醒保留电量信息，仅提供确认按钮`, async () => {
    const current = sample({
      percent: charging ? 95 : 20,
      charging,
      pluggedIn: charging,
    })
    const view = fixture(async () => current, 'pending')

    view.emit('transport.connected')

    await flush()

    assert.equal(view.modals.length, 1)

    assert.equal(view.modals[0].confirmText, '确定')

    assert.match(
      view.modals[0].content,
      charging ? new RegExp('95%') : new RegExp('20%'),
    )

    assert.doesNotMatch(view.modals[0].content, new RegExp('插座|插孔|账号'))

    assert.equal(view.modals[0].action, undefined)

    assert.equal(view.modals[0].actionText, undefined)

    assert.equal(view.modals[0].actionLoadingText, undefined)

    view.modals[0].complete()

    await flush()

    assert.equal(view.modals[0].closed, true)

    view.hooks.dispose()
  })
}

for (const state of ['cancel', 'hide', 'background', 'dispose'] as const) {
  test(`电量提醒因 ${state} 结束时不跳转`, async () => {
    const view = fixture(async () => sample(), 'pending')

    view.emit('transport.connected')

    await flush()

    if (state === 'hide') {
      view.hooks.hide()
    } else if (state === 'background') {
      view.applicationVisible.value = false
    } else if (state === 'dispose') {
      view.hooks.dispose()
    }

    view.modals[0].complete(state !== 'cancel')

    await flush()

    assert.equal(view.modals[0].closed, true)

    assert.equal(view.modals[0].action, undefined)

    if (state !== 'dispose') {
      view.hooks.dispose()
    }
  })
}

test('真实 composable 在前台提示一次，后台不弹窗，返回后接电不提示，拔电后再提醒', async () => {
  let current = sample()
  const view = fixture(async () => current)

  view.emit('transport.connected')

  await flush()

  assert.equal(view.modals.length, 1)

  view.emit('device.battery.changed', sample({ percent: 19, updatedAt: 1100 }))

  assert.equal(view.modals.length, 1)

  view.emit('device.battery.changed', sample({ percent: 60, updatedAt: 1200 }))

  view.hooks.hide()

  view.emit('device.battery.changed', sample({ updatedAt: 1300 }))

  assert.equal(view.modals.length, 1)

  current = sample({ charging: true, pluggedIn: true, updatedAt: 1400 })

  view.hooks.show()

  await flush()

  assert.equal(view.modals.length, 1)

  view.emit('device.battery.changed', sample({ updatedAt: 1500 }))

  assert.equal(view.modals.length, 2)

  view.emit('transport.disconnected')

  assert.equal(view.state.snapshot.value, null)

  view.hooks.dispose()

  assert.equal(view.listeners.size, 0)
})

test('断线后忽略迟到电量推送，换电脑时低电量提醒独立计数', async () => {
  const view = fixture(async () => sample())

  view.emit('transport.connected')

  await flush()

  assert.equal(view.modals.length, 1)

  view.emit('transport.disconnected')

  view.emit('device.battery.changed', sample({ updatedAt: 9000 }))

  assert.equal(view.state.snapshot.value, null)

  view.preferences.agentUrl = 'ws://computer-2'

  view.emit('transport.connected')

  await flush()

  assert.equal(view.modals.length, 2)

  view.hooks.dispose()
})

test('连接直接切到另一台电脑时发起新补查，忽略旧请求和旧时间戳', async () => {
  const requests: ((value: RemoteBattery) => void)[] = []
  const view = fixture(() => new Promise((resolve) => requests.push(resolve)))

  view.emit('transport.connected')

  view.emit('device.battery.changed', sample({ percent: 80, updatedAt: 8000 }))

  view.preferences.agentUrl = 'ws://computer-2'

  view.emit('transport.connected')

  assert.equal(requests.length, 2)

  assert.equal(view.state.snapshot.value, null)

  requests[1](sample({ percent: 60, updatedAt: 1000 }))

  requests[0](sample({ percent: 5, updatedAt: 9000 }))

  await flush()

  assert.equal(view.state.snapshot.value?.percent, 60)

  assert.equal(view.modals.length, 0)

  view.hooks.dispose()
})

test('切换连接后旧响应失效；过时请求不能覆盖较新推送', async () => {
  const requests: ((value: RemoteBattery) => void)[] = []
  const view = fixture(
    () =>
      new Promise((resolve) => {
        requests.push(resolve)
      }),
  )

  view.emit('transport.connected')

  view.emit('transport.disconnected')

  view.emit('transport.connected')

  requests[1](sample({ percent: 80, updatedAt: 2000 }))

  await flush()

  requests[0](sample({ percent: 5, updatedAt: 3000 }))

  await flush()

  assert.equal(view.state.snapshot.value?.percent, 80)

  assert.equal(view.modals.length, 0)

  view.emit('transport.resumed')

  view.emit('device.battery.changed', sample({ percent: 70, updatedAt: 4000 }))

  requests[2](sample({ percent: 60, updatedAt: 3500 }))

  await flush()

  assert.equal(view.state.snapshot.value?.percent, 70)

  view.hooks.dispose()
})

test('充电推送达到 95% 提醒关闭电源，后续更新不重复，停止充电后允许再提醒', async () => {
  const view = fixture(async () => sample({ percent: 94, charging: true }))

  view.emit('transport.connected')

  await flush()

  assert.equal(view.modals.length, 0)

  view.emit(
    'device.battery.changed',
    sample({ percent: 95, charging: true, pluggedIn: true, updatedAt: 1100 }),
  )

  assert.equal(view.modals.length, 1)

  assert.equal(view.modals[0].title, '电脑充电提醒')

  assert.match(
    view.modals[0].content,
    new RegExp('电脑电量已达到 95%，请关闭电源，停止充电。'),
  )

  await flush()

  view.emit(
    'device.battery.changed',
    sample({ percent: 98, charging: true, updatedAt: 1200 }),
  )

  view.emit(
    'device.battery.changed',
    sample({ status: 'error', percent: null, updatedAt: 1300 }),
  )

  view.emit(
    'device.battery.changed',
    sample({ percent: 98, charging: true, updatedAt: 1400 }),
  )

  assert.equal(view.modals.length, 1)

  view.emit('device.battery.changed', sample({ percent: 98, updatedAt: 1500 }))

  view.emit(
    'device.battery.changed',
    sample({ percent: 98, charging: true, updatedAt: 1600 }),
  )

  assert.equal(view.modals.length, 2)

  view.hooks.dispose()
})

test('后台达到充电阈值不弹窗，回前台后检查；连接快照超过阈值也提醒', async () => {
  const current = sample({ percent: 97, charging: true, updatedAt: 2000 })
  const view = fixture(async () => current)

  view.hooks.hide()

  view.applicationVisible.value = false

  view.emit('transport.connected')

  await flush()

  assert.equal(view.modals.length, 0)

  view.hooks.show()

  await flush()

  assert.equal(view.modals.length, 0)

  view.applicationVisible.value = true

  view.hooks.show()

  await flush()

  assert.equal(view.modals.length, 1)

  assert.match(view.modals[0].content, new RegExp('97%'))

  view.hooks.dispose()
})

test('低电量弹窗打开期间不叠加充电提醒，关闭后下次采样仍可提示', async () => {
  const view = fixture(async () => sample(), 'pending')

  view.emit('transport.connected')

  await flush()

  view.emit(
    'device.battery.changed',
    sample({ percent: 95, charging: true, updatedAt: 1100 }),
  )

  assert.equal(view.modals.length, 1)

  view.modals[0].complete()

  await flush()

  view.emit(
    'device.battery.changed',
    sample({ percent: 96, charging: true, updatedAt: 1200 }),
  )

  assert.equal(view.modals.length, 2)

  assert.equal(view.modals[1].title, '电脑充电提醒')

  view.hooks.dispose()
})

test('充电提醒弹窗失败会记录错误，下次采样重试', async () => {
  const view = fixture(
    async () => sample({ percent: 95, charging: true }),
    'fail',
  )

  view.emit('transport.connected')

  await flush()

  assert.equal(view.modals.length, 1)

  assert.equal(view.warnings.length, 1)

  view.emit(
    'device.battery.changed',
    sample({ percent: 96, charging: true, updatedAt: 1100 }),
  )

  assert.equal(view.modals.length, 2)

  view.hooks.dispose()
})

test('未收到推送也每分钟补查，95% 提醒关闭后仍持续更新电量', async () => {
  let current = sample({ percent: 94, charging: true, updatedAt: 1000 })
  let reads = 0
  const view = fixture(async () => {
    reads++

    return current
  })

  view.emit('transport.connected')

  await flush()

  assert.equal(view.timers.size, 1)

  assert.equal([...view.timers.values()][0].interval, 60_000)

  assert.equal(reads, 1)

  for (const percent of [95, 96, 97]) {
    current = sample({ percent, charging: true, updatedAt: percent * 1000 })

    view.tick()

    await flush()

    assert.equal(view.state.snapshot.value?.percent, percent)
  }

  assert.equal(reads, 4)

  assert.equal(view.modals.length, 1)

  current = sample({ percent: 97, charging: false, updatedAt: 98000 })

  view.tick()

  await flush()

  current = sample({ percent: 98, charging: true, updatedAt: 99000 })

  view.tick()

  await flush()

  assert.equal(view.modals.length, 2)

  view.hooks.dispose()
})

test('前台补查失败会在下一分钟恢复，后台及断线暂停，恢复连接只有一个计时器', async () => {
  let reads = 0
  const view = fixture(async () => {
    reads++

    if (reads === 2) {
      throw new Error('模拟请求超时')
    }

    return sample({ percent: 60 + reads, updatedAt: reads * 1000 })
  })

  view.emit('transport.connected')

  await flush()

  view.tick()

  await flush()

  assert.equal(view.state.snapshot.value?.status, 'error')

  view.tick()

  await flush()

  assert.equal(view.state.snapshot.value?.percent, 63)

  view.hooks.hide()

  view.tick()

  assert.equal(reads, 3)

  assert.equal(view.timers.size, 0)

  view.hooks.show()

  await flush()

  assert.equal(reads, 4)

  assert.equal(view.timers.size, 1)

  view.emit('transport.resumed')

  await flush()

  assert.equal(view.timers.size, 1)

  view.emit('transport.disconnected')

  assert.equal(view.timers.size, 0)

  view.emit('transport.connected')

  await flush()

  assert.equal(view.timers.size, 1)

  view.hooks.dispose()

  assert.equal(view.timers.size, 0)

  view.tick()

  assert.equal(reads, 6)
})

test('补查请求在途时不重复请求，较新推送仍优先于补查结果', async () => {
  let finish: (value: RemoteBattery) => void = () => {}
  let reads = 0
  const view = fixture(() => {
    reads++

    return new Promise((resolve) => {
      finish = resolve
    })
  })

  view.emit('transport.connected')

  view.tick()

  view.tick()

  assert.equal(reads, 1)

  view.emit('device.battery.changed', sample({ percent: 70, updatedAt: 3000 }))

  finish(sample({ percent: 60, updatedAt: 2000 }))

  await flush()

  assert.equal(view.state.snapshot.value?.percent, 70)

  view.tick()

  assert.equal(reads, 2)

  finish(sample({ percent: 71, updatedAt: 4000 }))

  await flush()

  assert.equal(view.state.snapshot.value?.percent, 71)

  view.hooks.dispose()
})
