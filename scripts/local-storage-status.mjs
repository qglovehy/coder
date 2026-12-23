import { privateConfigAvailability } from '../config/local.mjs'

/** Report a missing `.coder` or unavailable external disk to the local browser only.
 * @param request Browser HTTP request.
 * @param response Response to the local status check.
 */
export function handleLocalStorageStatus(request, response) {
  const url = new URL(request.url, 'http://127.0.0.1')

  if (url.pathname !== '/__coder/storage/status') {
    return false
  }

  const loopback = new RegExp(
    '^(?:127\\.0\\.0\\.1|::1|::ffff:127\\.0\\.0\\.1)$',
    'i',
  ).test(request.socket?.remoteAddress || '')
  const localHost = new RegExp(
    '^(?:localhost|127\\.0\\.0\\.1|\\[::1\\])(?::\\d+)?$',
    'i',
  ).test(request.headers.host || '')
  const origin = request.headers.origin

  if (
    request.method !== 'GET' ||
    !loopback ||
    !localHost ||
    request.headers['sec-fetch-site'] === 'cross-site' ||
    (origin &&
      ![
        'http://' + request.headers.host,
        'https://' + request.headers.host,
      ].includes(origin))
  ) {
    response.writeHead(403).end()

    return true
  }

  response.setHeader('Cache-Control', 'no-store')

  response.setHeader('Content-Type', 'application/json; charset=utf-8')

  response.end(JSON.stringify(privateConfigAvailability()))

  return true
}

/** 在开发服务器中保留本机存储状态接口。 */
export function storageStatusPlugin() {
  return {
    name: 'coder-local-storage-status',
    /** 注册本机存储状态检查。
     * @param server 当前 Vite 开发服务器。
     */
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (!handleLocalStorageStatus(request, response)) {
          next()
        }
      })
    },
  }
}
