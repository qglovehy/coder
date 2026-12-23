import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isIP } from 'node:net'
import { proxyLinuxRequest } from './linux-proxy.mjs'
import {
  uninstallInstallation,
  verifyUninstallStaging,
  createUninstallPlan,
} from './uninstall-core.mjs'
import {
  stopAndClean,
  cleanUninstallStaging,
  runWindowsUninstall,
} from './uninstall-platform.mjs'

/** 在项目外提供一次性、仅限本机的卸载界面；路径来自固定计划，不接受浏览器指定路径。
 * @param options 可替换的阶段操作和浏览器打开动作，供隔离测试使用。
 */
export async function startUninstaller(options) {
  const staging = verifyUninstallStaging(options.staging)
  let plan = JSON.parse(readFileSync(join(staging, 'plan.json'), 'utf8'))
  const gateway = plan.gateway
  let token = randomBytes(32).toString('hex')
  let activated = !gateway
  const prefix = gateway ? '/__coder/uninstall' : ''
  const assets = new Map([
    ['/', [readFileSync(join(staging, 'index.html')), 'text/html']],
    [
      '/uninstall.js',
      [readFileSync(join(staging, 'uninstall.js')), 'text/javascript'],
    ],
    [
      '/installer.css',
      [readFileSync(join(staging, 'installer.css')), 'text/css'],
    ],
    ['/theme.js', [readFileSync(join(staging, 'theme.js')), 'text/javascript']],
  ])

  if (gateway) {
    for (const port of [gateway.port, gateway.webPort, gateway.agentPort]) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('服务器入口端口无效')
      }
    }
    const [html, mime] = assets.get('/')

    assets.set('/', [
      Buffer.from(
        html
          .toString()
          .replaceAll('src="/', 'src="' + prefix + '/')
          .replaceAll('href="/', 'href="' + prefix + '/'),
      ),
      mime,
    ])
  }
  let state = { status: 'ready', detail: '', keepConfig: true }
  let busy = false
  let disposing = false
  let lastRequest = Date.now()
  let completedAt = 0
  let origin

  /** 退出一次性网页服务并清理本次卸载器；失败时不触碰安装目录。 */
  function dispose() {
    if (disposing) {
      return
    }

    disposing = true

    clearInterval(idle)

    const cleanup = options.cleanup || cleanUninstallStaging

    cleanup(staging)

    server.closeAllConnections()

    server.close(() => options.onClosed?.())
  }

  /** 发布卸载操作已经实际到达的阶段。
   * @param status 当前阶段或失败状态。
   * @param detail 当前操作的简短反馈。
   */
  function progress(status, detail) {
    state = { ...state, status, detail }
  }

  const server = createServer(async (request, response) => {
    lastRequest = Date.now()

    response.setHeader('Cache-Control', 'no-store')

    response.setHeader('X-Content-Type-Options', 'nosniff')

    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    )

    try {
      const requestedOrigin = 'http://' + request.headers.host
      const hostname = new URL(requestedOrigin).hostname.replace(
        new RegExp('^\\[|\\]$', 'g'),
        '',
      )

      if (
        (gateway
          ? hostname !== 'localhost' && !isIP(hostname)
          : request.headers.host !== new URL(origin).host) ||
        (request.headers.origin &&
          request.headers.origin !== (gateway ? requestedOrigin : origin)) ||
        request.headers['sec-fetch-site'] === 'cross-site'
      ) {
        response.writeHead(403).end()

        return
      }
      let path = new URL(request.url, origin).pathname

      if (gateway && path === '/__coder/server' && request.method === 'GET') {
        response.setHeader('Content-Type', 'application/json')

        response.end(
          JSON.stringify({ platform: 'linux', agentPort: gateway.agentPort }),
        )

        return
      }

      if (
        gateway &&
        ['/__coder/gateway', '/__coder/prepare-uninstall'].includes(path)
      ) {
        if (
          !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(
            request.socket.remoteAddress,
          ) ||
          request.headers.origin ||
          request.headers.authorization !== 'Bearer ' + gateway.secret
        ) {
          response.writeHead(403).end()

          return
        }

        if (path === '/__coder/gateway' && request.method === 'GET') {
          response.end(
            JSON.stringify({
              workspace: plan.installation.path,
              directory: plan.configuration.path,
            }),
          )
        } else if (
          path === '/__coder/prepare-uninstall' &&
          request.method === 'POST' &&
          !busy &&
          !completedAt
        ) {
          plan = {
            ...createUninstallPlan(
              plan.installation.path,
              plan.configuration.path,
              plan.home,
            ),
            gateway,
          }

          token = randomBytes(32).toString('hex')

          activated = true

          state = { status: 'ready', detail: '', keepConfig: true }

          response.end(JSON.stringify({ url: prefix + '/#' + token }))
        } else {
          response.writeHead(409).end('{}')
        }

        return
      }

      if (gateway && !path.startsWith(prefix + '/')) {
        if (path.startsWith('/__coder/') || busy || completedAt) {
          response.writeHead(404).end()
        } else {
          response.removeHeader('Content-Security-Policy')

          proxyLinuxRequest(request, response, gateway.webPort)
        }

        return
      }

      if (gateway) {
        if (!activated) {
          response.writeHead(403).end()

          return
        }

        path = path.slice(prefix.length)
      }

      if (request.method === 'GET' && assets.has(path)) {
        const [body, mime] = assets.get(path)

        response.setHeader('Content-Type', mime + '; charset=utf-8')

        response.end(body)

        return
      }

      if (request.headers['x-coder-uninstall'] !== token) {
        response.writeHead(403).end()

        return
      }

      response.setHeader('Content-Type', 'application/json; charset=utf-8')

      if (request.method === 'GET' && path === '/state') {
        response.end(
          JSON.stringify({
            ...state,
            workspace: plan.installation.path,
            directory: plan.configuration.path,
          }),
        )
      } else if (request.method === 'POST' && path === '/uninstall') {
        if (busy || state.status === 'completed') {
          response.writeHead(409).end('{}')

          return
        }

        if (
          request.headers['content-type']?.split(';')[0] !== 'application/json'
        ) {
          response.writeHead(400).end('{}')

          return
        }
        let body = ''

        for await (const chunk of request) {
          body += chunk

          if (Buffer.byteLength(body) > 1024) {
            response.writeHead(413).end('{}')

            return
          }
        }
        const value = JSON.parse(body)

        if (
          !value ||
          typeof value.keepConfig !== 'boolean' ||
          Object.keys(value).length !== 1
        ) {
          response.writeHead(400).end('{}')

          return
        }

        // 两个请求可能在读取请求体期间同时进入；真正开始前再次核对执行状态。
        if (busy || state.status === 'completed') {
          response.writeHead(409).end('{}')

          return
        }

        busy = true

        state = {
          status: 'stopping',
          detail: '正在关闭电脑代理和网页服务…',
          keepConfig: value.keepConfig,
        }

        response.writeHead(202).end('{}')

        const uninstall =
          options.uninstall ||
          (process.platform === 'win32'
            ? (_plan, keepConfig, _platform, update) =>
                runWindowsUninstall(
                  keepConfig,
                  update,
                  options.elevateWindows !== false,
                )
            : uninstallInstallation)

        void Promise.resolve()
          .then(() =>
            uninstall(
              plan,
              value.keepConfig,
              options.platform || { stopAndClean },
              progress,
            ),
          )
          .then(() => {
            completedAt = Date.now()
          })
          .catch((error) => progress('failed', error.message))
          .finally(() => {
            busy = false
          })
      } else if (request.method === 'POST' && path === '/close' && !busy) {
        if (gateway && !completedAt) {
          activated = false

          token = randomBytes(32).toString('hex')
        } else {
          response.once('finish', dispose)
        }

        response.end('{}')
      } else {
        response.writeHead(404).end('{}')
      }
    } catch (error) {
      response.writeHead(400).end(JSON.stringify({ error: error.message }))
    }
  })

  server.on('upgrade', (request, socket, head) => {
    const expectedOrigin = 'http://' + request.headers.host
    let validHost = false

    try {
      const hostname = new URL(expectedOrigin).hostname.replace(
        new RegExp('^\\[|\\]$', 'g'),
        '',
      )

      validHost = hostname === 'localhost' || Boolean(isIP(hostname))
    } catch {
      // 无效 Host 不能进入内部网页开发服务。
    }

    if (
      !gateway ||
      !validHost ||
      busy ||
      completedAt ||
      request.url.startsWith('/__coder/') ||
      (request.headers.origin && request.headers.origin !== expectedOrigin)
    ) {
      socket.destroy()

      return
    }

    proxyLinuxRequest(request, socket, gateway.webPort, head)
  })

  await new Promise((ready, reject) => {
    server.once('error', reject)

    server.listen(gateway?.port || 0, gateway ? '0.0.0.0' : '127.0.0.1', ready)
  })

  origin = 'http://127.0.0.1:' + server.address().port
  const idle = setInterval(() => {
    if (
      !busy &&
      ((completedAt && Date.now() - completedAt > 15000) ||
        (!gateway && Date.now() - lastRequest > 10 * 60 * 1000))
    ) {
      dispose()
    }
  }, 1000)

  idle.unref()

  server.on('close', () => clearInterval(idle))

  writeFileSync(
    join(staging, 'ready.json'),
    JSON.stringify({
      origin,
      token,
      ...(gateway ? { secret: gateway.secret } : {}),
    }),
    { mode: 0o600 },
  )

  if (options.openBrowser !== false) {
    const url = origin + '/#' + token

    await new Promise((ready, reject) =>
      execFile(
        process.platform === 'win32' ? 'rundll32.exe' : 'open',
        process.platform === 'win32'
          ? ['url.dll,FileProtocolHandler', url]
          : [url],
        { windowsHide: true },
        (error) => (error ? reject(error) : ready()),
      ),
    )
  }

  return { server, origin, token, dispose }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await startUninstaller({
    staging: dirname(fileURLToPath(import.meta.url)),
    openBrowser: !process.argv.includes('--no-browser'),
    elevateWindows: !process.argv.includes('--no-elevation'),
  })
}
