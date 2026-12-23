import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { WebSocket } from 'ws'
import { createRelay } from '../../relay-server/src/RelayServer.mjs'
import { AgentGateway } from '../src/websocket/AgentGateway'
import { RelayBridge, relayOptions } from '../src/websocket/RelayBridge'
import { MessageChunks } from '@coder/protocol/messageChunks'

const secret = 'test-only-relay-secret-01234567890123456789'

test(
  '长会话分块穿过直连和中转，超过旧 32MB 上限仍完整且后续事件有序',
  { timeout: 30000 },
  async (context) => {
    const gateway = new AgentGateway(0, 'fixture')
    const text = '中文😀'.repeat(4 * 1024 * 1024)

    assert.ok(Buffer.byteLength(text) > 32 * 1024 * 1024)

    gateway.listen(async (message, client) => {
      if (message.action === 'thread.read') {
        gateway.send(client, {
          version: 1,
          type: 'event',
          action: 'history',
          payload: text,
        })
      }

      return { done: true }
    })

    await gateway.ready()
    const relay = createRelay({ secret, port: 0 })
    const port = await relay.listen()
    const bridge = new RelayBridge({
      url: 'ws://127.0.0.1:' + port,
      secret,
      deviceId: 'large-history',
      localUrl: 'ws://127.0.0.1:' + gateway.port,
    })
    const clients: WebSocket[] = []

    context.after(async () => {
      for (const client of clients) {
        client.terminate()
      }

      bridge.stop()

      gateway.close()

      await relay.close()
    })

    const online = once(bridge, 'status')

    bridge.start()

    await online

    for (const url of ['ws://127.0.0.1:' + gateway.port, bridge.phoneUrl]) {
      const client = await phone(url)

      clients.push(client.socket)
      let frames = 0
      let probe: Promise<unknown> | undefined
      let metadata: Promise<unknown> | undefined

      client.socket.on('message', (raw) => {
        assert.ok(Buffer.byteLength(raw.toString()) < 64 * 1024)

        frames++

        if (JSON.parse(raw.toString()).type === 'transport.chunk' && !probe) {
          probe = client.request('transport.ping').then((result) => {
            assert.equal(
              client.events.length,
              0,
              '连接探测不能等待大正文发送完成',
            )

            return result
          })

          metadata = client.request('project.list').then((result) => {
            assert.equal(client.events.length, 0, '轻量信息不能排在大正文后面')

            return result
          })
        }
      })

      await client.request('device.auth', {
        token: 'fixture',
        chunkedMessages: true,
      })

      assert.deepEqual(await client.request('thread.read'), { done: true })

      assert.deepEqual(await probe, { connected: true })

      assert.deepEqual(await metadata, { done: true })

      assert.equal(client.events.length, 1)

      assert.equal(client.events[0].payload, text)

      assert.ok(frames > 1000)

      assert.equal(client.socket.readyState, WebSocket.OPEN)
    }
  },
)

/** 轮询等待异步事件出现，避免固定睡眠在并行负载下抖动。
 * @param condition 观察到目标事件后为真的断言条件。
 */
async function eventually(condition: () => boolean) {
  const deadline = Date.now() + 4000

  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail('Expected asynchronous fixture condition was not reached')
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
}

/** 建立测试手机连接并收集事件，所有请求都有截止时间。
 * @param url 手机接入中转的 URL。
 */
async function phone(url: string) {
  const socket = new WebSocket(url)
  const chunks = new MessageChunks()
  const events: { action: string; payload: unknown }[] = []
  const pending = new Map<
    string,
    (message: { payload: unknown; error?: { message: string } }) => void
  >()
  let sequence = 0

  socket.on('message', (raw) => {
    let message = JSON.parse(raw.toString())

    if (message.type === 'transport.chunk') {
      const complete = chunks.accept(message)

      if (complete === undefined) {
        return
      }

      message = JSON.parse(complete)
    }

    if (message.type === 'event') {
      events.push(message)
    } else {
      pending.get(message.requestId)?.(message)
    }
  })

  await once(socket, 'open')

  return {
    socket,
    events,
    request: (action: string, payload: unknown = {}) =>
      new Promise<unknown>((resolve, reject) => {
        const requestId = String(++sequence)
        const timer = setTimeout(
          () => reject(new Error('request timed out')),
          15000,
        )

        pending.set(requestId, (message) => {
          clearTimeout(timer)

          pending.delete(requestId)

          if (message.error) {
            reject(new Error(message.error.message))
          } else {
            resolve(message.payload)
          }
        })

        socket.send(
          JSON.stringify({
            version: 1,
            type: 'request',
            requestId,
            action,
            payload,
          }),
        )
      }),
  }
}

test(
  '公网中转保留电脑口令认证、隔离两部手机订阅、电脑离线关闭旧连接并可重连',
  { timeout: 10000 },
  async () => {
    const gateway = new AgentGateway(0, 'phone-test-token')

    gateway.listen(async (message, client) => {
      if (message.action === 'subscribe') {
        client.threads.add((message.payload as { threadId: string }).threadId)
      }

      return message.payload
    })

    await gateway.ready()
    let relay = createRelay({ secret, port: 0 })
    const port = await relay.listen()
    const url = 'ws://127.0.0.1:' + port
    const bridge = new RelayBridge({
      url,
      secret,
      deviceId: 'test-pc',
      localUrl: 'ws://127.0.0.1:' + gateway.port,
      retryMs: 20,
    })
    const online = once(bridge, 'status')

    bridge.start()

    assert.equal((await online)[0].online, true)
    const clients: WebSocket[] = []

    try {
      const first = await phone(bridge.phoneUrl)
      const second = await phone(bridge.phoneUrl)
      const wrong = await phone(bridge.phoneUrl)

      clients.push(first.socket, second.socket, wrong.socket)
      const wrongClosed = once(wrong.socket, 'close')

      await assert.rejects(
        wrong.request('device.auth', { token: 'wrong' }),
        new RegExp('连接口令不正确'),
      )

      assert.equal((await wrongClosed)[0], 4001)

      await first.request('device.auth', { token: 'phone-test-token' })

      await second.request('device.auth', { token: 'phone-test-token' })

      await first.request('subscribe', { threadId: 'first-thread' })

      await second.request('subscribe', { threadId: 'second-thread' })

      const largeReply = 'x'.repeat(1024 * 1024)

      // 请求本身受 256KB 限制；大历史结果经真实网关广播，验证回程分片上限。
      gateway.broadcast('large.history', { text: largeReply }, 'first-thread')

      await eventually(() => first.events.length > 0)

      assert.deepEqual(
        first.events.map((event) => event.action),
        ['large.history'],
      )

      assert.deepEqual(first.events[0].payload, { text: largeReply })

      // 同一连接的响应排在此前已发送的广播之后，收到响应后再断言订阅隔离。
      assert.deepEqual(await second.request('echo', { barrier: true }), {
        barrier: true,
      })

      assert.equal(second.events.length, 0)
      const offline = once(first.socket, 'close')

      bridge.stop()

      assert.equal((await offline)[0], 4004)
      const reconnected = once(bridge, 'status')

      bridge.start()

      assert.equal((await reconnected)[0].online, true)
      const restored = await phone(bridge.phoneUrl)

      clients.push(restored.socket)

      await restored.request('device.auth', { token: 'phone-test-token' })

      assert.deepEqual(await restored.request('echo', { ok: true }), {
        ok: true,
      })

      assert.equal(restored.events.length, 0)

      const recovered = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('reconnect timed out')),
          3000,
        )

        bridge.on('status', (status) => {
          if (status.online) {
            clearTimeout(timer)

            resolve()
          }
        })
      })

      await relay.close()

      relay = createRelay({ secret, port })

      await relay.listen()

      await recovered

      const fresh = await phone(bridge.phoneUrl)

      clients.push(fresh.socket)

      await fresh.request('device.auth', { token: 'phone-test-token' })

      assert.deepEqual(await fresh.request('echo', { restarted: true }), {
        restarted: true,
      })

      assert.equal(fresh.events.length, 0)
    } finally {
      for (const socket of clients) {
        socket.terminate()
      }

      bridge.stop()

      await relay.close()

      gateway.close()
    }
  },
)

test(
  '电脑注册密钥错误时提示修正配置并停止重试',
  { timeout: 5000 },
  async () => {
    const relay = createRelay({ secret, port: 0 })
    const port = await relay.listen()
    const bridge = new RelayBridge({
      url: 'ws://127.0.0.1:' + port,
      secret: 'wrong-test-only-secret-01234567890123456789',
      deviceId: 'test-pc',
      localUrl: 'ws://127.0.0.1:1',
      retryMs: 20,
    })
    const statuses: unknown[] = []

    bridge.on('status', (status) => statuses.push(status))

    try {
      const rejected = once(bridge, 'status')

      bridge.start()

      const status = (await rejected)[0]

      assert.equal(status.online, false)

      assert.match(status.message, new RegExp('RELAY_SECRET'))

      await new Promise((resolve) => setTimeout(resolve, 80))

      assert.equal(statuses.length, 1)
    } finally {
      bridge.stop()

      await relay.close()
    }
  },
)

test('中转配置从文件取地址，环境变量可覆盖，禁用时保留局域网模式', () => {
  const config = {
    relayEnabled: true,
    relayUrl: 'ws://60.205.203.200',
    deviceId: 'my-pc',
  }

  assert.equal(
    relayOptions({ RELAY_SECRET: secret }, 8787, config)?.url,
    config.relayUrl,
  )

  assert.equal(
    relayOptions({}, 8787, { ...config, relayEnabled: false }),
    undefined,
  )

  assert.throws(
    () => relayOptions({}, 8787, config),
    new RegExp('RELAY_SECRET'),
  )

  assert.throws(
    () =>
      relayOptions(
        { RELAY_SECRET: secret, RELAY_URL: 'https://example.com' },
        8787,
      ),
    new RegExp('RELAY_URL'),
  )

  assert.equal(
    relayOptions(
      {
        RELAY_SECRET: secret,
        RELAY_URL: 'wss://example.com',
        RELAY_DEVICE_ID: 'second',
      },
      8787,
      config,
    )?.deviceId,
    'second',
  )
})
