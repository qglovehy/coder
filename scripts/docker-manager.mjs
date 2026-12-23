import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'

/** 在容器回环地址提供经过认证的生命周期管理接口。
 * @param options 固定目录、内部密钥及服务层操作。
 */
export async function startDockerManager(options) {
  const expected = Buffer.from(options.secret)
  let busy = false
  const server = createServer(async (request, response) => {
    const supplied = Buffer.from(
      (request.headers.authorization || '').replace(new RegExp('^Bearer '), ''),
    )

    if (
      request.method !== 'POST' ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      response.writeHead(403).end('{}')

      return
    }

    if (busy) {
      response.writeHead(409).end('{}')

      return
    }

    busy = true

    try {
      const chunks = []
      let size = 0
      const limit = 8192

      for await (const chunk of request) {
        size += chunk.length

        if (size > limit) {
          throw new Error('管理请求过大')
        }

        chunks.push(chunk)
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))

      if (input.workspace !== options.workspace) {
        response.writeHead(403).end('{}')

        return
      }
      const result = options.status()

      switch (request.url) {
        case '/stop':
          await options.stop()
          break
        case '/start':
          await options.start()
          break
        case '/status':
          break
        default:
          response.writeHead(404).end('{}')

          return
      }

      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(result))
    } catch {
      response.writeHead(502).end('{"error":"容器操作失败，当前配置已保留"}')
    } finally {
      busy = false
    }
  })

  server.requestTimeout = 30000

  await new Promise((ready, reject) => {
    server.once('error', reject)

    server.listen(options.port ?? 19007, '127.0.0.1', ready)
  })

  return server
}
