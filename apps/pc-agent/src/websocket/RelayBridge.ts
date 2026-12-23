import { EventEmitter } from 'node:events'
import { WebSocket } from 'ws'

export interface RelayOptions {
  url: string
  secret: string
  deviceId: string
  localUrl: string
  retryMs?: number
}
interface Channel {
  socket: WebSocket
  queue: string[]
  bytes: number
}
export interface RelayConfiguration {
  relayEnabled: boolean
  relayUrl: string
  deviceId: string
}

/** 读取电脑中转配置，在启动 Codex 前校验必填字段。
 * @param environment 电脑进程的环境变量。
 * @param port 现有本地代理监听端口。
 * @param configuration 仓库内不包含密钥的公网地址配置。
 */
export function relayOptions(
  environment: NodeJS.ProcessEnv,
  port: number,
  configuration?: RelayConfiguration,
): RelayOptions | undefined {
  const address =
    environment.RELAY_URL ||
    (configuration?.relayEnabled ? configuration.relayUrl : '')

  if (!address) {
    return undefined
  }
  const url = new URL(address)
  const deviceId =
    environment.RELAY_DEVICE_ID || configuration?.deviceId || 'my-pc'
  const secret = environment.RELAY_SECRET || ''

  if (
    !['ws:', 'wss:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error(
      'RELAY_URL 请填写 ws://服务器IP 或 wss://中转域名，不带路径和口令',
    )
  }

  if (!new RegExp('^[a-zA-Z0-9_-]{1,64}$').test(deviceId)) {
    throw new Error('RELAY_DEVICE_ID 只能包含 1–64 位字母、数字、横线和下划线')
  }

  if (secret.length < 32) {
    throw new Error(
      '请在设置 → 电脑配置的 agent.env 或环境变量配置 RELAY_SECRET，至少 32 个字符，且与中转服务器一致',
    )
  }

  return {
    url: url.origin,
    secret,
    deviceId,
    localUrl: 'ws://127.0.0.1:' + port,
  }
}

/** 将每个远程手机映射为独立本地连接，复用原有认证与会话订阅隔离。 */
export class RelayBridge extends EventEmitter {
  private remote?: WebSocket
  private channels = new Map<string, Channel>()
  private retryTimer?: ReturnType<typeof setTimeout>
  private heartbeat?: ReturnType<typeof setInterval>
  private registrationTimer?: ReturnType<typeof setTimeout>
  private stopped = true
  private attempts = 0
  private registered = false

  /** 配置电脑主动连接的中转地址。
   * @param options 中转注册凭据、电脑标识和本地代理地址。
   */
  constructor(private options: RelayOptions) {
    super()
  }

  /** 生成手机可填写的地址，不包含注册密钥或连接口令。 */
  get phoneUrl() {
    return this.options.url + '/ws/' + this.options.deviceId
  }

  /** 启动或重新启动中转桥接。 */
  start() {
    if (!this.stopped) {
      return
    }

    this.stopped = false

    this.connect()
  }

  /** 写入有背压上限的中转帧。
   * @param frame 要发送的控制或业务消息。
   */
  private send(frame: Record<string, unknown>) {
    if (!this.remote || this.remote.readyState !== WebSocket.OPEN) {
      return
    }

    if (this.remote.bufferedAmount > 64 * 1024 * 1024) {
      this.remote.close(1013, 'Slow relay connection')

      return
    }

    this.remote.send(JSON.stringify(frame))
  }

  /** 建立电脑到公网的连接，注册成功后才接受手机通道。 */
  private connect() {
    if (this.stopped) {
      return
    }
    const remote = new WebSocket(
      this.options.url + '/agent/' + this.options.deviceId,
      {
        handshakeTimeout: 10000,
        maxPayload: 64 * 1024 * 1024,
        perMessageDeflate: false,
        headers: { Authorization: 'Bearer ' + this.options.secret },
      },
    )

    this.remote = remote
    let rejectedSecret = false

    remote.on('unexpected-response', (_request, response) => {
      rejectedSecret = response.statusCode === 401

      response.resume()

      remote.terminate()
    })

    remote.on('error', () => {
      /* close 统一负责重连，不记录凭据或业务数据。 */
    })

    remote.on('open', () => {
      if (this.remote !== remote || this.stopped) {
        remote.terminate()

        return
      }

      this.send({ type: 'register', secret: this.options.secret })

      this.registrationTimer = setTimeout(() => remote.terminate(), 10000)
    })

    remote.on('message', (raw, binary) => {
      if (this.remote !== remote || this.stopped) {
        return
      }

      try {
        if (binary) {
          throw new Error('Invalid relay frame')
        }
        const frame = JSON.parse(raw.toString()) as {
          type: string
          clientId?: string
          data?: string
        }

        if (frame.type === 'ready' && !this.registered) {
          clearTimeout(this.registrationTimer)

          this.registered = true

          this.attempts = 0

          this.startHeartbeat(remote)

          this.emit('status', {
            online: true,
            message: '公网中转已连接：' + this.phoneUrl,
          })
        } else if (this.registered && typeof frame.clientId === 'string') {
          this.route(frame.type, frame.clientId, frame.data)
        } else {
          remote.close(1008, 'Invalid relay frame')
        }
      } catch {
        remote.close(1008, 'Invalid relay frame')
      }
    })

    remote.on('close', (code) => {
      if (this.remote !== remote) {
        return
      }

      clearTimeout(this.registrationTimer)

      clearInterval(this.heartbeat)

      this.registered = false

      this.clearChannels()

      if (this.stopped) {
        return
      }

      if (rejectedSecret || code === 4001 || code === 4009) {
        this.stopped = true

        this.emit('status', {
          online: false,
          message:
            rejectedSecret || code === 4001
              ? '中转注册密钥错误，请核对 RELAY_SECRET 后重启代理'
              : '中转电脑标识已占用，请修改 RELAY_DEVICE_ID 或关闭旧代理',
        })

        return
      }

      this.emit('status', {
        online: false,
        message: '公网中转断开，正在重连；本地连接仍可使用',
      })

      const delay =
        this.options.retryMs ??
        Math.min(1000 * 2 ** Math.min(this.attempts++, 4), 15000)

      this.retryTimer = setTimeout(() => this.connect(), delay)
    })
  }

  /** 心跳检查半开连接，避免网络切换后保持失效连接。
   * @param remote 本次建立的中转连接。
   */
  private startHeartbeat(remote: WebSocket) {
    let alive = true

    remote.on('pong', () => {
      alive = true
    })

    this.heartbeat = setInterval(() => {
      if (!alive) {
        remote.terminate()

        return
      }

      alive = false

      remote.ping()
    }, 30000)
  }

  /** 处理手机通道，不跨通道共享认证和订阅状态。
   * @param type 控制帧类型。
   * @param clientId 中转为手机生成的唯一通道标识。
   * @param data 手机发来的原始业务 JSON。
   */
  private route(type: string, clientId: string, data?: string) {
    if (!new RegExp('^[a-f0-9-]{36}$').test(clientId)) {
      return
    }

    if (type === 'open') {
      if (this.channels.has(clientId) || this.channels.size >= 32) {
        this.send({ type: 'close', clientId })

        return
      }
      const socket = new WebSocket(this.options.localUrl, {
        maxPayload: 32 * 1024 * 1024,
        handshakeTimeout: 10000,
      })
      const channel: Channel = { socket, queue: [], bytes: 0 }

      this.channels.set(clientId, channel)

      socket.on('error', () => {
        /* close 统一清理单个通道。 */
      })

      socket.on('open', () => {
        for (const message of channel.queue) {
          socket.send(message)
        }

        channel.queue = []

        channel.bytes = 0
      })

      socket.on('message', (raw) =>
        this.send({ type: 'data', clientId, data: raw.toString() }),
      )

      socket.on('close', (code) => {
        if (this.channels.get(clientId) === channel) {
          this.channels.delete(clientId)

          this.send({ type: 'close', clientId, code })
        }
      })

      return
    }
    const channel = this.channels.get(clientId)

    if (!channel) {
      return
    }

    if (type === 'close') {
      this.channels.delete(clientId)

      channel.socket.terminate()
    } else if (type === 'data' && typeof data === 'string') {
      const bytes = Buffer.byteLength(data)

      if (
        bytes > 256 * 1024 ||
        channel.bytes + bytes > 256 * 1024 ||
        channel.socket.bufferedAmount > 1024 * 1024
      ) {
        this.channels.delete(clientId)

        channel.socket.terminate()

        this.send({ type: 'close', clientId })

        return
      }

      if (channel.socket.readyState === WebSocket.OPEN) {
        channel.socket.send(data)
      } else if (channel.socket.readyState === WebSocket.CONNECTING) {
        channel.bytes += bytes

        channel.queue.push(data)
      }
    }
  }

  /** 清理旧手机连接，不保留或重放断网期间的业务请求。 */
  private clearChannels() {
    for (const channel of this.channels.values()) {
      channel.socket.terminate()
    }

    this.channels.clear()
  }

  /** 主动关闭时停止重连与所有本地手机通道。 */
  stop() {
    this.stopped = true

    clearTimeout(this.retryTimer)

    clearTimeout(this.registrationTimer)

    clearInterval(this.heartbeat)

    this.clearChannels()

    const remote = this.remote

    this.remote = undefined

    this.registered = false

    remote?.terminate()
  }
}
