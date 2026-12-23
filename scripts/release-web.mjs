import { createServer } from 'node:http'
import { readFile, realpath, stat } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { projectRoot } from '../config/local.mjs'
import { isIP } from 'node:net'
import { handleLocalStorageStatus } from './local-storage-status.mjs'

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}

/** 运行正式网页服务，公开 web 目录和固定的桌宠预览图。
 * @param options 安装目录、监听端口与私有健康检查密钥。
 */
export async function startReleaseWeb(options = {}) {
  const workspace = resolve(options.workspace || projectRoot)
  const installation = await realpath(workspace)
  const web = await realpath(join(installation, 'web'))
  const metadata = JSON.parse(
    await readFile(join(workspace, 'release.json'), 'utf8'),
  )
  const secret = options.secret
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')

    response.setHeader('Cache-Control', 'no-store')

    /** 返回不包含请求凭据的短错误。
     * @param status HTTP 状态码。
     * @param error 可显示的错误信息。
     */
    function fail(status, error) {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
      })

      response.end(JSON.stringify({ error }))
    }

    try {
      const url = new URL(request.url, 'http://127.0.0.1')
      const path = decodeURIComponent(url.pathname)
      const hostname = new URL(
        'http://' + request.headers.host,
      ).hostname.replace(new RegExp('^\\[|\\]$', 'g'), '')

      if (hostname !== 'localhost' && !isIP(hostname)) {
        fail(403, '请使用本机或局域网 IP 访问')

        return
      }
      const trustedOrigin =
        !request.headers.origin ||
        request.headers.origin === 'http://' + request.headers.host

      if (
        !trustedOrigin ||
        request.headers['sec-fetch-site'] === 'cross-site'
      ) {
        fail(403, '不允许跨站请求')

        return
      }

      if (path === '/__coder/health' || path === '/__coder/stop') {
        if (!secret || request.headers.authorization !== 'Bearer ' + secret) {
          fail(403, '无权操作本机服务')

          return
        }

        if (path.endsWith('/stop') && request.method === 'POST') {
          response.end('{}')

          server.close()

          server.closeIdleConnections()

          return
        }

        if (path.endsWith('/health') && request.method === 'GET') {
          response.setHeader('Content-Type', 'application/json; charset=utf-8')

          response.end(
            JSON.stringify({
              product: 'CodeR',
              releaseId: metadata.id,
              workspace,
              pid: process.pid,
              host: server.address()?.address,
            }),
          )

          return
        }

        fail(405, '请求方法不支持')

        return
      }

      if (handleLocalStorageStatus(request, response)) {
        return
      }

      if (!['GET', 'HEAD'].includes(request.method)) {
        fail(405, '请求方法不支持')

        return
      }
      const segments = path.replaceAll('\\', '/').split('/')

      if (
        segments.some(
          (part) =>
            part.startsWith('.') || part === 'src' || part === 'node_modules',
        ) ||
        extname(path) === '.map'
      ) {
        fail(404, '文件不存在')

        return
      }
      const desktopPreview = path === '/static/desktop-pet/xiaoma.png'
      const previewAsset = 'scripts/desktop-pet/xiaoma.png'
      const staticRoot = desktopPreview ? installation : web
      const target = desktopPreview
        ? join(installation, previewAsset)
        : resolve(web, '.' + path)
      const inside = relative(staticRoot, target)

      if (
        isAbsolute(inside) ||
        inside === '..' ||
        inside.startsWith('..' + sep)
      ) {
        fail(404, '文件不存在')

        return
      }
      let file = target

      if (!existsSync(file) || !(await stat(file)).isFile()) {
        if (path !== '/' && !path.startsWith('/pages/')) {
          fail(404, '文件不存在')

          return
        }

        file = join(web, 'index.html')
      }
      const location = relative(staticRoot, await realpath(file))
      const mime = mimeTypes[extname(file)]

      if (
        !mime ||
        location === '..' ||
        location.startsWith('..' + sep) ||
        isAbsolute(location) ||
        (desktopPreview && location.replaceAll(sep, '/') !== previewAsset)
      ) {
        fail(404, '文件不存在')

        return
      }

      response.setHeader('Content-Type', mime)

      response.end(request.method === 'HEAD' ? undefined : await readFile(file))
    } catch (error) {
      fail(
        error instanceof SyntaxError || error instanceof URIError ? 400 : 502,
        '网页请求未完成，请重试',
      )
    }
  })

  await new Promise((ready, reject) => {
    server.once('error', reject)

    server.listen(options.port ?? 9006, options.host || '0.0.0.0', ready)
  })

  return server
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const record = JSON.parse(readFileSync(process.env.CODER_WEB_RECORD, 'utf8'))
  const server = await startReleaseWeb({
    secret: record.secret,
    port: Number(process.env.CODER_WEB_PORT || 9006),
    host:
      process.env.CODER_WEB_HOST ||
      (process.platform === 'linux' ? '127.0.0.1' : undefined),
  })

  process.on('SIGTERM', () => server.close())
}
