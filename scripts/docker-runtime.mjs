import { spawn } from 'node:child_process'
import { parseEnv } from 'node:util'
import {
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  mkdirSync,
  cpSync,
  symlinkSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { startDockerManager } from './docker-manager.mjs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createConnection } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import {
  initializeAgentEnvironment,
  privateConfigDirectory,
  projectRoot,
} from '../config/local.mjs'
import { prepareCodexCli, probeRunningAgent } from './first-start-config.mjs'
import { dockerUninstallBridge, startDockerServer } from './docker-server.mjs'
import { initializeDockerData, writeDockerJson } from './docker-data.mjs'
import { exportDockerBackup, restoreDockerBackup } from './docker-backup.mjs'

/** 检查服务是否接收本机连接，不通过环境 HTTP 代理探测。
 * @param port 固定本机监听端口。
 */
export function dockerPortReady(port) {
  return new Promise((ready) => {
    const socket = createConnection({ host: '127.0.0.1', port })

    socket.setTimeout(500)

    socket.once('connect', () => {
      socket.destroy()

      ready(true)
    })

    socket.once('error', () => ready(false))

    socket.once('timeout', () => {
      socket.destroy()

      ready(false)
    })
  })
}

/** 关闭单个托管进程，超时后强制结束，不留下脱离容器的服务。
 * @param child 本容器启动的进程。
 */
export async function stopDockerChild(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) {
    return
  }

  await new Promise((ready) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000)

    child.once('exit', () => {
      clearTimeout(timer)

      ready()
    })

    child.kill('SIGTERM')
  })
}

/** 前台托管电脑代理和网页；重启不调用 systemd 或宿主机 Docker。
 * @param options 可替换的运行目录，用于隔离验证。
 */
export async function startDockerRuntime(options = {}) {
  const directory = options.directory || privateConfigDirectory()
  const workspace = options.workspace || '/home/node/application'

  mkdirSync(workspace, { recursive: true })

  const initialProgram = !existsSync(
    join(workspace, '.coder-image-initialized'),
  )

  if (initialProgram) {
    cpSync(projectRoot, workspace, { recursive: true })
    const protocol = join(workspace, 'node_modules/@coder/protocol')

    rmSync(protocol, { recursive: true, force: true })

    symlinkSync('../../packages/protocol', protocol, 'dir')

    writeFileSync(join(workspace, '.coder-image-initialized'), '1\n', {
      mode: 0o600,
    })
  }
  const agentPort = 18787
  const webPort = 9007
  const port = Number(process.env.CODER_PORT || 9006)
  const marker = join(directory, 'container-ready.json')

  initializeDockerData(directory)

  initializeAgentEnvironment()

  const codex = parseEnv(
    readFileSync(join(directory, 'agent.env'), 'utf8'),
  ).CODEX_BIN

  if (
    !codex ||
    (initialProgram && codex.startsWith(join(workspace, 'runtime') + '/'))
  ) {
    await prepareCodexCli({ workspace, directory })
  }
  const saved = parseEnv(readFileSync(join(directory, 'agent.env'), 'utf8'))
  let token = saved.AGENT_TOKEN
  const environment = {
    ...process.env,
    CODER_DOCKER: '1',
    CODER_CONFIG_DIR: directory,
    HTTP_PROXY: process.env.CODER_HOST_PROXY || process.env.HTTP_PROXY || '',
    HTTPS_PROXY: process.env.CODER_HOST_PROXY || process.env.HTTPS_PROXY || '',
    http_proxy:
      process.env.CODER_HOST_PROXY ||
      process.env.http_proxy ||
      process.env.HTTP_PROXY ||
      '',
    https_proxy:
      process.env.CODER_HOST_PROXY ||
      process.env.https_proxy ||
      process.env.HTTPS_PROXY ||
      '',
    NO_PROXY: ['localhost', '127.0.0.1', '::1', process.env.NO_PROXY]
      .filter(Boolean)
      .join(','),
    no_proxy: [
      'localhost',
      '127.0.0.1',
      '::1',
      process.env.no_proxy || process.env.NO_PROXY,
    ]
      .filter(Boolean)
      .join(','),
    NODE_USE_ENV_PROXY: '1',
    AGENT_TOKEN: token,
    AGENT_PORT: String(agentPort),
    CODER_HISTORY_SYNC_SECONDS: '0',
    CODER_DOCKER_CONTROL_SECRET: randomBytes(32).toString('hex'),
    CODER_DOCKER_CONTROL_PORT: '19007',
    CODER_WEB_RECORD: join(directory, 'logs/docker-web.json'),
    CODER_WEB_PORT: String(webPort),
    CODER_WEB_HOST: '127.0.0.1',
  }

  writeDockerJson(environment.CODER_WEB_RECORD, {
    secret: randomBytes(32).toString('hex'),
  })
  const children = new Set()
  let agent
  let stopping = false
  let restartingAgent = false
  let maintenance = false
  let startingApplication = false
  let restoring = false
  let control
  let web
  let server

  /** 停止所有服务并让 Docker 获取准确退出码。
   * @param code 正常关闭或运行失败的退出码。
   */
  async function stop(code = 0) {
    if (stopping) {
      return
    }

    stopping = true

    process.off('SIGTERM', terminate)

    process.off('SIGINT', terminate)

    server?.close()

    server?.closeAllConnections()

    control?.close()

    control?.closeAllConnections()

    await Promise.all([...children].map(stopDockerChild))

    process.exitCode = code
  }

  /** 响应容器停止信号。 */
  function terminate() {
    void stop()
  }

  /** 启动一个受控子进程，将意外退出传递给容器。
   * @param program 固定程序路径。
   * @param args 固定程序参数。
   * @param label 服务标识。
   */
  function launch(program, args, label) {
    const child = spawn(program, args, {
      cwd: workspace,
      env: environment,
      stdio:
        label === 'agent'
          ? ['ignore', 'inherit', 'inherit', 'ipc']
          : label === 'web'
            ? ['ignore', 'inherit', 'inherit']
            : 'ignore',
    })

    children.add(child)

    child.once('error', () => {
      children.delete(child)

      console.error(label + ' 启动失败')

      void stop(1)
    })

    child.once('exit', () => {
      children.delete(child)

      if (stopping || startingApplication || maintenance) {
        return
      }

      if (label === 'agent' && restartingAgent) {
        restartingAgent = false

        startAgent()

        return
      }

      console.error(label + ' 意外退出，容器停止')

      void stop(1)
    })

    return child
  }

  /** 为代理提供受父进程管理的重启通道。 */
  function startAgent() {
    agent = launch(
      process.execPath,
      [join(workspace, 'apps/pc-agent/app/main.mjs')],
      'agent',
    )

    agent.on('message', (value) => {
      if (value?.type === 'coder.restart') {
        restartingAgent = true
      }
    })
  }

  /** 恢复程序配置并验证业务重新连接，重载失败则由恢复事务回滚。
   * @param file 完整备份文件。
   */
  async function restore(file) {
    if (restoring || maintenance || restartingAgent) {
      throw new Error('容器正在维护或重启，请稍后恢复配置')
    }

    restoring = true

    try {
      return await restoreDockerBackup(directory, file, {
        pause: stopApplication,
        resume: async (restoredToken) => {
          token = restoredToken

          environment.AGENT_TOKEN = restoredToken

          await startApplication()
        },
      })
    } finally {
      restoring = false
    }
  }

  /** 暂停业务进程，保留容器控制服务。 */
  async function stopApplication() {
    maintenance = true

    await Promise.all([stopDockerChild(agent), stopDockerChild(web)])
  }

  /** 启动业务服务并验证认证连接。 */
  async function startApplication() {
    if (agent && children.has(agent)) {
      return
    }

    maintenance = false

    startingApplication = true

    startAgent()

    web = launch(
      process.execPath,
      [join(workspace, 'scripts/release-web.mjs')],
      'web',
    )

    try {
      for (let attempt = 0; attempt < 240 && !stopping; attempt++) {
        if (await applicationReady()) {
          return
        }

        if (!children.has(agent) || !children.has(web)) {
          throw new Error('容器业务进程启动失败')
        }

        await delay(500)
      }

      throw new Error('容器业务服务未能就绪')
    } catch (error) {
      await stopApplication()

      throw error
    } finally {
      startingApplication = false
    }
  }

  /** 检查真实业务连接是否可访问，检查失败保持未就绪。 */
  async function applicationReady() {
    if (
      maintenance ||
      !(await dockerPortReady(webPort)) ||
      !(await dockerPortReady(agentPort))
    ) {
      return false
    }

    try {
      if (
        (await probeRunningAgent({ port: agentPort, token, directory })).running
      ) {
        return true
      }
    } catch {
      // 业务代理尚未完成启动。
    }

    return false
  }

  process.once('SIGTERM', terminate)

  process.once('SIGINT', terminate)

  try {
    await startApplication()

    control = await startDockerManager({
      secret: environment.CODER_DOCKER_CONTROL_SECRET,
      workspace,
      status: () => ({ ready: !maintenance }),
      stop: async () => {
        if (restoring) {
          throw new Error('容器配置正在应用，请稍后更新')
        }

        await stopApplication()
      },
      start: startApplication,
    })

    server = await startDockerServer({
      port,
      token: () => token,
      agentPort,
      webPort,
      page: join(workspace, 'docker/setup.html'),
      script: join(workspace, 'docker/setup.js'),
      style: join(workspace, 'docker/setup.css'),
      configured: () => existsSync(marker),
      backup: (output, preferences) =>
        exportDockerBackup(directory, output, preferences),
      restore,
      uninstall:
        process.env.CODER_WEB_UNINSTALL === '1'
          ? dockerUninstallBridge('/run/coder-uninstall')
          : undefined,
      ready: async () => !stopping && (await applicationReady()),
    })

    console.log('CodeR：http://服务器IP:' + port)

    return { stop, server }
  } catch (error) {
    await stop(1)

    throw error
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await startDockerRuntime()
}
