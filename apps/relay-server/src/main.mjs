import { createRelay } from './RelayServer.mjs'
import { createLogger, errorDetails } from './logger.mjs'
import { availableParallelism, homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const configurationDirectory =
  process.env.CODER_CONFIG_DIR || join(homedir(), '.coder')

if (!isAbsolute(configurationDirectory)) {
  throw new Error('CODER_CONFIG_DIR 必须是绝对路径')
}

const privateEnvironment = join(configurationDirectory, 'relay.env')
const legacyEnvironment = new URL('../.env', import.meta.url)

if (existsSync(privateEnvironment)) {
  process.loadEnvFile(privateEnvironment)
} else if (existsSync(legacyEnvironment)) {
  process.loadEnvFile(legacyEnvironment)
}

const log = createLogger({
  secrets: [process.env.RELAY_SECRET, process.env.AGENT_TOKEN],
})
let relay
let stopping = false

/** 记录致命异常并退出，让守护器重启，避免在异常状态继续处理请求。
 * @param event 致命错误来源。
 * @param error 需要记录并脱敏的异常。
 * @param origin Node 提供的异常来源或关闭信号。
 */
function fatal(event, error, origin = event) {
  log('fatal', event, {
    ...errorDetails(error),
    origin,
    pid: process.pid,
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    uptimeSeconds: process.uptime(),
    memoryBytes: process.memoryUsage(),
    cpuMicroseconds: process.cpuUsage(),
    availableCpuCount: availableParallelism(),
    relay: relay?.stats(),
  })

  process.exit(1)
}

process.once('uncaughtException', (error, origin) =>
  fatal('uncaught_exception', error, origin),
)

process.once('unhandledRejection', (error) =>
  fatal('unhandled_rejection', error, 'unhandledRejection'),
)

/** 关闭中转连接并退出，超过八秒由进程级超时兜底。
 * @param signal 触发关闭的进程信号。
 */
async function shutdown(signal) {
  if (stopping) {
    return
  }

  stopping = true

  const timeout = setTimeout(
    () => fatal('shutdown_timeout', new Error('中转关闭超时'), signal),
    8000,
  )

  timeout.unref()

  await relay?.close()

  clearTimeout(timeout)

  process.exit(0)
}

process.once('SIGINT', () => {
  void shutdown('SIGINT').catch((error) => fatal('shutdown_failed', error))
})

process.once('SIGTERM', () => {
  void shutdown('SIGTERM').catch((error) => fatal('shutdown_failed', error))
})

try {
  const port = Number(process.env.RELAY_PORT || 8788)

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('RELAY_PORT 必须是有效端口')
  }

  const host = process.env.RELAY_HOST || '127.0.0.1'

  relay = createRelay({
    secret: process.env.RELAY_SECRET,
    host,
    port,
    logger: log,
  })

  await relay.listen()

  process.send?.('ready')
} catch (error) {
  fatal('startup_failed', error)
}
