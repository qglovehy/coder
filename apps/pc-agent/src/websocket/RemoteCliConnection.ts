import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'
import type { RemoteMessage } from '@coder/protocol/remote'

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (cause: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** 为一部手机维持一个 CLI 的上游连接，切换界面不会结束后台任务。 */
export class RemoteCliConnection extends EventEmitter {
  private socket?: WebSocket
  private opening?: Promise<void>
  private pending = new Map<string, PendingRequest>()
  private ready = false
  private stopped = false

  /** 记录内部地址、认证口令和要选中的 CLI。
   * @param url 仅供电脑代理访问的上游地址。
   * @param token 各代理共用的连接口令。
   * @param provider 此连接固定使用的 CLI 标识。
   */
  constructor(
    private url: string,
    private token: string,
    private provider: string,
  ) {
    super()
  }

  /** 建立连接并认证、选中 CLI，重复调用复用已有连接。 */
  async open() {
    if (this.stopped) {
      throw new Error('CLI 转发连接已关闭')
    }

    if (this.opening) {
      return this.opening
    }

    if (this.ready) {
      return
    }

    const socket = new WebSocket(this.url, {
      handshakeTimeout: 10000,
      maxPayload: 64 * 1024 * 1024,
      perMessageDeflate: false,
    })

    this.socket = socket
    const opening = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => socket.terminate(), 10000)

      socket.on('message', (raw) => {
        try {
          const message = JSON.parse(raw.toString()) as RemoteMessage

          if (message.version !== 1) {
            throw new Error('上游 CLI 响应格式无效')
          }

          if (message.type === 'response') {
            const pending = this.pending.get(message.requestId || '')

            if (pending) {
              clearTimeout(pending.timer)

              this.pending.delete(message.requestId!)

              if (message.error) {
                pending.reject(new Error(message.error.message))
              } else {
                pending.resolve(message.payload)
              }
            }
          } else if (message.type === 'event' && this.ready) {
            this.emit('event', message)
          }
        } catch {
          socket.terminate()
        }
      })

      socket.once('open', () => {
        void (async () => {
          await this.request('device.auth', { token: this.token })
          const status = (await this.request('device.switchCli', {
            cliProvider: this.provider,
          })) as { cliProvider?: string } | null

          if (
            this.stopped ||
            this.socket !== socket ||
            status?.cliProvider !== this.provider
          ) {
            throw new Error('上游代理没有确认 CLI 切换')
          }

          this.ready = true

          clearTimeout(timeout)

          resolve()
        })().catch((cause) => {
          socket.terminate()

          reject(cause)
        })
      })

      socket.on('error', () => {
        /* close 统一报告断线，不记录业务内容或口令。 */
      })

      socket.once('close', () => {
        clearTimeout(timeout)
        const wasReady = this.ready

        this.ready = false

        this.rejectPending('上游 CLI 连接已断开，未确认的操作不会自动重发')

        reject(
          new Error(
            '无法连接 ' + this.provider + ' 代理，请检查电脑端启动状态',
          ),
        )

        if (wasReady && !this.stopped) {
          this.emit(
            'offline',
            this.provider + ' 代理连接已断开，请重启电脑代理',
          )
        }
      })
    })

    this.opening = opening

    try {
      await opening
    } finally {
      if (this.opening === opening) {
        this.opening = undefined
      }
    }
  }

  /** 发送请求并保留独立 ID，超时后不自动重发写操作。
   * @param action 已有手机协议动作。
   * @param payload 动作参数。
   * @param timeout 本轮请求允许等待的毫秒数。
   */
  request(action: string, payload: unknown, timeout = 35000): Promise<unknown> {
    if (
      this.stopped ||
      this.socket?.readyState !== WebSocket.OPEN ||
      this.pending.size >= 128
    ) {
      return Promise.reject(new Error('上游 CLI 连接不可用或请求过多'))
    }

    const requestId = randomUUID()

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)

        reject(new Error('上游 CLI 请求超时，请刷新会话确认执行状态'))
      }, timeout)

      this.pending.set(requestId, { resolve, reject, timer })

      try {
        this.socket!.send(
          JSON.stringify({
            version: 1,
            type: 'request',
            requestId,
            action,
            payload,
          }),
        )
      } catch (cause) {
        clearTimeout(timer)

        this.pending.delete(requestId)

        reject(cause)
      }
    })
  }

  /** 拒绝所有未完成请求，避免请求在断线后悬挂。
   * @param message 用户可以理解的断线原因。
   */
  private rejectPending(message: string) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)

      pending.reject(new Error(message))
    }

    this.pending.clear()
  }

  /** 释放手机归属的转发连接，后台 CLI 任务继续由独立服务管理。 */
  close() {
    this.stopped = true

    this.rejectPending('CLI 转发连接已关闭')

    this.socket?.terminate()
  }
}
