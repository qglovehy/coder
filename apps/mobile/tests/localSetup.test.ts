import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { localSetupConnection } from '../src/services/localSetup'
import { useLocalSetup } from '../src/composables/useLocalSetup'
import { usePreferencesStore } from '../src/store/preferences'

/** 构造安装器生成的本机跳转地址，不把口令放进 HTTP 请求参数。
 * @param value 安装器读取的端口和测试口令。
 */
function startupUrl(value: unknown) {
  return (
    'http://127.0.0.1:9006/#/pages/workspace/index?keep=yes&localSetup=' +
    encodeURIComponent(JSON.stringify(value))
  )
}

test('本机首次启动参数只配置回环连接并清除临时口令，保留路由及其他参数', () => {
  const result = localSetupConnection(
    startupUrl({ port: 8787, token: 'fixture-only-secret' }),
  )!

  assert.deepEqual(result.connection, {
    agentUrl: 'ws://127.0.0.1:8787',
    agentToken: 'fixture-only-secret',
  })

  assert.equal(
    result.cleanUrl,
    'http://127.0.0.1:9006/#/pages/workspace/index?keep=yes',
  )

  assert.equal(new URL(startupUrl({ port: 8787, token: 'fixture' })).search, '')
})

test('远程页面不能消费安装器口令，非法端口和损坏参数不会更改连接', () => {
  const address = startupUrl({ port: 8787, token: 'fixture' })

  assert.equal(
    localSetupConnection(address.replace('127.0.0.1', 'remote.example.com')),
    null,
  )

  for (const webPort of [9007, 9008, 65535]) {
    assert.deepEqual(
      localSetupConnection(address.replace(':9006', ':' + webPort))?.connection,
      {
        agentUrl: 'ws://127.0.0.1:8787',
        agentToken: 'fixture',
      },
    )
  }

  assert.equal(localSetupConnection(address.replace(':9006', ':9005')), null)

  assert.equal(
    localSetupConnection(
      address.replace('127.0.0.1', 'user:password@127.0.0.1'),
    ),
    null,
  )

  for (const port of [0, 65536, 1.5, '8787', null]) {
    const result = localSetupConnection(startupUrl({ port, token: 'fixture' }))!

    assert.equal(result.connection, null)

    assert.ok(!result.cleanUrl.includes('localSetup'))
  }

  assert.equal(
    localSetupConnection(startupUrl({ port: 8787, token: 'line\nbreak' }))!
      .connection,
    null,
  )

  assert.equal(
    localSetupConnection(
      'http://localhost:9006/#/pages/workspace/index?localSetup=invalid',
    )!.connection,
    null,
  )
})

test('安装器交接在工作区连接之前写入偏好，清理 URL 时保留路由历史状态', (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const state = { position: 1 }
  let cleaned = ''

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: {
        href: startupUrl({ port: 9001, token: 'fixture-only-secret' }),
      },
      history: {
        state,
        replaceState: (value: unknown, _unused: string, url: string) => {
          assert.equal(value, state)

          cleaned = url
        },
      },
    },
  })

  context.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'window', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  })

  useLocalSetup()

  assert.equal(preferences.agentUrl, 'ws://127.0.0.1:9001')

  assert.equal(preferences.agentToken, 'fixture-only-secret')

  assert.equal(preferences.connectionAddresses.local, preferences.agentUrl)

  assert.ok(!cleaned.includes('fixture-only-secret'))
})

test('Docker 首次配置通过同源 WebSocket 交接连接，消费后移除会话口令', (context) => {
  setActivePinia(createPinia())
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const storage = new Map([
    ['coder-container-connection', '{"token":"docker-test-token"}'],
  ])

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: {
        href: 'https://coder.example.test:19006/#/pages/workspace/index',
        protocol: 'https:',
        host: 'coder.example.test:19006',
      },
      sessionStorage: {
        getItem: (key: string) => storage.get(key),
        removeItem: (key: string) => storage.delete(key),
      },
    },
  })

  context.after(() => {
    if (previous) {
      Object.defineProperty(globalThis, 'window', previous)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  })

  useLocalSetup()
  const preferences = usePreferencesStore()

  assert.equal(preferences.agentUrl, 'wss://coder.example.test:19006/agent')

  assert.equal(preferences.agentToken, 'docker-test-token')

  assert.equal(storage.size, 0)
})
