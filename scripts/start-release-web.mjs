import { spawn } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { isIP } from 'node:net'
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  privateConfigAnchor,
  privateConfigDirectory,
  privateConfigLocation,
  projectRoot,
} from '../config/local.mjs'
import { readWebPort, saveWebPort, webPortAvailable } from './web-port.mjs'

/** 直连本机管理端点，避免环境代理把健康检查误导向代理服务器。
 * @param port 本机网页服务端口。
 * @param path 固定的健康检查或停止路径。
 * @param options 请求方法、认证头和总超时时间。
 */
function requestLocalWeb(port, path, options = {}) {
  return new Promise((ready, reject) => {
    const request = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method || 'GET',
        headers: options.headers,
        agent: false,
        signal: AbortSignal.timeout(options.timeout || 2000),
      },
      (response) => {
        const chunks = []
        let size = 0

        response.on('data', (chunk) => {
          size += chunk.length

          if (size > 65536) {
            response.destroy(new Error('本机网页检查响应过大'))

            return
          }

          chunks.push(chunk)
        })

        response.once('error', reject)

        response.once('end', () => {
          ready({
            status: response.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )

    request.once('error', reject)

    request.end()
  })
}

/** 确认本机网页服务的认证记录与安装目录。
 * @param workspace 安装目录。
 * @param port 网页端口。
 * @param secret 网页服务的私有检查口令。
 * @param timeout 检查请求超时毫秒数。
 */
async function probeReleaseWeb(workspace, port, secret, timeout) {
  const response = await requestLocalWeb(port, '/__coder/health', {
    headers: { Authorization: 'Bearer ' + (secret || '') },
    timeout,
  })

  if (response.status !== 200) {
    throw Object.assign(new Error('网页端口已被占用：' + port), {
      code: 'CODER_WEB_PORT_BUSY',
    })
  }
  const value = JSON.parse(response.body)

  if (
    value?.workspace !== workspace ||
    typeof value.releaseId !== 'string' ||
    !value.releaseId ||
    value.product !== 'CodeR' ||
    !Number.isInteger(value.pid) ||
    value.pid <= 0 ||
    typeof secret !== 'string' ||
    !secret
  ) {
    throw Object.assign(
      new Error('端口属于其他 CodeR 安装目录或版本：' + port),
      { code: 'CODER_WEB_PORT_BUSY' },
    )
  }

  return value
}

/** 仅检查已就绪的正式网页服务，供桌面快捷方式直接进入工作区。
 * @param workspace 当前安装目录。
 * @param directory 私有配置目录。
 * @param port 此安装记录的网页端口。
 */
export async function releaseWebReady(workspace, directory, port) {
  const { id } = JSON.parse(readFileSync(join(workspace, 'release.json'), 'utf8'))
  const { secret } = JSON.parse(
    readFileSync(join(directory, 'logs', 'release-web-' + port + '.json'), 'utf8'),
  )

  return (await probeReleaseWeb(workspace, port, secret, 700)).releaseId === id
}

/** 认证复用或启动正式网页服务，不停止端口上的其他应用。
 * @param options 安装目录、私有日志目录、测试端口及可选停止动作。
 */
export async function ensureReleaseWeb(options = {}) {
  const workspace = resolve(options.workspace || projectRoot)
  const directory = options.directory || privateConfigDirectory()
  const initialPort = options.port ?? readWebPort(workspace, directory)

  if (
    !Number.isInteger(initialPort) ||
    initialPort < 9006 ||
    initialPort > 65535
  ) {
    throw new Error('网页端口无效')
  }

  for (
    let port = initialPort;
    port <= Math.min(initialPort + 99, 65535);
    port++
  ) {
    try {
      await ensurePortReleaseWeb({ ...options, port })

      if (!options.stop) {
        saveWebPort(port, workspace, directory)
      }

      return { port, url: 'http://127.0.0.1:' + port + '/' }
    } catch (error) {
      if (options.stop || error.code !== 'CODER_WEB_PORT_BUSY') {
        throw error
      }
    }
  }

  throw new Error('未找到可用的网页端口，请关闭闲置服务后重试。')
}

/** Reconnect the authenticated local web server to the active data directory.
 * @param directory Private path used by the current web server.
 * @param workspace Installation that owns the web service.
 */
export async function suspendReleaseWebForStorage(
  directory,
  workspace = projectRoot,
) {
  if (!existsSync(join(workspace, 'release.json'))) {
    return
  }
  const port = readWebPort(workspace, directory)
  const service = await ensurePortReleaseWeb({
    workspace,
    directory,
    port,
    stop: true,
  })

  if (service) {
    return (activeDirectory = directory) =>
      ensurePortReleaseWeb({
        workspace,
        directory: activeDirectory,
        port,
        host: service.host,
      })
  }
}

/** 串行处理同一端口的检查与启动，防止并发流程覆盖私有检查密钥。
 * @param options 安装目录、私有配置目录、候选端口与停止标记。
 */
async function ensurePortReleaseWeb(options) {
  const directory = options.directory || privateConfigDirectory()
  const logs = join(directory, 'logs')

  mkdirSync(logs, { recursive: true, mode: 0o700 })
  const file = join(logs, 'release-web-' + (options.port ?? 9006) + '.lock')
  const owner = JSON.stringify({
    pid: process.pid,
    id: randomBytes(16).toString('hex'),
  })
  let acquired = false

  for (let attempt = 0; attempt < 60 && !acquired; attempt++) {
    try {
      writeFileSync(file, owner, { flag: 'wx', mode: 0o600 })

      acquired = true
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }

      try {
        const previous = readFileSync(file, 'utf8')
        const pid = JSON.parse(previous).pid

        if (Number.isInteger(pid) && pid > 0) {
          try {
            process.kill(pid, 0)
          } catch (failure) {
            if (
              failure.code === 'ESRCH' &&
              readFileSync(file, 'utf8') === previous
            ) {
              rmSync(file)
            }
          }
        }
      } catch {
        // 另一进程可能正在完成锁文件写入或释放，短暂等待即可。
      }

      await new Promise((ready) => setTimeout(ready, 250))
    }
  }

  if (!acquired) {
    throw new Error('另一个正式网页服务启动流程尚未结束，请稍后重试')
  }

  try {
    return await ensureLockedReleaseWeb(options)
  } finally {
    if (existsSync(file) && readFileSync(file, 'utf8') === owner) {
      rmSync(file)
    }
  }
}

/** 在独占锁内启动或复用服务，避免并发启动覆盖私有检查密钥。
 * @param options 安装目录、私有目录、端口与停止标记。
 */
async function ensureLockedReleaseWeb(options) {
  const workspace = resolve(options.workspace || projectRoot)
  const directory = options.directory || privateConfigDirectory()
  const port = options.port ?? 9006
  const metadata = JSON.parse(
    readFileSync(join(workspace, 'release.json'), 'utf8'),
  )
  const logs = join(directory, 'logs')
  const recordFile = join(logs, 'release-web-' + port + '.json')
  let record
  let ownerPid
  let ownerHost

  if (existsSync(recordFile)) {
    try {
      record = JSON.parse(readFileSync(recordFile, 'utf8'))
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        throw error
      }
      // 损坏记录无法证明服务归属；仍须健康检查，端口空闲时才生成新密钥。
    }
  }

  /** 使用私有记录验证服务归属，返回实际正在运行的版本。 */
  async function probe() {
    try {
      const value = await probeReleaseWeb(workspace, port, record?.secret, 2000)

      ownerPid = value.pid

      ownerHost =
        typeof value.host === 'string' && isIP(value.host)
          ? value.host
          : undefined

      return value.releaseId
    } catch (error) {
      const code = error.code || error.cause?.code

      if (code === 'ECONNREFUSED') {
        return false
      }

      if (
        error instanceof SyntaxError ||
        error.name === 'TimeoutError' ||
        error.name === 'AbortError' ||
        ['UND_ERR_SOCKET', 'ECONNRESET', 'HPE_INVALID_CONSTANT'].includes(code)
      ) {
        throw Object.assign(new Error('网页端口已被占用：' + port), {
          code: 'CODER_WEB_PORT_BUSY',
        })
      }

      throw error
    }
  }

  /** Stop the authenticated web service and wait until it releases its port. */
  async function stopOwner() {
    const response = await requestLocalWeb(port, '/__coder/stop', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + record.secret },
      timeout: 5000,
    })

    if (response.status < 200 || response.status >= 300) {
      throw new Error('网页服务停止失败')
    }

    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        process.kill(ownerPid, 0)
      } catch (error) {
        if (error.code === 'ESRCH') {
          return
        }

        if (process.platform !== 'win32' || error.code !== 'EPERM') {
          throw error
        }

        // Windows can deny a PID probe even after the service accepts the stop request.
        if (await webPortAvailable(port)) {
          return
        }
      }

      await new Promise((ready) => setTimeout(ready, 100))
    }

    throw new Error(
      '网页服务已收到停止请求，但未能确认服务退出（PID ' + ownerPid + '）',
    )
  }

  const activeRelease = await probe()

  if (options.stop) {
    if (activeRelease) {
      await stopOwner()

      return { host: ownerHost }
    }

    return
  }

  if (activeRelease === metadata.id) {
    return
  }

  if (options.reuseOnly) {
    throw new Error('正式网页服务尚未就绪')
  }

  if (activeRelease) {
    await stopOwner()
  }

  /** 检查全部监听地址，处理只占用 IPv6 或在健康检查后抢占端口的服务。 */
  async function assertPortAvailable() {
    if (!(await webPortAvailable(port))) {
      throw Object.assign(new Error('网页端口已被占用：' + port), {
        code: 'CODER_WEB_PORT_BUSY',
      })
    }
  }

  await assertPortAvailable()

  mkdirSync(logs, { recursive: true, mode: 0o700 })

  record = { secret: randomBytes(32).toString('hex') }

  const temporary = recordFile + '.' + process.pid + '.next'

  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 })

  renameSync(temporary, recordFile)
  const anchor = privateConfigAnchor()
  const configEntry =
    privateConfigLocation(anchor)?.target === resolve(directory)
      ? anchor
      : directory
  const output = openSync(join(logs, 'release-web.log'), 'a', 0o600)
  let child

  try {
    child = (options.spawn || spawn)(
      process.execPath,
      [join(workspace, 'scripts/release-web.mjs')],
      {
        cwd: workspace,
        env: {
          ...process.env,
          CODER_WEB_RECORD: recordFile,
          CODER_CONFIG_DIR: configEntry,
          CODER_WEB_PORT: String(port),
          CODER_WEB_HOST: options.host || '',
        },
        detached: !options.supervise,
        windowsHide: true,
        stdio: ['ignore', output, output],
      },
    )
  } finally {
    closeSync(output)
  }
  let failure

  child.once('error', (error) => {
    failure = error
  })

  if (!options.supervise) {
    child.unref()
  }

  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (failure || child.exitCode !== null) {
        await assertPortAvailable()

        throw new Error('正式网页服务启动失败，请查看 logs/release-web.log')
      }

      if ((await probe()) === metadata.id) {
        return
      }

      await new Promise((ready) => setTimeout(ready, 250))
    }

    throw new Error('正式网页服务未能就绪，请查看 logs/release-web.log')
  } catch (error) {
    if (child.exitCode === null) {
      child.kill()
    }

    throw error
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = await ensureReleaseWeb({
    stop: process.argv.includes('--stop'),
  })

  process.stdout.write(JSON.stringify(result))
}
