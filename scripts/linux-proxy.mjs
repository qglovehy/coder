import { request as httpRequest } from 'node:http'

/** 将公网请求转发到固定本机服务，不接受客户端指定上游地址。
 * @param request 当前浏览器请求。
 * @param response 当前 HTTP 响应或 WebSocket 连接。
 * @param port 经过验证的本机服务端口。
 * @param head WebSocket 升级中已经读取的数据。
 */
export function proxyLinuxRequest(request, response, port, head) {
  const headers = { ...request.headers, host: '127.0.0.1:' + port }

  if (headers.origin) {
    headers.origin = 'http://127.0.0.1:' + port
  }
  const upstream = httpRequest({
    host: '127.0.0.1',
    port,
    path: request.url,
    method: request.method,
    headers,
  })

  upstream.on('error', () => {
    if (head !== undefined) {
      response.destroy()
    } else if (!response.headersSent) {
      response.writeHead(502).end('CodeR 服务暂不可用')
    } else {
      response.destroy()
    }
  })

  if (head !== undefined) {
    upstream.on('upgrade', (result, socket, upstreamHead) => {
      response.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          Object.entries(result.headers)
            .map(([key, value]) => key + ': ' + value)
            .join('\r\n') +
          '\r\n\r\n',
      )

      if (head.length) {
        socket.write(head)
      }

      if (upstreamHead.length) {
        response.write(upstreamHead)
      }

      socket.on('error', () => response.destroy())

      response.on('error', () => socket.destroy())

      response.pipe(socket).pipe(response)
    })

    upstream.on('response', () => response.destroy())

    response.on('close', () => upstream.destroy())

    upstream.end()
  } else {
    upstream.on('response', (result) => {
      response.writeHead(result.statusCode, result.headers)

      result.pipe(response)
    })

    response.on('close', () => upstream.destroy())

    request.pipe(upstream)
  }
}
