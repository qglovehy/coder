import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import type { RemoteMessage } from '@coder/protocol/remote'
import { ProviderGateway } from '../src/websocket/ProviderGateway'

for (const failed of [false, true]) {
  test(
    '重连恢复 CLI 时状态查询等待切换结束：' +
      (failed ? '切换失败仍可查询' : '不误报关闭'),
    async (context) => {
      const gateway = new ProviderGateway(0, 'readiness-test', 'codex', {})
      let release!: () => void
      let entered!: () => void
      let queried!: () => void
      let statusCalls = 0
      const switching = new Promise<void>((ready) => {
        entered = ready
      })
      const querying = new Promise<void>((ready) => {
        queried = ready
      })
      const hold = new Promise<void>((ready) => {
        release = ready
      })

      gateway.listen((message, client) => {
        if (message.action === 'device.status') {
          queried()
        }

        return gateway.handle(message, client, async () => {
          statusCalls++

          if (statusCalls === 1) {
            entered()

            await hold

            if (failed) {
              throw new Error('测试 CLI 恢复失败')
            }
          }

          return { online: true, capabilities: [] }
        })
      })

      await gateway.ready()
      const socket = new WebSocket('ws://127.0.0.1:' + gateway.port)
      const pending = new Map<string, (message: RemoteMessage) => void>()

      context.after(() => {
        release()

        socket.terminate()

        gateway.close()
      })

      socket.on('message', (raw) => {
        const message = JSON.parse(raw.toString()) as RemoteMessage

        if (message.type === 'response') {
          pending.get(message.requestId!)?.(message)

          pending.delete(message.requestId!)
        }
      })

      await once(socket, 'open')

      /** 发送独立请求，允许状态查询与 CLI 恢复并行到达。
       * @param action 网关业务动作。
       * @param payload 认证口令或 CLI 选择。
       */
      function request(action: string, payload: unknown = {}) {
        return new Promise<RemoteMessage>((ready) => {
          pending.set(action, ready)

          socket.send(
            JSON.stringify({
              version: 1,
              type: 'request',
              requestId: action,
              action,
              payload,
            }),
          )
        })
      }

      await request('device.auth', { token: 'readiness-test' })
      const selection = request('device.switchCli', { cliProvider: 'codex' })

      await switching
      let answered = false
      const status = request('device.status').then((response) => {
        answered = true

        return response
      })

      await querying

      // 等到网关处理完这轮消息，确认查询没有提前返回错误或旧状态。
      await new Promise<void>((ready) => setImmediate(ready))

      await new Promise<void>((ready) => setImmediate(ready))

      assert.equal(answered, false)

      assert.equal(statusCalls, 1)

      const mutation = await request('turn.start', {
        text: '不能在切换期间重放',
      })

      assert.match(mutation.error?.message || '', new RegExp('正在切换 CLI'))

      release()
      const selected = await selection
      const response = await status

      assert.equal(Boolean(selected.error), failed)

      assert.equal(response.error, undefined)

      assert.equal(
        (response.payload as { cliProvider: string }).cliProvider,
        'codex',
      )

      assert.equal(statusCalls, 2)
    },
  )
}
