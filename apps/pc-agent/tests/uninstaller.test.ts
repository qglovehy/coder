import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { Uninstaller } from '../src/services/Uninstaller'
import { ProviderGateway } from '../src/websocket/ProviderGateway'

test('卸载入口合并准备请求，只返回独立网页地址，准备失败后允许重试', async () => {
  let calls = 0
  let finish!: (result: {
    staging: string
    origin: string
    token: string
  }) => void
  const service = new Uninstaller(async () => {
    calls++

    if (calls === 1) {
      throw new Error('卸载界面启动失败')
    }

    return new Promise((resolve) => {
      finish = resolve
    })
  })

  await assert.rejects(service.open(), new RegExp('启动失败'))
  const first = service.open()
  const duplicate = service.open()

  assert.equal(first, duplicate)

  assert.equal(calls, 2)

  finish({
    staging: '/temporary/uninstaller',
    origin: 'http://127.0.0.1:45678',
    token: 'a'.repeat(64),
  })

  assert.deepEqual(await first, {
    url: 'http://127.0.0.1:45678/#' + 'a'.repeat(64),
  })
})

for (const kind of ['providers'] as const) {
  test(
    '卸载入口只允许认证请求，由网关处理且不启动删除操作：' + kind,
    { timeout: 15000 },
    async (context) => {
      let calls = 0
      const url = 'http://127.0.0.1:45678/#' + 'b'.repeat(64)

      context.mock.method(Uninstaller.prototype, 'open', async () => {
        calls++

        return { url }
      })
      const gateway = new ProviderGateway(
        0,
        'uninstaller-test-only',
        'codex',
        {},
      )

      gateway.listen((message, client) =>
        gateway.handle(message, client, async () => {
          throw new Error('卸载入口不应依赖 CLI 运行时')
        }),
      )

      await gateway.ready()
      let socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

      context.after(() => {
        socket.terminate()

        gateway.close()
      })

      await once(socket, 'open')

      /** 使用真实 WebSocket 验证认证与卸载入口的响应契约。
       * @param action 网关业务动作。
       * @param payload 认证口令或空业务参数。
       */
      async function request(action: string, payload: unknown = {}) {
        const reply = once(socket, 'message')

        socket.send(
          JSON.stringify({
            version: 1,
            type: 'request',
            requestId: action + calls,
            action,
            payload,
          }),
        )

        return JSON.parse((await reply)[0].toString())
      }

      const unauthorizedClosed = once(socket, 'close')

      assert.match(
        (await request('device.openUninstaller')).error.message,
        new RegExp('先输入连接口令'),
      )

      assert.equal(calls, 0)

      await unauthorizedClosed

      socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

      await once(socket, 'open')

      await request('device.auth', { token: 'uninstaller-test-only' })

      assert.deepEqual((await request('device.openUninstaller')).payload, {
        url,
      })

      assert.equal(calls, 1)
    },
  )
}
