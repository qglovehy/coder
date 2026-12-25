import { ref } from 'vue'
import { createRemoteSocket, type RemoteSocket } from './socket'
import type { RemoteMessage } from '../types/protocol'
import { MessageChunks, type MessageChunk } from '@coder/protocol/messageChunks'
import {
  richTextFormatAction,
  richTextImageEditAction,
} from '@coder/protocol/richText'
import {
  protectConnectionSecret,
  recordConnectionDiagnostic,
  recordConnectionReceive,
} from './connectionDiagnostics'
import { applicationVisible } from './platform'
import {
  activityRuntime,
  beginActivityContext,
  flushActivity,
  installActivitySink,
  protectActivitySecrets,
  recordActivity,
} from './activityLog'

interface PendingRequest {
  action: string
  startedAt: number
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** 区分服务端明确返回的错误与网络中断。 */
class RemoteRequestError extends Error {}

// 只补取跨连接一致的读取；CLI 上下文相关数据由工作区恢复后同步。
const reconnectReadActions = new Set([
  'project.list',
  'thread.list',
  'thread.archiveList',
  'thread.archivePage',
  'device.status',
  'device.relayStatus',
  'device.battery',
  'device.temperature',
  'api.connections',
  'mail.configuration',
  'speech.configuration',
  'directory.list',
])

export type ConnectionStatus =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting'

export class WebSocketTransport {
  readonly status = ref<ConnectionStatus>('disconnected')
  readonly activityLogsSupported = ref(false)
  private socket: RemoteSocket | null = null
  private pending = new Map<string, PendingRequest>()
  private listeners = new Set<(message: RemoteMessage) => void>()
  private url = ''
  private token = ''
  private retryTimer?: ReturnType<typeof setTimeout>
  private retries = 0
  private manual = true
  private generation = 0
  private session = 0
  private opening?: Promise<void>
  private resuming?: Promise<boolean>
  private previouslyConnected = false
  private chunks = new MessageChunks()
  private received = 0
  private healthTimer?: ReturnType<typeof setInterval>
  private stabilityTimer?: ReturnType<typeof setTimeout>
  private transportPing = false
  private lastStreamAt?: number
  private closeConnection?: (error: Error, terminal?: boolean) => void

  /**
   * 连接代理，并使用首条业务请求认证口令。
   * @param url 电脑端的 ws 或 wss 地址。
   * @param token 电脑端显示的连接口令，仅保存在内存。
   */
  async connect(url: string, token: string) {
    protectConnectionSecret(token)

    const value = url.trim()

    if (
      !new RegExp('^wss?:\\/\\/[^\\s/@?#]+(?::[0-9]+)?(?:\\/[^\\s?#]*)?$').test(
        value,
      )
    ) {
      throw new Error('请输入有效的 ws://电脑IP:8787 地址')
    }
    // #ifdef H5
    const address = new URL(value)

    if (window.location.protocol === 'https:' && address.protocol !== 'wss:') {
      throw new Error('HTTPS 页面需要 wss 地址；局域网调试请使用 HTTP 页面')
    }
    // #endif

    this.disconnect()

    beginActivityContext(value, token)

    this.url = value

    this.token = token

    this.manual = false

    this.retries = 0

    this.previouslyConnected = false

    await this.open()
  }

  /** 合并同时发生的重连请求，避免前台恢复和退避重试创建多个连接。 */
  private open(): Promise<void> {
    if (this.opening) {
      return this.opening
    }
    const attempt = this.openSocket()

    this.opening = attempt

    /** 清理本次连接任务，不影响后续新连接。 */
    const clear = () => {
      if (this.opening === attempt) {
        this.opening = undefined
      }
    }

    void attempt.then(clear, clear)

    return attempt
  }

  /** 打开连接、认证并通知状态层恢复会话。 */
  private async openSocket() {
    const generation = ++this.generation

    this.lastStreamAt = undefined

    recordConnectionDiagnostic('connection.opening', {
      generation,
      endpoint: this.url,
    })

    this.status.value =
      this.previouslyConnected || this.retries ? 'reconnecting' : 'connecting'
    const socket = createRemoteSocket(this.url)

    this.socket = socket

    await new Promise<void>((resolve, reject) => {
      let authenticated = false
      let closed = false

      /** 结束失效连接；不依赖原生层一定发送 onClose。
       * @param error 连接失败原因。
       * @param terminal 是否需要停止自动重连。
       */
      const close = (error: Error, terminal = false) => {
        if (closed) {
          return
        }

        closed = true

        clearTimeout(timeout)

        reject(error)

        if (generation !== this.generation) {
          return
        }

        recordConnectionDiagnostic('connection.closed', {
          generation,
          reason: error.message,
          pending: this.pending.size,
        })

        clearInterval(this.healthTimer)

        clearTimeout(this.stabilityTimer)

        this.chunks.clear()

        if (terminal) {
          this.manual = true
        }

        this.rejectPending('连接已断开，未确认的操作不会自动重发')

        this.status.value = 'disconnected'

        this.emit({
          version: 1,
          type: 'event',
          action: 'transport.disconnected',
          payload: null,
        })

        try {
          socket.close()
        } catch {
          // 原生连接已失效时关闭可能失败，仍继续安排重连。
        }

        if (!this.manual && this.previouslyConnected) {
          this.scheduleReconnect()
        }
      }
      const timeout = setTimeout(() => {
        close(new Error('连接超时，请确认电脑地址与防火墙设置'))
      }, 10000)

      this.closeConnection = close

      socket.onmessage = (event) => {
        if (generation !== this.generation || closed) {
          return
        }

        this.handleMessage(event.data)
      }

      socket.onopen = async () => {
        if (generation !== this.generation || closed) {
          socket.close()

          reject(new Error('连接已被新的连接替代'))

          return
        }

        try {
          recordConnectionDiagnostic('connection.open', { generation })

          const capabilities = await this.sendRequest<{
            transportPing?: boolean
            activityLogs?: boolean
          }>('device.auth', {
            token: this.token,
            chunkedMessages: true,
            runtime: activityRuntime(),
          })

          if (generation !== this.generation || closed) {
            return
          }

          authenticated = true

          recordConnectionDiagnostic('connection.authenticated', { generation })

          this.transportPing = capabilities?.transportPing === true

          this.activityLogsSupported.value = capabilities?.activityLogs === true

          this.previouslyConnected = true

          this.stabilityTimer = setTimeout(() => {
            if (generation === this.generation && !closed) {
              this.retries = 0
            }
          }, 30000)

          this.status.value = 'connected'

          if (this.activityLogsSupported.value) {
            void flushActivity()
          }

          this.monitorConnection(generation)

          this.emit({
            version: 1,
            type: 'event',
            action: 'transport.connected',
            payload: null,
          })

          clearTimeout(timeout)

          resolve()
        } catch (error) {
          if (generation !== this.generation) {
            reject(error)

            return
          }

          close(
            error instanceof Error ? error : new Error('认证失败'),
            error instanceof RemoteRequestError,
          )
        }
      }

      socket.onerror = (event) => {
        recordConnectionDiagnostic('connection.error', {
          generation,
          reason: event?.message,
        })

        close(new Error('无法连接电脑代理，请检查地址、网络和端口'))
      }

      socket.onclose = (event) => {
        recordConnectionDiagnostic('connection.close_event', {
          generation,
          code: event.code,
          reason: event.reason,
        })

        close(
          new Error(
            event.code === 4001
              ? '连接口令不正确'
              : event.code === 4004
                ? '电脑代理不在线，请先在电脑启动代理并连接中转服务器'
                : authenticated
                  ? '连接已断开'
                  : '连接已关闭，请检查网络和电脑代理',
          ),
          event.code === 4001,
        )
      }
    })
  }

  /** 只检查代理连接，不查询可能卡在 CLI 上的业务状态。
   * @param timeout 连接探测的等待上限。
   */
  private probe(timeout: number) {
    return this.transportPing
      ? this.sendRequest('transport.ping', {}, timeout)
      : this.sendRequest('device.auth', { token: this.token }, timeout)
  }

  /** 最近收到正文或有效分块时，现有连接已经确认可用。 */
  private receivingContent() {
    return (
      this.lastStreamAt !== undefined && Date.now() - this.lastStreamAt < 15000
    )
  }

  /** 后台挂起或事件循环长时间暂停后，过期探测不能作为断线依据。
   * @param startedAt 本次探测开始时间。
   * @param timeout 探测原定等待时间。
   */
  private probeExpiredWhileSuspended(startedAt: number, timeout: number) {
    const deferred =
      !applicationVisible.value || Date.now() - startedAt > timeout + 2000

    if (deferred) {
      recordConnectionDiagnostic('connection.probe_deferred', {
        generation: this.generation,
        durationMs: Date.now() - startedAt,
      })
    }

    return deferred
  }

  /** 检测没有关闭事件的半开连接；持续收到业务内容时不增加探测请求。
   * @param generation 本次已认证连接的代次，旧探测不得关闭新连接。
   */
  private monitorConnection(generation: number) {
    clearInterval(this.healthTimer)
    let received = this.received
    let probing = false

    this.healthTimer = setInterval(async () => {
      if (
        generation !== this.generation ||
        probing ||
        !applicationVisible.value
      ) {
        return
      }

      if (received !== this.received) {
        received = this.received

        return
      }

      probing = true
      const before = this.received
      const startedAt = Date.now()

      try {
        await this.probe(8000)
      } catch {
        if (
          generation === this.generation &&
          before === this.received &&
          !this.probeExpiredWhileSuspended(startedAt, 8000)
        ) {
          this.closeConnection?.(new Error('连接无响应，正在重新连接'))
        }
      } finally {
        probing = false

        received = this.received
      }
    }, 20000)
  }

  /** 非主动断线立即重连一次，失败后退避重试，不自动重发写操作。 */
  private scheduleReconnect() {
    if (this.manual || this.retryTimer) {
      return
    }

    this.status.value = 'reconnecting'
    const retry = this.retries++
    const delay =
      retry === 0 ? 0 : Math.min(1000 * 2 ** Math.min(retry, 4), 15000)
    const generation = this.generation

    recordConnectionDiagnostic('connection.retry', {
      generation,
      delayMs: delay,
    })

    this.retryTimer = setTimeout(async () => {
      this.retryTimer = undefined

      if (this.manual || generation !== this.generation) {
        return
      }

      try {
        await this.open()
      } catch {
        if (!this.manual && this.generation === generation + 1) {
          this.scheduleReconnect()
        }
      }
    }, delay)
  }

  /** 等待正在进行的认证，或立即尝试一次重连。 */
  private async ensureConnected() {
    if (this.manual || !this.url) {
      throw new Error('尚未连接电脑')
    }

    if (this.status.value === 'connected' && this.socket?.readyState === 1) {
      return
    }

    if (this.opening) {
      await this.opening

      return
    }

    this.closeConnection?.(new Error('连接已失效，正在重新连接'))

    clearTimeout(this.retryTimer)

    this.retryTimer = undefined

    await this.open()
  }

  /** 返回前台时验证电脑是否可达；连接假在线或已断开时立即重连。 */
  resume(): Promise<boolean> {
    if (this.manual || !this.url) {
      return Promise.resolve(false)
    }

    if (this.resuming) {
      return this.resuming
    }
    const attempt = this.recover()

    this.resuming = attempt

    /** 释放恢复任务，允许下次前台或网络变化再次检查。 */
    const clear = () => {
      if (this.resuming === attempt) {
        this.resuming = undefined
      }
    }

    void attempt.then(clear, clear)

    return attempt
  }

  /** 用只读请求检查后台连接，恢复后通知页面同步当前会话。 */
  private async recover() {
    const generation = this.generation
    const session = this.session

    recordConnectionDiagnostic('connection.resume', { generation })

    while (
      generation === this.generation &&
      this.status.value === 'connected' &&
      this.socket?.readyState === 1 &&
      !this.receivingContent()
    ) {
      const received = this.received
      const startedAt = Date.now()

      try {
        await this.probe(5000)

        break
      } catch {
        if (generation === this.generation && received === this.received) {
          if (this.probeExpiredWhileSuspended(startedAt, 5000)) {
            if (!applicationVisible.value) {
              return false
            }

            // 旧探测在后台过期不能证明在线，使用前台新探测再确认一次。
            continue
          }

          this.closeConnection?.(new Error('后台连接已失效，正在重新连接'))
        }

        break
      }
    }

    if (session !== this.session) {
      throw new Error('连接已更换，请重新发起操作')
    }

    await this.ensureConnected()

    if (session !== this.session) {
      throw new Error('连接已更换，请重新发起操作')
    }

    this.emit({
      version: 1,
      type: 'event',
      action: 'transport.resumed',
      payload: null,
    })

    return true
  }

  /**
   * 发送带唯一标识的业务请求，并匹配响应。
   * @param action 远程业务操作名称。
   * @param payload 操作对应的业务参数。
   */
  async request<T = unknown>(
    action: string,
    payload: unknown = {},
  ): Promise<T> {
    const session = this.session

    // 已认证在线时手动引导立即写入连接，不等待前台只读探测；断线和未认证仍走恢复流程。
    if (
      (action === 'turn.steer' || action === 'promptQueue.steer') &&
      this.status.value === 'connected' &&
      this.socket?.readyState === 1
    ) {
      return this.sendRequest<T>(action, payload)
    }

    const generation = this.generation

    try {
      return await this.requestConnected<T>(action, payload, session)
    } catch (cause) {
      if (
        !reconnectReadActions.has(action) ||
        cause instanceof RemoteRequestError ||
        this.manual ||
        session !== this.session ||
        (generation === this.generation &&
          this.status.value === 'connected' &&
          this.socket?.readyState === 1)
      ) {
        throw cause
      }

      recordConnectionDiagnostic('request.retry_after_reconnect', {
        action,
        generation: this.generation,
      })

      try {
        await this.resume()
      } catch (error) {
        if (session !== this.session) {
          throw new Error('连接已更换，请重新发起操作')
        }

        throw error
      }

      return this.requestConnected<T>(action, payload, session)
    }
  }

  /** 恢复连接后发送一次请求，调用方仅可对明确幂等的读取做一次重试。
   * @param action 业务操作名称。
   * @param payload 操作参数，不重放写操作。
   * @param session 原始电脑连接身份，切换电脑后拒绝发送。
   */
  private async requestConnected<T>(
    action: string,
    payload: unknown,
    session: number,
  ): Promise<T> {
    if (this.resuming) {
      const resumed = await this.resuming

      if (!resumed) {
        throw new Error('连接尚未恢复，请返回前台后重试')
      }
    }

    await this.ensureConnected()

    if (session !== this.session) {
      throw new Error('连接已更换，请重新发起操作')
    }

    return this.sendRequest<T>(
      action,
      payload,
      action === richTextFormatAction ||
        action === 'knowledge.formatNote' ||
        action === 'knowledge.segmentNote'
        ? 190000
        : action === 'knowledge.folderAdd' ||
            action === 'image.generate' ||
            action === richTextImageEditAction ||
            action === 'knowledge.export' ||
            action === 'knowledge.backupRestore' ||
            action === 'knowledge.storageDeleteBackup'
          ? 60 * 60_000
          : action === 'directory.select'
            ? 320000
            : [
                  'device.switchCli',
                  'thread.execution',
                  'device.setCliRunning',
                  'knowledge.storageTarget',
                  'knowledge.storageStartMigration',
                ].includes(action)
              ? 120000
              : [
                    'thread.read',
                    'thread.resume',
                    'thread.archiveRead',
                    'thread.export',
                  ].includes(action)
                ? 180000
                : undefined,
    )
  }

  /** 发送一次请求；认证和连接探测使用此方法，失败不重发。
   * @param action 请求操作名称。
   * @param payload 请求参数。
   * @param timeout 请求等待上限。
   */
  private sendRequest<T = unknown>(
    action: string,
    payload: unknown = {},
    timeout = 35000,
  ): Promise<T> {
    protectActivitySecrets(payload)

    const socket = this.socket

    if (!socket || socket.readyState !== 1) {
      return Promise.reject(new Error('尚未连接电脑'))
    }

    const requestId =
      (typeof crypto !== 'undefined' ? crypto.randomUUID?.() : undefined) ||
      Date.now() + '_' + Math.random().toString(36).slice(2)

    return new Promise<T>((resolve, reject) => {
      const startedAt = Date.now()

      recordConnectionDiagnostic('request.sent', {
        action,
        requestId,
        generation: this.generation,
      })

      const timer = setTimeout(() => {
        this.pending.delete(requestId)

        recordConnectionDiagnostic('request.timeout', {
          action,
          requestId,
          durationMs: Date.now() - startedAt,
        })

        reject(new Error('请求超时，请刷新会话确认执行状态'))
      }, timeout)

      this.pending.set(requestId, {
        action,
        startedAt,
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      })

      try {
        socket.send(
          JSON.stringify({
            version: 1,
            type: 'request',
            requestId,
            action,
            payload,
          }),
        )
      } catch (error) {
        recordConnectionDiagnostic('request.send_fail', { action, requestId })

        clearTimeout(timer)

        this.pending.delete(requestId)

        reject(error)
      }
    })
  }

  /**
   * 解析响应，独立派发事件。
   * @param data WebSocket 收到的 JSON 字符串。
   */
  private handleMessage(data: string) {
    let message: RemoteMessage

    recordConnectionReceive(data.length)

    try {
      const frame = JSON.parse(data)

      this.received++

      if (frame.type === 'transport.chunk') {
        const assembled = this.chunks.accept(frame as MessageChunk)

        this.lastStreamAt = Date.now()

        if (assembled === undefined) {
          return
        }

        message = JSON.parse(assembled)
      } else {
        message = frame
      }

      if (message.type === 'event' && message.action?.startsWith('turn.')) {
        this.lastStreamAt = Date.now()
      }
    } catch {
      recordConnectionDiagnostic('message.invalid')

      this.chunks.clear()

      return
    }

    if (message.type === 'response' && message.requestId) {
      const pending = this.pending.get(message.requestId)

      if (!pending) {
        return
      }

      clearTimeout(pending.timer)

      this.pending.delete(message.requestId)

      recordConnectionDiagnostic(
        message.error ? 'request.remote_error' : 'request.completed',
        {
          action: pending.action,
          requestId: message.requestId,
          durationMs: Date.now() - pending.startedAt,
        },
      )

      if (message.error) {
        pending.reject(new RemoteRequestError(message.error.message))
      } else {
        pending.resolve(message.payload)
      }
    } else if (message.type === 'event') {
      this.emit(message)
    }
  }

  /**
   * 订阅业务事件，并返回解除订阅函数。
   * @param listener 接收规范化事件的回调。
   */
  subscribe(listener: (message: RemoteMessage) => void) {
    this.listeners.add(listener)

    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * 向所有订阅者派发事件。
   * @param message 业务事件。
   */
  private emit(message: RemoteMessage) {
    for (const listener of this.listeners) {
      try {
        listener(message)
      } catch (error) {
        recordActivity(
          'client.event_handler_error',
          { action: message.action, error },
          'error',
        )

        console.error('连接事件处理失败：', error)
      }
    }
  }

  /**
   * 断线时结束等待中的请求。
   * @param reason 向调用方展示的失败原因。
   */
  private rejectPending(reason: string) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)

      pending.reject(new Error(reason))
    }

    this.pending.clear()
  }

  /** 主动断开连接并取消自动重连。 */
  disconnect() {
    recordConnectionDiagnostic('connection.manual_disconnect', {
      generation: this.generation,
      pending: this.pending.size,
    })

    this.manual = true

    this.activityLogsSupported.value = false

    this.session++

    this.closeConnection?.(new Error('已断开连接'))

    this.generation++

    clearInterval(this.healthTimer)

    clearTimeout(this.stabilityTimer)

    clearTimeout(this.retryTimer)

    this.retryTimer = undefined

    this.opening = undefined

    this.resuming = undefined

    this.closeConnection = undefined

    try {
      this.socket?.close()
    } catch {
      // 原生层已释放连接时仍需完成本地清理。
    }

    this.socket = null

    this.status.value = 'disconnected'

    this.rejectPending('已断开连接')
  }
}

export const transport = new WebSocketTransport()

installActivitySink({
  ready: () =>
    transport.status.value === 'connected' &&
    transport.activityLogsSupported.value,
  send: (entries) => transport.request('logs.record', { entries }),
})
