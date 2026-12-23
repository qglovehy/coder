import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import type { RemoteMessage } from '@coder/protocol/remote'
import { AgentGateway, type AgentClient } from '../src/websocket/AgentGateway'
import { CliGateway } from '../src/claude/CliGateway'

/** 创建真实网关与转发连接，用独立业务处理器观察 CLI 分流。
 * @param context 测试上下文，负责释放服务和连接。
 */
async function fixture(context: TestContext) {
  const token = 'shared-test-token'
  const calls: { provider: string; action: string; payload: unknown }[] = []
  const codex = new AgentGateway(0, token)
  let release!: (value: unknown) => void

  codex.listen(async (message, client) => {
    calls.push({
      provider: 'codex',
      action: message.action,
      payload: message.payload,
    })

    if (message.action === 'turn.start') {
      return new Promise((resolve) => {
        release = resolve
      })
    }

    if (message.action === 'device.status') {
      return { online: true, capabilities: ['attachment.upload', 'turn.steer'] }
    }

    if (message.action === 'thread.resume') {
      client.threads.add('codex-thread')
    }

    return {
      provider: 'codex',
      action: message.action,
      payload: message.payload,
    }
  })

  await codex.ready()
  const gateway = new CliGateway(0, token, 'ws://127.0.0.1:' + codex.port)
  const claude = async (message: RemoteMessage, client: AgentClient) => {
    calls.push({
      provider: 'claude',
      action: message.action,
      payload: message.payload,
    })

    if (message.action === 'device.status') {
      return {
        online: true,
        cliProvider: 'claude',
        capabilities: ['attachment.upload', 'turn.steer'],
      }
    }

    if (message.action === 'thread.resume') {
      client.threads.add('claude-thread')
    }

    return {
      provider: 'claude',
      action: message.action,
      payload: message.payload,
    }
  }

  gateway.listen((message, client) => gateway.handle(message, client, claude))

  await gateway.ready()

  context.after(() => {
    gateway.close()

    codex.close()
  })

  /** 连接手机并只发送一次认证，之后使用同一 socket 切换 CLI。 */
  async function phone() {
    const socket = new WebSocket('ws://127.0.0.1:' + gateway.port)
    const events: RemoteMessage[] = []
    const sent: string[] = []
    const pending = new Map<
      string,
      { resolve: (value: unknown) => void; reject: (cause: Error) => void }
    >()

    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as RemoteMessage

      if (message.type === 'event') {
        events.push(message)
      } else {
        const request = message.requestId && pending.get(message.requestId)

        if (request) {
          pending.delete(message.requestId!)

          if (message.error) {
            request.reject(new Error(message.error.message))
          } else {
            request.resolve(message.payload)
          }
        }
      }
    })

    await once(socket, 'open')

    context.after(() => socket.terminate())

    /** 发出原协议请求，保留请求标识和真实错误。
     * @param action 原业务动作或切换动作。
     * @param payload 业务参数。
     */
    function request<T = Record<string, unknown>>(
      action: string,
      payload: unknown = {},
    ): Promise<T> {
      const requestId = randomUUID()

      sent.push(action)

      return new Promise<T>((resolve, reject) => {
        pending.set(requestId, {
          resolve: (value) => resolve(value as T),
          reject,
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
      })
    }

    await request('device.auth', { token })

    return { socket, events, sent, request }
  }

  return {
    gateway,
    codex,
    calls,
    phone,
    complete: (value: unknown) => release(value),
  }
}

/** 等待 socket 事件到达，以有界等待避免未完成测试挂起。
 * @param condition 事件或请求处理已到达的条件。
 */
async function eventually(condition: () => boolean) {
  const deadline = Date.now() + 2000

  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail('Expected gateway event was not received')
    }

    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test(
  '一个口令一次手机认证，在同一 socket 内分流模型、额度、附件和引导动作',
  { timeout: 5000 },
  async (context) => {
    const f = await fixture(context)
    const phone = await f.phone()
    const status = await phone.request<{
      cliProvider: string
      capabilities: string[]
    }>('device.status')

    assert.equal(status.cliProvider, 'codex')

    assert.ok(status.capabilities.includes('device.switchCli'))

    for (const provider of ['claude', 'codex']) {
      const selected = await phone.request('device.switchCli', {
        cliProvider: provider,
      })

      assert.equal(selected.cliProvider, provider)

      for (const action of [
        'model.list',
        'usage.read',
        'attachment.begin',
        'attachment.chunk',
        'attachment.finish',
        'turn.steer',
        'promptQueue.enqueue',
      ]) {
        const payload = {
          marker: '原参数',
          chunk: 'AA==',
          attachments: [{ id: 'image', mime: 'image/png' }],
        }
        const response = await phone.request(action, payload)

        assert.equal(response.provider, provider)

        assert.deepEqual(response.payload, payload)
      }
    }

    assert.equal(
      phone.sent.filter((action) => action === 'device.auth').length,
      1,
    )

    assert.equal(phone.socket.readyState, WebSocket.OPEN)
  },
)

test(
  '两部手机选择互不影响，Claude 与 Codex 的会话事件不会串入另一套界面',
  { timeout: 5000 },
  async (context) => {
    const f = await fixture(context)
    const first = await f.phone()
    const second = await f.phone()

    await first.request('device.switchCli', { cliProvider: 'claude' })

    await first.request('thread.resume')

    await second.request('thread.resume')

    f.gateway.broadcast('turn.delta', { marker: 'claude' }, 'claude-thread')

    f.codex.broadcast('turn.delta', { marker: 'codex' }, 'codex-thread')

    await eventually(
      () => first.events.length === 1 && second.events.length === 1,
    )

    assert.deepEqual(first.events[0].payload, { marker: 'claude' })

    assert.deepEqual(second.events[0].payload, { marker: 'codex' })

    assert.equal((await second.request('device.status')).cliProvider, 'codex')

    await assert.rejects(
      first.request('device.switchCli', { cliProvider: 'invalid' }),
      new RegExp('请选择'),
    )

    assert.equal((await first.request('device.status')).cliProvider, 'claude')
  },
)

test(
  '切换丢弃旧操作的迟到响应，不重发或中断原 CLI 任务',
  { timeout: 5000 },
  async (context) => {
    const f = await fixture(context)
    const phone = await f.phone()
    const started = phone.request('turn.start', { text: '继续后台执行' })
    const rejection = assert.rejects(started, new RegExp('CLI 已切换'))

    await eventually(() => f.calls.some((call) => call.action === 'turn.start'))

    await phone.request('device.switchCli', { cliProvider: 'claude' })

    f.complete({ id: 'codex-turn' })

    await rejection

    assert.equal(
      f.calls.filter((call) => call.action === 'turn.start').length,
      1,
    )

    assert.equal(
      f.calls.some((call) => call.action === 'turn.interrupt'),
      false,
    )

    assert.equal((await phone.request('device.status')).cliProvider, 'claude')
  },
)

test(
  'Codex 上游断线不影响已选 Claude，切回失败保留 Claude 选择',
  { timeout: 5000 },
  async (context) => {
    const f = await fixture(context)
    const phone = await f.phone()

    await phone.request('device.status')

    await phone.request('device.switchCli', { cliProvider: 'claude' })

    f.codex.close()

    await eventually(() => f.codex.port === 0)

    await assert.rejects(
      phone.request('device.switchCli', { cliProvider: 'codex' }),
      new RegExp('无法连接|断开'),
    )

    assert.equal((await phone.request('device.status')).cliProvider, 'claude')

    assert.equal(
      phone.events.some((event) => event.action === 'device.offline'),
      false,
    )
  },
)
