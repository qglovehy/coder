import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'

const requestLimit = 256 * 1024
const responseLimit = 32 * 1024 * 1024

/** 比较电脑注册密钥，避免将密钥放进 URL 和访问日志。
 * @param actual 客户端提交的注册密钥。
 * @param expected 服务器配置的注册密钥。
 */
function matches(actual, expected) {
  if (typeof actual !== 'string') {
    return false
  }
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)

  return left.length === right.length && timingSafeEqual(left, right)
}

/** 创建只转发业务消息的中转，不在服务器执行 Codex 或保存会话。
 * @param options 监听地址、密钥及可选连接上限。
 */
export function createRelay(options) {
  if (typeof options.secret !== 'string' || options.secret.length < 32) {
    throw new Error('RELAY_SECRET 至少需要 32 个字符')
  }
  const devices = new Map()
  const sockets = new Set()
  const maximum = options.maxClients || 32
  let closing = false

  /** 记录固定事件，不把客户端 JSON、口令或请求头传给日志器。
   * @param level 日志等级。
   * @param event 服务事件名。
   * @param details 电脑标识、关闭码等服务生成的信息。
   */
  function log(level, event, details) {
    if (closing) {
      return
    }

    try {
      options.logger?.(level, event, details)
    } catch {
      // 日志观察器失败不能中断消息转发。
    }
  }

  const server = createServer((request, response) => {
    const healthy = request.method === 'GET' && request.url === '/healthz'

    response.writeHead(healthy ? 200 : 404, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    })

    response.end(
      JSON.stringify(healthy ? { ok: true } : { error: 'Not found' }),
    )
  })
  const websocket = new WebSocketServer({
    noServer: true,
    maxPayload: responseLimit * 2,
    perMessageDeflate: false,
  })
  const phoneWebsocket = new WebSocketServer({
    noServer: true,
    maxPayload: requestLimit,
    perMessageDeflate: false,
  })

  /** 向电脑连接发送有上限的中转帧。
   * @param socket 目标 WebSocket。
   * @param frame 中转控制或数据帧。
   */
  function send(socket, frame) {
    if (socket.readyState !== WebSocket.OPEN) {
      return false
    }

    if (socket.bufferedAmount > responseLimit * 2) {
      socket.close(1013, 'Slow connection')

      return false
    }

    socket.send(JSON.stringify(frame))

    return true
  }

  /** 删除断开的电脑及其手机通道，不把旧请求交给重连电脑。
   * @param device 断开的电脑注册记录。
   */
  function removeDevice(device) {
    if (devices.get(device.id) !== device) {
      return
    }

    devices.delete(device.id)

    for (const phone of device.clients.values()) {
      phone.close(4004, 'Computer offline')
    }

    device.clients.clear()
  }

  /** 注册一台电脑并转发它的独立手机通道。
   * @param socket 电脑主动建立的连接。
   * @param id URL 中不含敏感信息的电脑标识。
   */
  function acceptAgent(socket, id) {
    let device
    const timer = setTimeout(() => {
      log('warn', 'registration_timeout', { deviceId: id })

      socket.close(4001, 'Registration required')
    }, 10000)

    socket.on('close', () => {
      clearTimeout(timer)

      if (device) {
        removeDevice(device)
      }
    })

    socket.on('message', (raw, binary) => {
      try {
        if (binary || (!device && raw.length > 4096)) {
          throw new Error('Invalid registration')
        }
        const frame = JSON.parse(raw.toString())

        if (!device) {
          if (
            frame.type !== 'register' ||
            !matches(frame.secret, options.secret)
          ) {
            log('warn', 'registration_rejected', { deviceId: id })

            socket.close(4001, 'Registration failed')

            return
          }

          if (devices.has(id) || devices.size >= 64) {
            log('warn', 'registration_conflict', { deviceId: id })

            socket.close(4009, 'Computer ID already connected or limit reached')

            return
          }

          device = { id, socket, clients: new Map() }

          devices.set(id, device)

          clearTimeout(timer)

          send(socket, { type: 'ready' })

          return
        }
        const phone = device.clients.get(frame.clientId)

        if (!phone) {
          return
        }

        if (frame.type === 'close') {
          const code = frame.code === 4001 ? 4001 : 1011

          phone.close(
            code,
            code === 4001 ? 'Authentication failed' : 'Computer channel closed',
          )
        } else if (frame.type === 'data') {
          if (
            typeof frame.data !== 'string' ||
            Buffer.byteLength(frame.data) > responseLimit
          ) {
            throw new Error('Response too large')
          }

          if (phone.readyState === WebSocket.OPEN) {
            if (phone.bufferedAmount > responseLimit) {
              phone.close(1013, 'Slow connection')
            } else {
              phone.send(frame.data)
            }
          }
        } else {
          throw new Error('Unknown channel message')
        }
      } catch {
        log('warn', 'invalid_agent_frame', { deviceId: id })

        socket.close(1008, 'Invalid relay message')
      }
    })
  }

  /** 为每个手机创建独立通道，认证仍由电脑代理检查原有连接口令。
   * @param socket 手机的普通业务 WebSocket。
   * @param id 手机希望连接的电脑标识。
   */
  function acceptPhone(socket, id) {
    const device = devices.get(id)

    if (!device || device.socket.readyState !== WebSocket.OPEN) {
      log('warn', 'computer_offline', { deviceId: id })

      socket.close(4004, 'Computer offline')

      return
    }

    if (device.clients.size >= maximum) {
      log('warn', 'phone_limit_reached', { deviceId: id })

      socket.close(1013, 'Connection limit reached')

      return
    }
    const clientId = randomUUID()

    device.clients.set(clientId, socket)

    send(device.socket, { type: 'open', clientId })

    socket.on('message', (raw, binary) => {
      if (binary || raw.length > requestLimit) {
        log('warn', 'invalid_phone_frame', { deviceId: id, clientId })

        socket.close(1009, 'Request too large')

        return
      }

      send(device.socket, { type: 'data', clientId, data: raw.toString() })
    })

    socket.on('close', () => {
      device.clients.delete(clientId)

      send(device.socket, { type: 'close', clientId })
    })
  }

  server.on('upgrade', (request, socket, head) => {
    const route = new RegExp('^\\/(agent|ws)\\/([a-zA-Z0-9_-]{1,64})$').exec(
      request.url || '',
    )

    if (!route || sockets.size >= 256) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')

      return
    }

    if (
      route[1] === 'agent' &&
      !matches(request.headers.authorization, 'Bearer ' + options.secret)
    ) {
      log('warn', 'agent_upgrade_rejected', { deviceId: route[2], code: 401 })

      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')

      return
    }

    const endpoint = route[1] === 'agent' ? websocket : phoneWebsocket

    endpoint.handleUpgrade(request, socket, head, (connection) => {
      connection.alive = true

      connection.role = route[1]

      connection.deviceId = route[2]

      sockets.add(connection)

      connection.on('pong', () => {
        connection.alive = true
      })

      connection.on('error', (error) => {
        log('error', 'socket_error', {
          role: route[1],
          deviceId: route[2],
          errorCode: error.code,
        })

        connection.terminate()
      })

      connection.on('close', (code) => {
        sockets.delete(connection)

        if ([1006, 1008, 1009, 1011, 1013, 4001, 4009].includes(code)) {
          log('warn', 'socket_closed_abnormally', {
            role: route[1],
            deviceId: route[2],
            code,
          })
        }
      })

      if (route[1] === 'agent') {
        acceptAgent(connection, route[2])
      } else {
        acceptPhone(connection, route[2])
      }
    })
  })
  const heartbeat = setInterval(() => {
    for (const socket of sockets) {
      if (!socket.alive) {
        log('warn', 'heartbeat_timeout', {
          role: socket.role,
          deviceId: socket.deviceId,
        })

        socket.terminate()

        continue
      }

      socket.alive = false

      socket.ping()
    }
  }, 30000)

  return {
    server,
    stats: () => ({
      computers: devices.size,
      connections: sockets.size,
      bufferedBytes: [...sockets].reduce(
        (total, socket) => total + socket.bufferedAmount,
        0,
      ),
    }),
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject)

        server.listen(options.port ?? 8788, options.host || '127.0.0.1', () => {
          server.removeListener('error', reject)

          resolve(server.address().port)
        })
      }),
    close: () =>
      new Promise((resolve) => {
        closing = true

        clearInterval(heartbeat)

        for (const socket of sockets) {
          socket.terminate()
        }

        websocket.close()

        phoneWebsocket.close()

        server.close(() => resolve())
      }),
  }
}
