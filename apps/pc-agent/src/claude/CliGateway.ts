import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import type { RemoteMessage } from '@coder/protocol/remote'
import { AgentGateway, type AgentClient } from '../websocket/AgentGateway'
import { MailConfiguration } from '../services/MailConfiguration'
import { Uninstaller } from '../services/Uninstaller'

type CliProvider = 'codex' | 'claude'
type Handler = (message: RemoteMessage, client: AgentClient) => Promise<unknown>
interface CliStatus {
  online?: boolean
  capabilities?: string[]
  cliProvider?: CliProvider
  [key: string]: unknown
}
interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
interface ClientState {
  provider: CliProvider
  revision: number
  switching: boolean
  closed: boolean
  upstream?: WebSocket
  opening?: Promise<void>
  pending: Map<string, PendingRequest>
}

/** 在原有 WebSocket 网关内分流两套 CLI，手机只认证一次。 */
export class CliGateway extends AgentGateway {
  private sessions = new Map<AgentClient, ClientState>()
  private stopped = false
  private mail = new MailConfiguration()
  private uninstaller = new Uninstaller()

  /** 创建统一入口，Claude 在本进程运行，Codex 使用原代理入口。
   * @param port 统一入口的监听端口。
   * @param sharedToken 两套代理共用的电脑连接口令。
   * @param codexUrl 原 Codex 代理的本机 WebSocket 地址。
   */
  constructor(
    port: number,
    private sharedToken: string,
    private codexUrl: string,
  ) {
    super(port, sharedToken)
  }

  /** 为每部手机记录独立的 CLI 选择，断开只释放转发连接，不中止任务。
   * @param client 已认证的手机连接。
   */
  private state(client: AgentClient) {
    let state = this.sessions.get(client)

    if (!state) {
      state = {
        provider: 'codex',
        revision: 0,
        switching: false,
        closed: false,
        pending: new Map(),
      }

      this.sessions.set(client, state)

      client.socket.once('close', () => {
        state!.closed = true

        this.rejectPending(state!, '手机连接已断开')

        state!.upstream?.terminate()

        this.sessions.delete(client)
      })
    }

    return state
  }

  /** 拒绝失去连接的请求，不自动重发可能已执行的操作。
   * @param state 当前手机的转发状态。
   * @param reason 可以向用户展示的断线原因。
   */
  private rejectPending(state: ClientState, reason: string) {
    for (const pending of state.pending.values()) {
      clearTimeout(pending.timer)

      pending.reject(new Error(reason))
    }

    state.pending.clear()
  }

  /** 发送带独立标识的上游请求，保持手机端原协议与请求标识。
   * @param state 当前手机的转发状态。
   * @param action 原代理支持的动作。
   * @param payload 原代理支持的业务参数。
   */
  private upstreamRequest(
    state: ClientState,
    action: string,
    payload: unknown,
  ) {
    if (
      state.upstream?.readyState !== WebSocket.OPEN ||
      state.pending.size >= 128
    ) {
      return Promise.reject(new Error('Codex 代理连接不可用或请求过多'))
    }

    const requestId = randomUUID()

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pending.delete(requestId)

        reject(new Error('Codex 请求超时，请刷新会话确认执行状态'))
      }, 35000)

      state.pending.set(requestId, { resolve, reject, timer })

      try {
        state.upstream!.send(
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

        state.pending.delete(requestId)

        reject(cause)
      }
    })
  }

  /** 建立每部手机独立的 Codex 转发连接，并使用共用口令自动认证。
   * @param client 手机连接，转发事件只回到这一连接。
   * @param state 当前手机的转发状态。
   */
  private async openCodex(client: AgentClient, state: ClientState) {
    if (state.opening) {
      await state.opening

      return
    }

    if (state.upstream?.readyState === WebSocket.OPEN) {
      return
    }

    const opening = new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(this.codexUrl, {
        handshakeTimeout: 10000,
        maxPayload: 64 * 1024 * 1024,
        perMessageDeflate: false,
      })

      state.upstream = socket
      let ready = false
      const timeout = setTimeout(() => socket.terminate(), 10000)

      socket.on('message', (raw) => {
        try {
          const message = JSON.parse(raw.toString()) as RemoteMessage

          if (message.version !== 1) {
            throw new Error('Codex 代理响应格式无效')
          }

          if (message.type === 'response') {
            const pending =
              message.requestId && state.pending.get(message.requestId)

            if (pending) {
              clearTimeout(pending.timer)

              state.pending.delete(message.requestId!)

              if (message.error) {
                pending.reject(new Error(message.error.message))
              } else {
                pending.resolve(message.payload)
              }
            }
          } else if (
            message.type === 'event' &&
            ready &&
            state.provider === 'codex' &&
            !state.switching &&
            !state.closed
          ) {
            this.send(client, message)
          }
        } catch {
          socket.terminate()
        }
      })

      socket.once('open', () => {
        void this.upstreamRequest(state, 'device.auth', {
          token: this.sharedToken,
        }).then(
          () => {
            if (state.closed || this.stopped || state.upstream !== socket) {
              socket.terminate()

              reject(new Error('转发连接已关闭'))

              return
            }

            ready = true

            clearTimeout(timeout)

            resolve()
          },
          (cause) => {
            socket.terminate()

            reject(cause)
          },
        )
      })

      socket.on('error', () => {
        /* close 统一报告连接失败，不记录业务内容或口令。 */
      })

      socket.once('close', () => {
        clearTimeout(timeout)

        if (state.upstream === socket) {
          state.upstream = undefined

          this.rejectPending(
            state,
            'Codex 代理连接已断开，未确认的操作不会自动重发',
          )
        }

        reject(new Error('无法连接 Codex 代理，请确认电脑代理已启动'))

        if (
          ready &&
          !state.closed &&
          !this.stopped &&
          state.provider === 'codex'
        ) {
          this.send(client, {
            version: 1,
            type: 'event',
            action: 'device.offline',
            payload: { message: 'Codex 代理连接已断开，请重启电脑代理' },
          })
        }
      })
    })

    state.opening = opening

    try {
      await opening
    } finally {
      if (state.opening === opening) {
        state.opening = undefined
      }
    }
  }

  /** 执行指定 CLI 的原有动作，Claude 与 Codex 的运行代码互不调用。
   * @param provider 请求目标 CLI。
   * @param message 原始业务请求。
   * @param client 当前手机连接。
   * @param state 当前手机的转发状态。
   * @param claude 独立 Claude 运行时的请求处理函数。
   */
  private async dispatch(
    provider: CliProvider,
    message: RemoteMessage,
    client: AgentClient,
    state: ClientState,
    claude: Handler,
  ) {
    if (provider === 'claude') {
      return claude(message, client)
    }

    await this.openCodex(client, state)

    return this.upstreamRequest(state, message.action, message.payload)
  }

  /** 在现有能力列表中增加切换能力，不改变任何原有消息字段的含义。
   * @param value 当前 CLI 的设备状态。
   * @param provider 当前手机选中的 CLI。
   */
  private status(value: unknown, provider: CliProvider): CliStatus {
    const status =
      value && typeof value === 'object' ? (value as CliStatus) : {}

    return {
      ...status,
      cliProvider: provider,
      cliProviders: ['codex', 'claude'],
      capabilities: [
        ...new Set([
          ...(Array.isArray(status.capabilities) ? status.capabilities : []),
          'device.switchCli',
          'mail.configuration',
          'device.openUninstaller',
        ]),
      ],
    }
  }

  /** 分流已认证的请求，同一条手机连接内原子切换 CLI。
   * @param message 原有 WebSocket 请求或新增切换动作。
   * @param client 已认证的手机连接。
   * @param claude 独立 Claude 运行时的请求处理函数。
   */
  async handle(
    message: RemoteMessage,
    client: AgentClient,
    claude: Handler,
  ): Promise<unknown> {
    const state = this.state(client)

    if (state.closed || this.stopped) {
      throw new Error('电脑代理连接已关闭')
    }

    if (state.switching) {
      throw new Error('正在切换 CLI，请稍后重试')
    }

    if (message.action === 'device.openUninstaller') {
      return this.uninstaller.open()
    }

    if (message.action === 'mail.configuration') {
      return this.mail.status()
    }

    if (message.action === 'mail.configure') {
      return this.mail.save(message.payload)
    }

    if (message.action === 'device.switchCli') {
      const provider = (message.payload as { cliProvider?: unknown } | null)
        ?.cliProvider

      if (provider !== 'codex' && provider !== 'claude') {
        throw new Error('请选择 Codex 或 Claude')
      }

      state.switching = true

      try {
        const status = await this.dispatch(
          provider,
          { ...message, action: 'device.status', payload: {} },
          client,
          state,
          claude,
        )

        if (state.closed) {
          throw new Error('手机连接已断开')
        }

        if (provider !== state.provider) {
          state.revision++

          client.threads.clear()

          state.provider = provider
        }

        return this.status(status, provider)
      } finally {
        state.switching = false
      }
    }

    const revision = state.revision
    let result: unknown

    try {
      result = await this.dispatch(
        state.provider,
        message,
        client,
        state,
        claude,
      )
    } catch (cause) {
      if (message.action === 'device.status') {
        if (revision !== state.revision || state.closed) {
          throw new Error('CLI 已切换，请切回原 CLI 确认操作结果')
        }

        return this.status(
          {
            online: false,
            message:
              cause instanceof Error ? cause.message : 'CLI 代理暂不可用',
          },
          state.provider,
        )
      }

      throw cause
    }

    if (revision !== state.revision || state.closed) {
      throw new Error('CLI 已切换，请切回原 CLI 确认操作结果')
    }

    return message.action === 'device.status'
      ? this.status(result, state.provider)
      : result
  }

  /** Claude 事件只发送给选择 Claude 的手机，Codex 事件由独立连接转发。
   * @param action Claude 运行时事件。
   * @param payload 原协议业务数据。
   * @param threadId 可选的订阅会话标识。
   */
  override broadcast(action: string, payload: unknown, threadId?: string) {
    for (const [client, state] of this.sessions) {
      if (
        client.authenticated &&
        state.provider === 'claude' &&
        !state.switching &&
        (!threadId || client.threads.has(threadId))
      ) {
        this.send(client, { version: 1, type: 'event', action, payload })
      }
    }
  }

  /** 清理当前入口拥有的转发连接，不向原代理发送任务中断。 */
  override close() {
    this.stopped = true

    for (const state of this.sessions.values()) {
      state.closed = true

      this.rejectPending(state, '电脑代理已关闭')

      state.upstream?.terminate()
    }

    this.sessions.clear()

    super.close()
  }
}
