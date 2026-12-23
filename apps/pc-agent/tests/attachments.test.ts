import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { AttachmentStore } from '../src/services/AttachmentStore'
import { AgentGateway } from '../src/websocket/AgentGateway'
import { RelayBridge } from '../src/websocket/RelayBridge'
import { createRelay } from '../../relay-server/src/RelayServer.mjs'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { AgentRuntime } from '../src/services/AgentRuntime'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import type {
  RemoteAttachment,
  RemoteConversation,
  RemoteMessage,
} from '@coder/protocol/remote'
import { attachmentLimits, attachmentMarker } from '@coder/protocol/attachments'

class AttachmentRpc extends CodexRpcClient {
  inputs: { type: string; text?: string; path?: string }[] = []

  /** 返回固定 Codex 协议结果，不调用真实模型。
   * @param method 被调用的 Codex RPC 方法。
   * @param params 当前方法输入。
   */
  override async request<T>(method: string, params: unknown): Promise<T> {
    const value = params as { input?: AttachmentRpc['inputs'] }
    const turn = {
      id: 'turn',
      status: 'completed',
      items: [{ id: 'user', type: 'userMessage', content: this.inputs }],
    }

    if (method === 'turn/start') {
      this.inputs = value.input || []

      turn.items[0].content = this.inputs

      return { turn } as T
    }

    if (method === 'thread/start' || method === 'thread/read') {
      return {
        thread: {
          id: 'thread',
          cwd: process.cwd(),
          turns: this.inputs.length ? [turn] : [],
        },
      } as T
    }

    throw new Error('Unexpected RPC ' + method)
  }
}

/** 创建独立测试手机，响应与请求通过 requestId 匹配。
 * @param url 测试手机连接地址。
 */
async function connectPhone(url: string) {
  const socket = new WebSocket(url)
  const pending = new Map<
    string,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  let sequence = 0

  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString()) as RemoteMessage
    const request = pending.get(message.requestId || '')

    if (request) {
      clearTimeout(request.timer)

      pending.delete(message.requestId || '')

      if (message.error) {
        request.reject(new Error(message.error.message))
      } else {
        request.resolve(message.payload)
      }
    }
  })

  await once(socket, 'open')

  return {
    socket,
    request: <T>(action: string, payload: unknown = {}) =>
      new Promise<T>((resolve, reject) => {
        const requestId = String(++sequence)
        const timer = setTimeout(() => {
          pending.delete(requestId)

          reject(new Error('测试请求超时'))
        }, 5000)

        pending.set(requestId, {
          resolve: (value) => resolve(value as T),
          reject,
          timer,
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
  '手机经真实中转分块上传图片和文件，Codex 收到本地图片及文件路径，历史可恢复',
  { timeout: 15000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-attachments-'))
    const store = new AttachmentStore(root)
    const gateway = new AgentGateway(0, 'test-token')
    const rpc = new AttachmentRpc()
    const runtime = new AgentRuntime(
      new CodexAdapter(rpc),
      rpc,
      new ProjectRegistry([{ id: 'p', name: 'project', path: process.cwd() }]),
      gateway,
      undefined,
      store,
    )

    gateway.listen((message, client) => runtime.handle(message, client))

    await new Promise<void>((resolve) => setImmediate(resolve))
    const relay = createRelay({
      secret: 'attachment-test-secret-01234567890123456789',
      port: 0,
    })
    const port = await relay.listen()
    const bridge = new RelayBridge({
      url: 'ws://127.0.0.1:' + port,
      secret: 'attachment-test-secret-01234567890123456789',
      deviceId: 'test',
      localUrl: 'ws://127.0.0.1:' + gateway.port,
    })
    const ready = once(bridge, 'status')

    bridge.start()

    await ready
    const first = await connectPhone(bridge.phoneUrl)
    const second = await connectPhone(bridge.phoneUrl)

    try {
      await first.request('device.auth', { token: 'test-token' })

      await second.request('device.auth', { token: 'test-token' })
      const files: RemoteAttachment[] = []
      const bytes = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        Buffer.alloc(350000, 42),
      ])

      for (const entry of [
        { name: '../../截图.png', mime: 'image/png', data: bytes },
        {
          name: 'metadata.json',
          mime: 'text/plain',
          data: Buffer.from('需要读取的文件内容'),
        },
      ]) {
        const begin = await first.request<{ id: string }>('attachment.begin', {
          projectId: 'p',
          name: entry.name,
          mime: entry.mime,
          size: entry.data.length,
        })

        await assert.rejects(
          second.request('attachment.chunk', {
            projectId: 'p',
            id: begin.id,
            offset: 0,
            data: 'YQ==',
          }),
          new RegExp('失效'),
        )

        await assert.rejects(
          first.request('attachment.finish', { projectId: 'p', id: begin.id }),
          new RegExp('完整'),
        )

        for (
          let offset = 0;
          offset < entry.data.length;
          offset += attachmentLimits.chunkBytes
        ) {
          const reply = await first.request<{ offset: number }>(
            'attachment.chunk',
            {
              projectId: 'p',
              id: begin.id,
              offset,
              data: entry.data
                .subarray(offset, offset + attachmentLimits.chunkBytes)
                .toString('base64'),
            },
          )

          assert.equal(
            reply.offset,
            Math.min(entry.data.length, offset + attachmentLimits.chunkBytes),
          )
        }

        await assert.rejects(
          first.request('attachment.chunk', {
            projectId: 'p',
            id: begin.id,
            offset: 0,
            data: 'YQ==',
          }),
          new RegExp('分块'),
        )
        const file = await first.request<RemoteAttachment>(
          'attachment.finish',
          { projectId: 'p', id: begin.id },
        )

        assert.equal('path' in file, false)

        files.push(file)
      }

      await first.request('thread.start', { projectId: 'p' })
      const turn = await first.request<{
        items: { text: string; attachments: RemoteAttachment[] }[]
      }>('turn.start', {
        projectId: 'p',
        threadId: 'thread',
        text: '',
        attachmentIds: files.map((file) => file.id),
      })

      assert.deepEqual(turn.items[0].attachments, files)

      assert.equal(turn.items[0].text, '')

      assert.equal(
        rpc.inputs.filter((item) => item.type === 'localImage').length,
        1,
      )

      assert.match(rpc.inputs[0].text || '', new RegExp('file-metadata\\.json'))

      assert.ok(rpc.inputs[0].text?.includes(attachmentMarker))

      assert.deepEqual(readFileSync(rpc.inputs[1].path || ''), bytes)
      const history = await first.request<{ thread: RemoteConversation }>(
        'thread.read',
        { projectId: 'p', threadId: 'thread' },
      )

      assert.deepEqual(history.thread.turns[0].items[0].attachments, files)
      const restored: string[] = []
      let offset = 0

      while (offset < bytes.length) {
        const part = await first.request<{ data: string; offset: number }>(
          'attachment.read',
          { projectId: 'p', id: files[0].id, offset },
        )

        restored.push(part.data)

        offset = part.offset
      }

      assert.deepEqual(Buffer.from(restored.join(''), 'base64'), bytes)

      await assert.rejects(
        first.request('attachment.cancel', { projectId: 'p', id: files[0].id }),
        new RegExp('失效'),
      )
      const cancelled = await first.request<{ id: string }>(
        'attachment.begin',
        { projectId: 'p', name: '草稿.txt', size: 3 },
      )

      await first.request('attachment.cancel', {
        projectId: 'p',
        id: cancelled.id,
      })

      assert.equal(existsSync(join(root, cancelled.id)), false)
      const disconnected = await second.request<{ id: string }>(
        'attachment.begin',
        { projectId: 'p', name: '草稿.txt', size: 3 },
      )

      second.socket.close()

      await once(second.socket, 'close')

      await new Promise((resolve) => setTimeout(resolve, 40))

      assert.equal(existsSync(join(root, disconnected.id)), false)
    } finally {
      first.socket.terminate()

      second.socket.terminate()

      bridge.stop()

      gateway.close()

      store.close()

      await relay.close()

      rmSync(root, { recursive: true, force: true })
    }
  },
)
