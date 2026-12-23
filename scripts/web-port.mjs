import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { privateConfigDirectory, projectRoot } from '../config/local.mjs'

/** 检查监听地址能否绑定，识别不提供 HTTP 响应的端口占用。
 * @param port 准备启动网页服务的候选端口。
 */
export async function webPortAvailable(port) {
  const reservation = createServer()

  return new Promise((ready, reject) => {
    reservation.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        ready(false)
      } else {
        reject(error)
      }
    })

    reservation.listen(port, '0.0.0.0', () =>
      reservation.close(() => ready(true)),
    )
  })
}

/** 按安装目录隔离网页端口，避免多个解压副本覆盖彼此的地址。
 * @param workspace 当前安装目录。
 * @param directory 当前私有配置目录。
 */
function portFile(workspace, directory) {
  const identity = createHash('sha256')
    .update(resolve(workspace))
    .digest('hex')
    .slice(0, 16)

  return join(directory, 'logs', 'web-port-' + identity + '.json')
}

/** 读取当前安装上次成功启动的网页端口，首次启动使用 9006。
 * @param workspace 当前安装目录。
 * @param directory 当前私有配置目录。
 */
export function readWebPort(
  workspace = projectRoot,
  directory = privateConfigDirectory(),
) {
  try {
    const value = JSON.parse(
      readFileSync(portFile(workspace, directory), 'utf8'),
    )

    if (
      value?.workspace === resolve(workspace) &&
      Number.isInteger(value.port) &&
      value.port >= 9006 &&
      value.port <= 65535
    ) {
      return value.port
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
      throw error
    }
  }

  return 9006
}

/** 服务就绪后原子保存实际端口，供浏览器、安装页面和后续启动读取。
 * @param port 已验证的实际网页端口。
 * @param workspace 当前安装目录。
 * @param directory 当前私有配置目录。
 */
export function saveWebPort(
  port,
  workspace = projectRoot,
  directory = privateConfigDirectory(),
) {
  if (!Number.isInteger(port) || port < 9006 || port > 65535) {
    throw new Error('网页端口无效')
  }
  const file = portFile(workspace, directory)
  const temporary = file + '.' + randomUUID() + '.next'

  mkdirSync(join(directory, 'logs'), { recursive: true, mode: 0o700 })

  writeFileSync(
    temporary,
    JSON.stringify({ workspace: resolve(workspace), port }),
    { mode: 0o600 },
  )

  renameSync(temporary, file)
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv[2]) {
    saveWebPort(Number(process.argv[2]))
  }
  const port = readWebPort()

  process.stdout.write(
    JSON.stringify({ port, url: 'http://127.0.0.1:' + port + '/' }),
  )
}
