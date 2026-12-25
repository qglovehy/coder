import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import type { RemoteMessage } from '@coder/protocol/remote'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import {
  richTextFormatAction,
  richTextImageEditAction,
} from '@coder/protocol/richText'
import { selectNativeDirectory } from '../project/NativeDirectoryPicker'
import { MessageSender } from './MessageSender'
import {
  activityLogs,
  ActivityLogs,
  type ActivityLogSession,
} from '../services/ActivityLogs'
import {
  configureSoulMemory,
  soulAgentSettings,
  soulMemoryStatus,
} from '../services/SoulMemory'

export interface AgentClient {
  socket: WebSocket
  authenticated: boolean
  threads: Set<string>
  alive: boolean
}

export class AgentGateway {
  private server: WebSocketServer
  private clients = new Set<AgentClient>()
  private senders = new WeakMap<AgentClient, MessageSender>()
  private access = new WeakMap<AgentClient, ActivityLogSession>()
  private heartbeat: ReturnType<typeof setInterval>

  /** 读取当前监听端口，供随机端口集成测试使用。 */
  get port() {
    const address = this.server.address()

    return typeof address === 'object' && address ? address.port : 0
  }

  /** Wait for the actual listening socket before announcing readiness or launching clients. */
  async ready() {
    if (!this.server.address()) {
      await once(this.server, 'listening')
    }
  }

  /**
   * 创建带口令认证、心跳和消息大小限制的局域网网关。
   * @param port WebSocket 监听端口，测试时可传 0 自动分配。
   * @param token 连接口令，用于验证手机是否具有访问权限。
   * @param directoryPicker 系统目录选择入口，测试时可替换原生窗口。
   * @param logs 独立日志存储，测试可注入隔离目录。
   */
  constructor(
    port: number,
    private token: string,
    private directoryPicker = () => selectNativeDirectory(),
    private logs: ActivityLogs = activityLogs(),
  ) {
    this.logs.protect({ token })

    this.server = new WebSocketServer({
      port,
      host:
        process.platform === 'linux' &&
        (process.env.CODER_LINUX_PUBLIC !== '1' ||
          process.env.AGENT_MANAGED_CHILD === '1')
          ? '127.0.0.1'
          : '0.0.0.0',
      maxPayload: 256 * 1024,
    })

    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        if (!client.alive) {
          client.socket.terminate()

          continue
        }

        client.alive = false

        client.socket.ping()
      }
    }, 30000)
  }

  /**
   * 校验口令，避免直接比较敏感字符串。
   * @param token 连接口令，用于验证手机是否具有访问权限。
   */
  private matches(token: unknown) {
    if (typeof token !== 'string') {
      return false
    }

    const expected = Buffer.from(this.token)
    const actual = Buffer.from(token)

    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    )
  }

  /**
   * 接收请求并统一返回带请求标识的结果或错误。
   * @param handler 接收请求并返回业务处理结果的异步函数。
   */
  listen(
    handler: (message: RemoteMessage, client: AgentClient) => Promise<unknown>,
  ) {
    this.server.on('connection', (socket, request) => {
      const client: AgentClient = {
        socket,
        authenticated: false,
        threads: new Set(),
        alive: true,
      }
      const access = this.logs.start({
        address: request.socket.remoteAddress,
        userAgent: request.headers['user-agent'],
        port: this.port,
        pid: process.pid,
      })

      this.access.set(client, access)
      const authTimer = setTimeout(() => {
        if (!client.authenticated) {
          access.record('connection.authentication_timeout', {}, 'warn')

          socket.close(4001, 'Authentication required')
        }
      }, 10000)

      this.clients.add(client)

      socket.on('pong', () => {
        client.alive = true
      })

      socket.on('close', (code, reason) => {
        clearTimeout(authTimer)

        access.end({
          code,
          reason: reason.toString(),
          authenticated: client.authenticated,
        })

        this.clients.delete(client)
      })

      socket.on('error', (error) => {
        access.record('connection.error', { error }, 'error')

        socket.terminate()
      })

      socket.on('message', async (raw) => {
        let message: RemoteMessage | undefined
        let privateAttachment = false

        try {
          message = JSON.parse(raw.toString())

          if (
            !message ||
            message.version !== 1 ||
            message.type !== 'request' ||
            typeof message.requestId !== 'string' ||
            typeof message.action !== 'string'
          ) {
            throw new Error('请求格式无效')
          }

          if (message.action === 'device.auth') {
            if (
              !this.matches((message.payload as { token?: unknown })?.token)
            ) {
              throw new Error('连接口令不正确')
            }

            client.authenticated = true

            access.record('connection.authenticated', {
              runtime: (message.payload as { runtime?: unknown })?.runtime,
            })

            if (
              (message.payload as { chunkedMessages?: boolean })
                .chunkedMessages === true &&
              !this.senders.has(client)
            ) {
              this.senders.set(client, new MessageSender(socket))
            }

            clearTimeout(authTimer)

            this.send(client, {
              version: 1,
              type: 'response',
              requestId: message.requestId,
              action: message.action,
              payload: {
                connected: true,
                transportPing: true,
                activityLogs: true,
                logSessionId: access.id,
              },
            })

            return
          }

          if (!client.authenticated) {
            throw new Error('请先输入连接口令')
          }

          if (message.action === 'transport.ping') {
            this.send(client, {
              version: 1,
              type: 'response',
              requestId: message.requestId,
              action: message.action,
              payload: { connected: true },
            })

            return
          }

          privateAttachment =
            message.action.startsWith('attachment.') &&
            (message.payload as { projectId?: unknown } | undefined)
              ?.projectId === knowledgeNoteAttachmentScope
          const privateContent =
            privateAttachment ||
            message.action.startsWith('assistant.') ||
            message.action.startsWith('knowledge.') ||
            message.action === richTextFormatAction ||
            message.action === richTextImageEditAction

          access.request(
            message.requestId,
            message.action,
            privateContent ? undefined : message.payload,
          )

          let payload: unknown

          if (message.action === 'soul.status') {
            payload = soulMemoryStatus()
          } else if (message.action === 'soul.configure') {
            payload = configureSoulMemory(
              (message.payload as { enabled?: unknown } | null)?.enabled,
            )

            this.broadcastClients('soul.statusChanged', payload)
          } else if (message.action === 'soul.agentSettings') {
            const input = message.payload as {
              agentId?: unknown
              settings?: unknown
            } | null

            const settings = soulAgentSettings(input?.agentId, input?.settings)

            payload = settings

            if (input?.settings !== undefined) {
              const patch = input.settings as object

              this.broadcastClients('soul.agentSettingsChanged', {
                agentId: input.agentId,
                settings,
                refresh:
                  'enabled' in patch ||
                  'level' in patch ||
                  'retentionDays' in patch,
              })
            }
          } else {
            payload =
              message.action === 'logs.list'
                ? await this.logs.list(message.payload)
                : message.action === 'logs.read'
                  ? await this.logs.read(message.payload)
                  : message.action === 'logs.record'
                    ? await this.recordClientActivity(access, message.payload)
                    : message.action === 'directory.select'
                      ? await this.directoryPicker()
                      : await handler(message, client)
          }

          access.response(
            message.requestId,
            message.action,
            privateContent ? undefined : payload,
          )

          this.send(client, {
            version: 1,
            type: 'response',
            requestId: message.requestId,
            action: message.action,
            payload,
          })
        } catch (error) {
          access.response(
            message?.requestId || '',
            message?.action || 'invalid',
            undefined,
            privateAttachment || message?.action.startsWith('knowledge.')
              ? new Error('个人知识库请求失败')
              : message?.action === richTextFormatAction ||
                  message?.action === richTextImageEditAction
                ? new Error('富文本格式化请求失败')
                : error,
          )

          this.send(client, {
            version: 1,
            type: 'response',
            requestId: message?.requestId,
            action: message?.action || 'error',
            payload: null,
            error: {
              message: error instanceof Error ? error.message : '请求失败',
            },
          })

          if (!client.authenticated) {
            socket.close(4001, 'Authentication failed')
          }
        }
      })
    })

    this.server.on('error', (error) => {
      this.logs.critical(
        { error, port: this.port },
        'agent.websocket_server_error',
      )

      console.error('WebSocket 服务启动失败：', error.message)

      process.exit(1)
    })
  }

  /** 客户端日志成功响应前等待落盘，失败保留队列可重试。
   * @param access 当前认证连接的日志上下文。
   * @param payload 客户端事件批次。
   */
  private async recordClientActivity(
    access: ActivityLogSession,
    payload: unknown,
  ) {
    const failures = this.logs.failures
    const result = access.client(payload)

    await this.logs.flush()

    if (this.logs.failures !== failures || this.logs.error) {
      access.retryClient(payload)

      throw new Error(this.logs.error || '日志写入失败，请检查电脑存储后重试')
    }

    return result
  }

  /**
   * 向单个在线客户端发送数据。
   * @param client 当前已建立连接的手机客户端及会话订阅状态。
   * @param message 业务消息或向调用方展示的错误文案。
   */
  send(client: AgentClient, message: RemoteMessage) {
    if (
      message.type === 'event' &&
      !new RegExp(
        '(?:delta|battery|temperature|device\\.(?:memory|processMemory)|thread\\.resourceProcess|browser\\.(?:frame|state|updated)|usage\\.)',
        'i',
      ).test(message.action)
    ) {
      const payload = message.payload as {
        error?: unknown
        turn?: { error?: unknown; status?: string }
      }
      const failed =
        new RegExp('(?:error|failed|offline)', 'i').test(message.action) ||
        Boolean(payload?.error || payload?.turn?.error) ||
        payload?.turn?.status === 'failed'

      this.access
        .get(client)
        ?.record(
          'event.' + message.action,
          message.payload,
          failed ? 'error' : 'info',
        )
    }

    if (client.socket.readyState === WebSocket.OPEN) {
      if (
        message.type === 'response' &&
        ['transport.ping', 'device.auth'].includes(message.action)
      ) {
        client.socket.send(JSON.stringify(message))

        return
      }

      const sender = this.senders.get(client)

      if (sender) {
        const data = JSON.stringify(message)

        if (
          message.type === 'response' &&
          data.length <= 8192 &&
          [
            'device.status',
            'project.list',
            'thread.list',
            'model.list',
            'usage.read',
          ].includes(message.action)
        ) {
          client.socket.send(data)
        } else {
          sender.send(data)
        }

        return
      }

      if (client.socket.bufferedAmount > 4 * 1024 * 1024) {
        client.socket.close(1013, 'Slow connection; reconnect to synchronize')

        return
      }

      client.socket.send(JSON.stringify(message))
    }
  }

  /**
   * 仅向已认证且订阅当前会话的客户端广播事件。
   * @param action 当前操作所需的action参数。
   * @param payload 当前操作对应的业务参数或通知内容。
   * @param threadId 目标会话标识，用于限制事件订阅和操作范围。
   */
  broadcast(action: string, payload: unknown, threadId?: string) {
    this.broadcastClients(action, payload, threadId)
  }

  /** 直接向已认证客户端广播设备或会话事件。
   * @param action 事件名。
   * @param payload 事件正文。
   * @param threadId 可选会话订阅范围。
   */
  private broadcastClients(
    action: string,
    payload: unknown,
    threadId?: string,
  ) {
    for (const client of this.clients) {
      if (client.authenticated && (!threadId || client.threads.has(threadId))) {
        this.send(client, { version: 1, type: 'event', action, payload })
      }
    }
  }

  /** 清理心跳、连接和监听端口。 */
  close() {
    clearInterval(this.heartbeat)

    for (const client of this.clients) {
      this.access
        .get(client)
        ?.end({ reason: 'agent.shutdown', authenticated: client.authenticated })

      client.socket.close()
    }

    this.server.close()

    void this.logs.flush()
  }
}
