import {
  desktopMode,
  openDesktopTarget,
  openDesktopWindow,
  openWorkspaceTarget,
} from './desktop-mode.mjs'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  openSync,
  closeSync,
  readSync,
  fstatSync,
  existsSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv, promisify } from 'node:util'
import {
  privateConfigAnchor,
  privateConfigDirectory,
  projectRoot,
} from '../config/local.mjs'
import {
  probeRunningAgent,
  workspaceConnection,
} from './first-start-config.mjs'
import { releaseWebReady } from './start-release-web.mjs'
import { installingApplication } from './installation-guard.mjs'
import { readWebPort } from './web-port.mjs'

const execute = promisify(execFile)

/** 验证已启动的服务并直接进入工作区。无法复用时沿用安装器启动流程。
 * @param options 快捷方式使用的安装目录和私有配置位置。
 */
export async function openRunningWorkspace(options = {}) {
  const platform = options.platform || process.platform
  const workspace = resolve(options.workspace || projectRoot)
  const anchor = options.directory || privateConfigAnchor()
  const directory = privateConfigDirectory({ CODER_CONFIG_DIR: anchor })

  if (platform !== 'win32' || !existsSync(join(workspace, 'release.json'))) {
    return false
  }

  let connection

  try {
    if (installingApplication(workspace)) {
      return false
    }

    const port = readWebPort(workspace, directory)
    const saved = parseEnv(readFileSync(join(directory, 'agent.env'), 'utf8'))

    connection = workspaceConnection({ ...saved, ...process.env }, port)

    if (!(await releaseWebReady(workspace, directory, port))) {
      return false
    }
    const agent = await probeRunningAgent({
      ...connection,
      directory,
      timeout: 700,
    })

    if (!agent.running || installingApplication(workspace)) {
      return false
    }
  } catch {
    return false
  }

  await openWorkspaceTarget(connection.url, {
    ...options,
    platform,
    workspace,
    directory,
  })

  return true
}

/** 启动无需项目依赖的本机可视化安装页。
 * @param options 工作区、私有目录及可替换的进程和浏览器操作，供隔离测试使用。
 */
export async function startInstaller(options = {}) {
  const workspace = options.workspace || projectRoot
  const anchor = options.directory || privateConfigAnchor()
  const directory = privateConfigDirectory({ CODER_CONFIG_DIR: anchor })
  const token = randomBytes(32).toString('hex')
  const session = join(directory, 'setup', randomBytes(12).toString('hex'))
  const progressFile = join(session, 'progress.json')
  const openTarget = options.openTarget || openDesktopTarget
  const platform = options.platform || process.platform
  let child
  let loadingRequested = false
  let workspaceOpened = false
  let phase = {
    status: 'ready',
    step: -1,
    detail:
      platform === 'linux'
        ? '准备 Node 和所选 CLI，安装完成后启动服务器工作台。'
        : '准备 Node 和所选 CLI，安装完成后创建桌面入口。',
  }
  let lastRequest = Date.now()

  mkdirSync(session, { recursive: true, mode: 0o700 })

  /** 读取工作进程的最新阶段，读取原子替换过程中的空隙时保留已有状态。 */
  function state() {
    try {
      phase = JSON.parse(readFileSync(progressFile, 'utf8'))
    } catch {
      // 首次运行或文件正在替换时，继续显示内存中的状态。
    }

    return {
      ...phase,
      directory,
      // 普通双击在安装页首次读取状态后自动开始；桌面快捷方式仍在后台直接启动。
      autoStart: platform !== 'linux',
      workerRunning: Boolean(child),
      platform,
    }
  }

  /** 仅返回当前安装和固定服务日志的末尾，不接受客户端提供文件路径。 */
  function logs() {
    return [
      ['安装', join(session, 'setup.log')],
      ...(['darwin', 'linux'].includes(platform)
        ? [
            ['启动入口', join(directory, 'logs/installer-bootstrap.log')],
            ['电脑代理', join(directory, 'logs/agent.log')],
            ['源码网页', join(directory, 'logs/web.log')],
            ['正式网页', join(directory, 'logs/release-web.log')],
          ]
        : [
            ['服务启动', join(directory, 'logs/workspace-startup.log')],
            ['网页服务', join(directory, 'logs/web-service-startup.log')],
            ['电脑代理', join(directory, 'logs/agent-service-startup.log')],
          ]),
    ].map(([name, path]) => {
      let file

      try {
        file = openSync(path, 'r')
        const size = fstatSync(file).size
        const buffer = Buffer.alloc(Math.min(size, 16384))
        const length = readSync(
          file,
          buffer,
          0,
          buffer.length,
          size - buffer.length,
        )
        const content = buffer.subarray(0, length).toString('utf8')

        return { name, content: content || '暂无日志。' }
      } catch (error) {
        return {
          name,
          content: error.code === 'ENOENT' ? '暂无日志。' : '日志读取失败。',
        }
      } finally {
        if (file !== undefined) {
          closeSync(file)
        }
      }
    })
  }

  /** 读取本机工作台连接地址，供安装页和桌面直接启动共用。 */
  async function workspaceUrl() {
    if (options.readConnection) {
      return (await options.readConnection()).url
    }
    const result = await execute(
      process.execPath,
      [join(workspace, 'scripts/first-start-config.mjs'), 'connection'],
      {
        cwd: workspace,
        env: { ...process.env, CODER_CONFIG_DIR: anchor },
        windowsHide: true,
      },
    )

    return JSON.parse(result.stdout).url
  }

  /** 桌面启动先显示轻量加载页；首次安装显示完整安装页。 */
  async function showInstaller() {
    if (platform !== 'linux' && options.openBrowser !== false) {
      const url = origin + (options.autoStart ? '/loading' : '/') + '#' + token

      if (
        options.autoStart &&
        platform === 'win32' &&
        existsSync(join(workspace, 'release.json'))
      ) {
        return openWorkspaceTarget(url, {
          ...options,
          platform,
          workspace,
          directory,
        })
      }

      if (options.autoStart && desktopMode(directory, platform).enabled) {
        const attempted = new Set()
        const openWindow =
          options.openWindow ||
          ((url, platform) =>
            openDesktopWindow(url, platform, spawn, undefined, attempted))
        let timer

        // A browser can accept the command in a background session without loading the page.
        /** 在剩余尝试次数内打开安装窗口。
         * @param remaining 剩余的窗口启动尝试次数。
         */
        async function tryWindow(remaining) {
          if (loadingRequested || !server.listening) {
            return
          }

          if (!remaining || !(await openWindow(url, platform))) {
            if (!loadingRequested && server.listening) {
              await openTarget(url)
            }

            return
          }

          if (loadingRequested || !server.listening) {
            return
          }

          timer = setTimeout(() => {
            void tryWindow(remaining - 1).catch((error) =>
              console.warn('Browser fallback failed', error.code),
            )
          }, options.windowTimeout ?? 7500)

          timer.unref()
        }

        server.once('close', () => clearTimeout(timer))

        return tryWindow(2)
      }

      await openTarget(url)
    }
  }

  /** 工作进程结束后刷新空闲时间，工作台已打开时释放临时启动服务。 */
  async function finishDesktopLaunch() {
    lastRequest = Date.now()

    if (options.autoStart && workspaceOpened) {
      server.close()
    }
  }

  /** 启动或继续幂等安装；正在运行时拒绝重复点击。 */
  function launch() {
    if (child) {
      return
    }

    phase = { status: 'running', step: 0, detail: '正在检查包内运行环境…' }

    rmSync(progressFile, { force: true })
    const out = openSync(join(session, 'setup.log'), 'a', 0o600)
    const command = platform === 'win32' ? 'powershell.exe' : process.execPath
    const args =
      platform === 'win32'
        ? [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            join(workspace, 'scripts/first-start.ps1'),
            '-NoBrowser',
            '-ProgressFile',
            progressFile,
          ]
        : [
            join(
              workspace,
              platform === 'linux'
                ? 'scripts/first-start-linux.mjs'
                : 'scripts/first-start-mac.mjs',
            ),
            progressFile,
          ]

    try {
      child = (options.spawnWorker || spawn)(command, args, {
        cwd: workspace,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(
              ([name]) =>
                process.platform !== 'win32' ||
                name.toUpperCase() !== 'PSMODULEPATH',
            ),
          ),
          CODER_CONFIG_DIR: anchor,
          CODER_SETUP_NODE: process.execPath,
        },
        windowsHide: true,
        stdio: ['ignore', out, out],
      })
    } catch {
      phase = {
        status: 'failed',
        step: 0,
        detail: '无法启动安装进程，请查看安装日志后重试。',
      }

      writeFileSync(progressFile, JSON.stringify(phase))

      throw new Error(phase.detail)
    } finally {
      closeSync(out)
    }

    const worker = child

    child.once('error', () => {
      if (child !== worker) {
        return
      }

      const latest = state()

      phase = {
        status: 'failed',
        step: latest.step,
        detail: '无法启动安装进程，请查看安装日志后重试。',
      }

      writeFileSync(progressFile, JSON.stringify(phase))

      child = undefined

      void finishDesktopLaunch()
    })

    child.once('exit', (code) => {
      if (child !== worker) {
        return
      }

      const latest = state()

      if (
        latest.status !== 'failed' &&
        (code !== 0 || latest.status !== 'completed')
      ) {
        phase = {
          status: 'failed',
          step: latest.step,
          detail: '安装未完成（退出码 ' + code + '），请查看安装日志后重试。',
        }

        writeFileSync(progressFile, JSON.stringify(phase))
      }

      child = undefined

      void finishDesktopLaunch()
    })
  }

  const server = createServer(async (request, response) => {
    lastRequest = Date.now()

    response.setHeader('Cache-Control', 'no-store')

    response.setHeader('X-Content-Type-Options', 'nosniff')

    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    )

    try {
      const path = new URL(request.url, 'http://127.0.0.1').pathname
      const assets = {
        '/': ['index.html', 'text/html'],
        '/installer.css': ['installer.css', 'text/css'],
        '/installer.js': ['installer.js', 'text/javascript'],
        '/loading': ['loading.html', 'text/html'],
        '/loading.js': ['loading.js', 'text/javascript'],
        '/theme.js': ['theme.js', 'text/javascript'],
      }

      if (request.method === 'GET' && path === '/coder-logo.svg') {
        const logo = existsSync(join(projectRoot, 'release.json'))
          ? 'web/static/coder-logo.svg'
          : 'apps/mobile/src/static/coder-logo.svg'

        response.setHeader('Content-Type', 'image/svg+xml; charset=utf-8')

        response.end(readFileSync(join(projectRoot, logo)))

        return
      }

      if (request.method === 'GET' && assets[path]) {
        if (path === '/loading') {
          loadingRequested = true
        }
        const [file, mime] = assets[path]

        response.setHeader('Content-Type', mime + '; charset=utf-8')

        response.end(readFileSync(join(projectRoot, 'scripts/installer', file)))

        return
      }

      if (
        request.headers['x-coder-setup'] !== token ||
        (request.headers.origin && request.headers.origin !== origin)
      ) {
        response.writeHead(403).end()

        return
      }

      response.setHeader('Content-Type', 'application/json; charset=utf-8')

      if (
        platform === 'linux' &&
        request.method === 'POST' &&
        ['/directory', '/logs'].includes(path)
      ) {
        response.writeHead(409).end(
          JSON.stringify({
            error: '服务器不支持桌面操作，请查看页面中的配置路径和日志。',
          }),
        )

        return
      }

      if (request.method === 'GET' && path === '/state') {
        response.end(JSON.stringify(state()))
      } else if (request.method === 'GET' && path === '/logs') {
        response.end(JSON.stringify({ logs: logs() }))
      } else if (request.method === 'POST' && path === '/start') {
        launch()

        response.end(JSON.stringify({ started: true }))
      } else if (request.method === 'POST' && path === '/directory') {
        await openTarget(directory)

        response.end('{}')
      } else if (request.method === 'POST' && path === '/logs') {
        await openTarget(session)

        response.end('{}')
      } else if (
        request.method === 'POST' &&
        path === '/open' &&
        state().status === 'completed'
      ) {
        const url = await workspaceUrl()

        workspaceOpened = true

        response.once('finish', () => {
          if (!child) {
            void finishDesktopLaunch()
          }
        })

        response.end(JSON.stringify({ url }))
      } else {
        response.writeHead(404).end('{}')
      }
    } catch {
      response
        .writeHead(500)
        .end(JSON.stringify({ error: '操作未完成，请查看安装日志后重试。' }))
    }
  })

  await new Promise((resolveReady, rejectReady) => {
    server.once('error', rejectReady)

    server.listen(options.port ?? 0, '127.0.0.1', resolveReady)
  })

  const origin = 'http://127.0.0.1:' + server.address().port
  const idle = setInterval(() => {
    if (!child && Date.now() - lastRequest > 5 * 60 * 1000) {
      server.close()
    }
  }, 30000)

  idle.unref()

  server.on('close', () => clearInterval(idle))

  if (options.autoStart) {
    try {
      launch()
    } catch {
      // 加载页读取失败状态后会在同一标签页进入安装器，提供日志与重试入口。
    }
  }

  try {
    await showInstaller()
  } catch (error) {
    server.close()

    throw error
  }

  return { server, origin, token, progressFile }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const remote =
    process.argv.includes('--server') || process.platform === 'linux'
  const autoStart = !remote && process.argv.includes('--open')

  if (!autoStart || !(await openRunningWorkspace())) {
    const result = await startInstaller({
      autoStart,
      openBrowser: !remote,
      port: remote ? 19006 : 0,
    })

    if (remote) {
      console.log('CodeR 安装地址：' + result.origin + '/#' + result.token)

      console.log(
        '请通过 SSH 转发 19006、9006 和 8787 端口，在本机浏览器打开以上地址。',
      )
    }
  }
}
