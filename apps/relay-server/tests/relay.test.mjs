import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { WebSocket } from 'ws'
import { createRelay } from '../src/RelayServer.mjs'

const secret = 'test-only-relay-secret-01234567890123456789'
const agentHeaders = { headers: { Authorization: 'Bearer ' + secret } }

test(
  '中转拒绝错误电脑密钥、重复电脑标识，并返回无敏感信息的健康检查',
  { timeout: 5000 },
  async () => {
    const records = []
    const relay = createRelay({
      secret,
      port: 0,
      logger: (level, event, details) =>
        records.push({ level, event, ...details }),
    })
    const port = await relay.listen()
    const sockets = []

    try {
      const health = await fetch('http://127.0.0.1:' + port + '/healthz')

      assert.deepEqual(await health.json(), { ok: true })

      const unauthorized = new WebSocket(
        'ws://127.0.0.1:' + port + '/agent/test',
      )

      sockets.push(unauthorized)

      unauthorized.on('error', () => {})

      const denied = new Promise((resolve) => {
        unauthorized.on('unexpected-response', (_request, response) => {
          response.resume()

          unauthorized.terminate()

          resolve(response.statusCode)
        })
      })

      assert.equal(await denied, 401)
      const rejected = new WebSocket(
        'ws://127.0.0.1:' + port + '/agent/test',
        agentHeaders,
      )

      sockets.push(rejected)

      await once(rejected, 'open')
      const rejectedClosed = once(rejected, 'close')

      rejected.send(JSON.stringify({ type: 'register', secret: 'wrong' }))

      assert.equal((await rejectedClosed)[0], 4001)
      const first = new WebSocket(
        'ws://127.0.0.1:' + port + '/agent/test',
        agentHeaders,
      )

      sockets.push(first)

      await once(first, 'open')
      const ready = once(first, 'message')

      first.send(JSON.stringify({ type: 'register', secret }))

      assert.equal(JSON.parse((await ready)[0].toString()).type, 'ready')
      const duplicate = new WebSocket(
        'ws://127.0.0.1:' + port + '/agent/test',
        agentHeaders,
      )

      sockets.push(duplicate)

      await once(duplicate, 'open')
      const duplicateClosed = once(duplicate, 'close')

      duplicate.send(JSON.stringify({ type: 'register', secret }))

      assert.equal((await duplicateClosed)[0], 4009)
      const original = once(first, 'pong')

      first.ping()

      await original

      assert.equal(
        records.some((record) => record.event === 'agent_upgrade_rejected'),
        true,
      )

      assert.equal(
        records.some((record) => record.event === 'registration_conflict'),
        true,
      )

      assert.equal(
        records.some((record) => record.level === 'info'),
        false,
      )

      assert.equal(JSON.stringify(records).includes(secret), false)
    } finally {
      for (const socket of sockets) {
        socket.terminate()
      }

      await relay.close()
    }
  },
)

test(
  '电脑与手机正常连接及带连接关闭服务均不记录日志',
  { timeout: 5000 },
  async () => {
    const records = []
    const relay = createRelay({
      secret,
      port: 0,
      logger: (level, event) => records.push({ level, event }),
    })
    const port = await relay.listen()
    const agent = new WebSocket(
      'ws://127.0.0.1:' + port + '/agent/test',
      agentHeaders,
    )
    let phone

    try {
      await once(agent, 'open')
      const ready = once(agent, 'message')

      agent.send(JSON.stringify({ type: 'register', secret }))

      await ready

      phone = new WebSocket('ws://127.0.0.1:' + port + '/ws/test')

      await once(phone, 'open')

      assert.equal(records.length, 0)
    } finally {
      await relay.close()

      agent.terminate()

      phone?.terminate()
    }

    assert.equal(records.length, 0)
  },
)
