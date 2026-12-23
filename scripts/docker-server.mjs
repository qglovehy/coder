import { createServer } from 'node:http'
import {
  accessSync,
  constants,
  createWriteStream,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { timingSafeEqual } from 'node:crypto'
import { proxyLinuxRequest } from './linux-proxy.mjs'
import { backupLimit } from './docker-backup.mjs'

/** 查看或请求本部署卸载。宿主机只接收三个卷选择位。
 * @param directory 宿主机安装器提供的请求和状态文件目录。
 */
export function dockerUninstallBridge(directory) {
  const request = join(directory, 'request')
  const status = join(directory, 'status')

  return (choices) => {
    try {
      accessSync(request, constants.R_OK | constants.W_OK)
      const file = statSync(request)

      if (!file.isFile() || !statSync(status).isFile()) {
        return 'unavailable'
      }

      const state = readFileSync(status, 'utf8').trim()
      const pending = file.size !== 0 || state === 'running'

      if (choices === undefined || pending) {
        return pending ? 'pending' : state === 'failed' ? 'failed' : 'idle'
      }

      writeFileSync(request, choices)

      return 'accepted'
    } catch {
      return 'unavailable'
    }
  }
}

/** 启动容器网页入口，代理配置和连接交接均验证现有连接口令。
 * @param options 静态网页、内部代理端口、口令及配置读写操作。
 */
export async function startDockerServer(options) {
  const currentToken =
    typeof options.token === 'function' ? options.token : () => options.token
  let backingUp = false
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')

    response.setHeader('X-Content-Type-Options', 'nosniff')

    response.setHeader('Referrer-Policy', 'no-referrer')
    const url = new URL(request.url, 'http://localhost')
    const path = url.pathname

    /** 返回不包含订阅和凭据的接口响应。
     * @param status HTTP 状态码。
     * @param value 响应内容。
     */
    function reply(status, value) {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
      })

      response.end(JSON.stringify(value))
    }

    try {
      if (path === '/healthz' && request.method === 'GET') {
        const ready = await options.ready()

        reply(ready ? 200 : 503, { ready })

        return
      }

      if (
        path === '/setup' ||
        (path === '/' &&
          url.searchParams.get('workspace') !== '1' &&
          !options.configured())
      ) {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
        })

        response.end(readFileSync(options.page))

        return
      }

      if (path === '/docker-setup.js') {
        response.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
        })

        response.end(readFileSync(options.script))

        return
      }

      if (path === '/docker-setup.css' && options.style) {
        response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' })

        response.end(readFileSync(options.style))

        return
      }

      if (
        path === '/container/config' ||
        path === '/container/backup' ||
        path === '/container/backup/export' ||
        path === '/container/uninstall'
      ) {
        const expected = Buffer.from(currentToken())
        const provided = Buffer.from(
          (request.headers.authorization || '').replace(
            new RegExp('^Bearer '),
            '',
          ),
        )
        const sameOrigin =
          !request.headers.origin ||
          request.headers.origin === 'http://' + request.headers.host ||
          request.headers.origin === 'https://' + request.headers.host

        if (
          !sameOrigin ||
          request.headers['sec-fetch-site'] === 'cross-site' ||
          expected.length === 0 ||
          provided.length !== expected.length ||
          !timingSafeEqual(provided, expected)
        ) {
          reply(403, { error: '连接口令无效' })

          return
        }

        if (path === '/container/uninstall') {
          if (!options.uninstall) {
            reply(503, {
              error:
                '此部署未启用网页卸载，请使用新版部署包在服务器重新运行安装脚本',
            })

            return
          }

          if (request.method === 'GET') {
            reply(200, { status: options.uninstall() })

            return
          }

          if (
            request.method !== 'POST' ||
            request.headers['content-type'] !== 'text/plain'
          ) {
            reply(405, { error: '不支持此操作' })

            return
          }

          let value = ''

          for await (const chunk of request) {
            value += chunk.toString('latin1')

            if (value.length > 3) {
              reply(400, { error: '卸载选项无效' })

              return
            }
          }

          if (!new RegExp('^[01]{3}$').test(value)) {
            reply(400, { error: '卸载选项无效' })

            return
          }

          const status = options.uninstall(value)

          if (status === 'unavailable') {
            reply(503, { error: '宿主机卸载服务不可用，请检查服务器安装状态' })

            return
          }

          reply(202, { status })

          return
        }

        if (path !== '/container/config') {
          if (!options.backup || !options.restore) {
            reply(404, { error: '本部署未启用配置备份' })

            return
          }

          if (
            (request.method === 'GET' && path === '/container/backup') ||
            (request.method === 'POST' &&
              path === '/container/backup/export' &&
              request.headers['content-type'] === 'application/json')
          ) {
            if (backingUp) {
              reply(409, { error: '另一项配置操作正在进行' })

              return
            }

            backingUp = true

            try {
              let preferences

              if (request.method === 'POST') {
                const chunks = []
                let bytes = 0

                for await (const chunk of request) {
                  bytes += chunk.length

                  if (bytes > 256 * 1024) {
                    reply(413, { error: '网页设置超过备份大小限制' })

                    return
                  }

                  chunks.push(chunk)
                }

                preferences = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              }

              response.setHeader('Content-Type', 'application/zip')

              response.setHeader(
                'Content-Disposition',
                'attachment; filename="CodeR-config-' +
                  new Date().toISOString().slice(0, 10) +
                  '.zip"',
              )

              await options.backup(response, preferences)
            } finally {
              backingUp = false
            }

            return
          }

          if (
            path !== '/container/backup' ||
            request.method !== 'POST' ||
            request.headers['content-type'] !== 'application/zip'
          ) {
            reply(415, { error: '请选择 CodeR 配置备份 ZIP' })

            return
          }

          if (backingUp) {
            reply(409, { error: '另一项配置操作正在进行' })

            return
          }

          if (
            request.headers['content-length'] !== undefined &&
            Number(request.headers['content-length']) > backupLimit
          ) {
            reply(413, { error: '配置备份不能超过 32 MB' })

            return
          }
          const temporary = mkdtempSync(join(tmpdir(), 'coder-backup-'))
          const file = join(temporary, 'backup.zip')
          let bytes = 0
          const limit = new Transform({
            /** 限制实际写入的上传字节数。
             * @param chunk 收到的文件数据。
             * @param _encoding 二进制流提供的编码参数。
             * @param done 继续处理或返回超限错误。
             */
            transform(chunk, _encoding, done) {
              bytes += chunk.length

              done(
                bytes > backupLimit
                  ? new Error('配置备份不能超过 32 MB')
                  : null,
                chunk,
              )
            },
          })

          backingUp = true

          try {
            await pipeline(
              request,
              limit,
              createWriteStream(file, { flags: 'wx', mode: 0o600 }),
            )

            const restored = await options.restore(file)

            reply(200, { restored: true, ...restored })
          } finally {
            backingUp = false

            rmSync(temporary, { recursive: true, force: true })
          }

          return
        }

        if (request.method === 'HEAD') {
          response.writeHead(204).end()

          return
        }

        reply(405, { error: '不支持此操作' })

        return
      }

      proxyLinuxRequest(request, response, options.webPort)
    } catch (error) {
      if (response.headersSent || response.destroyed) {
        response.destroy()
      } else {
        response.removeHeader('Content-Disposition')

        reply(error instanceof SyntaxError ? 400 : 502, {
          error:
            path === '/container/backup' &&
            !(
              error instanceof Error &&
              new RegExp('[\\u3400-\\u9fff]').test(error.message)
            )
              ? '配置备份无效或无法恢复'
              : error.message,
        })
      }
    }
  })

  server.requestTimeout = 30000

  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/agent') {
      socket.destroy()

      return
    }

    request.url = '/'

    proxyLinuxRequest(request, socket, options.agentPort, head)
  })

  await new Promise((ready, reject) => {
    server.once('error', reject)

    server.listen(options.port ?? 9006, options.host || '0.0.0.0', ready)
  })

  return server
}
