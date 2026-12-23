import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import {
  connectWithRelaySetup,
  relayDirectAddresses,
} from '../src/services/relayConnection'
import { useConnectionAddress } from '../src/composables/useConnectionAddress'
import { usePreferencesStore } from '../src/store/preferences'
import { useRelaySecret } from '../src/composables/useRelaySecret'

/** 等待连接流程推进至用户输入或重连阶段。 */
async function flush() {
  for (let count = 0; count < 25; count++) {
    await Promise.resolve()
  }
}

test('补填密钥期间切换电脑，迟到状态不能向旧电脑提交密钥或重启', async () => {
  let active = true
  let saved = 0
  const state = useRelaySecret()
  const connection = {
    connect: async () => {},
    disconnect: () => {},
    request: async <T>(action: string): Promise<T> => {
      if (action === 'device.status') {
        return { capabilities: ['device.relaySecret', 'device.restart'] } as T
      }

      if (action === 'device.relayStatus') {
        if (state.saving.value) {
          active = false
        }

        return {
          address,
          needsSecret: true,
          error: '中转注册密钥错误',
          instanceId: 'old',
        } as T
      }

      saved++

      return {} as T
    },
  }
  const pending = connectWithRelaySetup({
    url: 'ws://pc:8787',
    token,
    directAddresses: [],
    active: () => active,
    connection,
    configureSecret: state.open,
  })

  await flush()

  state.secret.value = 'secret'.repeat(8)

  await state.save()

  assert.equal(saved, 0)

  assert.match(state.error.value, new RegExp('连接已取消'))

  const cancelled = assert.rejects(pending, new RegExp('连接已取消'))

  state.cancel()

  await cancelled
})

const address = 'ws://203.0.113.42:8788/ws/my-pc'
const token = 'fixture'

for (const direct of [true, false]) {
  test(
    (direct ? '直连成功' : '中转离线') +
      '遇到错误密钥弹窗，错误保留，修正后保存重启并验证新进程',
    async () => {
      const state = useRelaySecret()
      const calls: string[] = []
      let restarted = false
      let oldProcessResponses = 0
      let targetAttempts = 0
      const control = {
        connect: async () => {},
        disconnect: () => {},
        request: async <T>(action: string, payload?: unknown): Promise<T> => {
          calls.push(action)

          if (action === 'device.status') {
            return {
              capabilities: [
                'device.configureRelay',
                'device.relaySecret',
                'device.restart',
              ],
            } as T
          }

          if (action === 'device.relayStatus') {
            const oldProcess = !restarted || oldProcessResponses++ === 0

            return {
              address,
              needsSecret: !restarted,
              error: '中转注册密钥错误',
              instanceId: oldProcess ? 'old' : 'new',
            } as T
          }

          if (action === 'device.configureRelay') {
            if (
              (payload as { secret?: string }).secret !== 'correct'.repeat(6)
            ) {
              throw new Error('中转注册密钥错误，请核对 RELAY_SECRET')
            }
          }

          if (action === 'device.restart') {
            restarted = true
          }

          return {} as T
        },
      }
      const connection = {
        ...control,
        connect: async () => {
          if (!direct && targetAttempts++ === 0) {
            throw new Error('电脑代理不在线')
          }
        },
      }
      const pending = connectWithRelaySetup({
        url: direct ? 'ws://pc:8787' : address,
        token,
        directAddresses: ['ws://pc:8787'],
        active: () => true,
        connection,
        bootstrap: () => control,
        configureSecret: state.open,
        pause: async () => {},
      })

      await flush()

      assert.equal(state.visible.value, true)

      state.secret.value = 'wrong'.repeat(8)

      await state.save()

      assert.equal(state.visible.value, true)

      assert.match(state.error.value, new RegExp('密钥错误'))

      assert.equal(restarted, false)

      state.secret.value = 'correct'.repeat(6)

      await state.save()

      await pending

      assert.equal(restarted, true)

      assert.ok(
        oldProcessResponses >= 2,
        '必须确认新进程，不把旧进程仍可连接当作完成重启',
      )

      assert.equal(state.visible.value, false)

      assert.equal(state.secret.value, '')

      assert.equal(
        calls.filter((action) => action === 'device.restart').length,
        1,
      )
    },
  )
}

test('重连后仍报告密钥错误时保留弹窗；普通网络故障不主动弹密钥窗', async () => {
  for (const needsSecret of [true, false]) {
    const state = useRelaySecret()
    let restarted = false
    const connection = {
      connect: async () => {},
      disconnect: () => {},
      request: async <T>(action: string): Promise<T> => {
        if (action === 'device.status') {
          return { capabilities: ['device.relaySecret', 'device.restart'] } as T
        }

        if (action === 'device.restart') {
          restarted = true
        }

        return {
          address,
          needsSecret,
          error: needsSecret ? '中转注册密钥错误' : '网络断开',
          instanceId: restarted ? 'new' : 'old',
        } as T
      },
    }
    const pending = connectWithRelaySetup({
      url: 'ws://pc:8787',
      token,
      directAddresses: [],
      active: () => true,
      connection,
      configureSecret: state.open,
      pause: async () => {},
    })

    await flush()

    assert.equal(state.visible.value, needsSecret)

    if (needsSecret) {
      state.secret.value = 'wrong'.repeat(8)

      await state.save()

      assert.equal(state.visible.value, true)

      assert.match(state.error.value, new RegExp('密钥错误'))

      const cancelled = assert.rejects(pending, new RegExp('连接已取消'))

      state.cancel()

      await cancelled
    } else {
      await pending

      assert.equal(restarted, false)
    }
  }
})

test('直连和已上线中转保持原连接流程，不调用配置接口', async () => {
  for (const url of ['ws://local:8787', address]) {
    const calls: string[] = []

    await connectWithRelaySetup({
      url,
      token,
      directAddresses: [],
      active: () => true,
      connection: {
        connect: async (value) => {
          calls.push(value)
        },
      },
      bootstrap: () => {
        throw new Error('不应创建配置连接')
      },
    })

    assert.deepEqual(calls, [url])
  }
})

test('点击连接后先认证已知电脑，再自动保存完整中转地址，成功后连接目标地址', async () => {
  const calls: unknown[] = []
  let attempts = 0

  await connectWithRelaySetup({
    url: address,
    token,
    directAddresses: ['ws://pc:8787'],
    active: () => true,
    connection: {
      connect: async (url, value) => {
        calls.push(['target', url, value])

        if (attempts++ === 0) {
          throw new Error('电脑代理不在线，请先在电脑启动代理并连接中转服务器')
        }
      },
    },
    bootstrap: () => ({
      connect: async (url, value) => {
        calls.push(['authenticate', url, value])
      },
      request: async <T>(action: string, payload?: unknown) => {
        calls.push([action, payload])

        return { capabilities: ['device.configureRelay'], connected: true } as T
      },
      disconnect: () => {
        calls.push(['close'])
      },
    }),
  })

  assert.deepEqual(calls, [
    ['target', address, token],
    ['authenticate', 'ws://pc:8787', token],
    ['device.status', undefined],
    ['device.configureRelay', { address }],
    ['target', address, token],
    ['close'],
  ])
})

test('中转认证错误不触发自动配置，首次手机连接没有直连入口时给出明确反馈', async () => {
  let bootstraps = 0

  for (const reason of ['连接口令不正确', '电脑代理不在线']) {
    await assert.rejects(
      connectWithRelaySetup({
        url: address,
        token,
        directAddresses: [],
        active: () => true,
        connection: {
          connect: async () => {
            throw new Error(reason)
          },
        },
        bootstrap: () => {
          bootstraps++
          throw new Error('不应自动扫描网络')
        },
      }),
      reason.includes('不在线')
        ? new RegExp('电脑本机页面')
        : new RegExp('连接口令不正确'),
    )
  }

  assert.equal(bootstraps, 0)
})

test('手机没有 URL 构造器时，中转离线仍提示本机配置', async () => {
  const Url = globalThis.URL

  globalThis.URL = function URL() {
    throw new ReferenceError('URL is not defined')
  } as unknown as typeof URL

  try {
    await assert.rejects(
      connectWithRelaySetup({
        url: address,
        token,
        directAddresses: [],
        active: () => true,
        connection: {
          connect: async () => {
            throw new Error(
              '电脑代理不在线，请先在电脑启动代理并连接中转服务器',
            )
          },
        },
      }),
      new RegExp('电脑本机页面'),
    )
  } finally {
    globalThis.URL = Url
  }
})

for (const failure of ['authentication', 'capability', 'save', 'cancel']) {
  test(`自动配置失败释放临时连接，不报告成功：${failure}`, async () => {
    let disconnected = 0
    let saved = false
    let active = true
    let targetConnections = 0

    await assert.rejects(
      connectWithRelaySetup({
        url: address,
        token,
        directAddresses: ['ws://pc:8787'],
        active: () => active,
        connection: {
          connect: async () => {
            targetConnections++
            throw new Error('电脑代理不在线')
          },
        },
        bootstrap: () => ({
          connect: async () => {
            if (failure === 'authentication') {
              throw new Error('连接口令不正确')
            }
          },
          request: async <T>(action: string) => {
            if (action === 'device.status') {
              if (failure === 'cancel') {
                active = false
              }

              return {
                capabilities:
                  failure === 'capability' ? [] : ['device.configureRelay'],
              } as T
            }

            saved = true

            throw new Error('请先配置 RELAY_SECRET')
          },
          disconnect: () => {
            disconnected++
          },
        }),
      }),
      new RegExp('无法直连|更新电脑端|RELAY_SECRET|连接已取消'),
    )

    assert.equal(saved, failure === 'save')

    assert.equal(targetConnections, 1)

    assert.ok(disconnected >= 1)
  })
}

test('只使用相同口令的直连历史，粘贴中转地址不会覆盖已保存直连地址', () => {
  const previous = { url: 'ws://pc:8787', token }

  assert.deepEqual(
    relayDirectAddresses(
      token,
      [
        previous,
        { url: address, token },
        { url: 'ws://other:8787', token: 'other' },
      ],
      previous,
    ),
    ['ws://pc:8787'],
  )

  setActivePinia(createPinia())

  const preferences = usePreferencesStore()

  preferences.agentUrl = previous.url

  preferences.connectionAddresses.local = previous.url

  const connection = useConnectionAddress()

  connection.url.value = address

  connection.rememberAddress()

  assert.equal(preferences.connectionAddresses.local, previous.url)

  assert.equal(preferences.connectionAddresses.relay, address)
})

test('电脑本机网页可自动发现默认入口，远程网页不把手机自身当作电脑', (context) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')

  context.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'window', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  })

  for (const hostname of [
    'localhost',
    '127.0.0.1',
    '[::1]',
    'remote.example',
  ]) {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { location: { hostname, protocol: 'http:' } },
    })

    assert.deepEqual(
      relayDirectAddresses(token, [], { url: '', token: '' }),
      hostname === 'remote.example' ? [] : ['ws://127.0.0.1:8787'],
    )
  }
})

test('配置期间切换连接时，旧配置响应不再发起目标连接', async () => {
  let active = true
  let targetConnections = 0

  await assert.rejects(
    connectWithRelaySetup({
      url: address,
      token,
      directAddresses: ['ws://pc:8787'],
      active: () => active,
      connection: {
        connect: async () => {
          targetConnections++
          throw new Error('电脑代理不在线')
        },
      },
      bootstrap: () => ({
        connect: async () => {},
        request: async <T>(action: string) => {
          if (action === 'device.configureRelay') {
            active = false
          }

          return { capabilities: ['device.configureRelay'] } as T
        },
        disconnect: () => {},
      }),
    }),
    new RegExp('连接已取消'),
  )

  assert.equal(targetConnections, 1)
})
