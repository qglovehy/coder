import { recordConnectionDiagnostic } from './connectionDiagnostics'

/** 浏览器和 uni-app 连接共同使用的最小接口。 */
export interface RemoteSocket {
  readyState: number
  onopen: (() => void) | null
  onmessage: ((event: { data: string }) => void) | null
  onclose: ((event: { code: number; reason?: string }) => void) | null
  onerror: ((event?: { message: string }) => void) | null
  send: (data: string) => void
  close: () => void
}

/** 创建平台连接，小程序和 App 不依赖浏览器 WebSocket。
 * @param url 已校验的 ws 或 wss 地址。
 */
export function createRemoteSocket(url: string): RemoteSocket {
  // #ifdef H5
  return new WebSocket(url) as unknown as RemoteSocket
  // #endif
  // #ifndef H5
  const task = uni.connectSocket({
    url,
    fail: (error) => {
      recordConnectionDiagnostic('native.connect.fail', {
        reason: error.errMsg,
      })

      setTimeout(() => {
        if (socket.readyState === 0) {
          socket.onerror?.({ message: error.errMsg })
        }
      }, 0)
    },
    complete: () => {},
  })
  const socket: RemoteSocket = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (data) => {
      task.send({
        data,
        fail: (error) => {
          if (socket.readyState !== 1) {
            return
          }

          recordConnectionDiagnostic('native.send.fail', {
            reason: error.errMsg,
          })

          socket.onerror?.({ message: error.errMsg })
        },
      })
    },
    close: () => {
      if (socket.readyState === 2 || socket.readyState === 3) {
        return
      }

      socket.readyState = 2

      task.close({})
    },
  }

  task.onOpen(() => {
    recordConnectionDiagnostic('native.open')

    socket.readyState = 1

    socket.onopen?.()
  })

  task.onMessage((event) => {
    if (typeof event.data === 'string') {
      socket.onmessage?.({ data: event.data })
    } else {
      recordConnectionDiagnostic('native.message.unsupported', {
        reason: Object.prototype.toString.call(event.data),
      })
    }
  })

  task.onClose((event) => {
    recordConnectionDiagnostic('native.close', {
      code: event.code,
      reason: event.reason,
    })

    socket.readyState = 3

    socket.onclose?.({ code: event.code, reason: event.reason })
  })

  task.onError((event) => {
    recordConnectionDiagnostic('native.error', {
      reason: event.errMsg || '原生运行时未提供错误详情',
    })

    socket.onerror?.({ message: event.errMsg || '原生 WebSocket 发生错误' })
  })

  return socket
  // #endif
}
