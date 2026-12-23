import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  renameSync,
  openSync,
  closeSync,
  copyFileSync,
  utimesSync,
  rmSync,
  lstatSync,
} from 'node:fs'
import { join, dirname, resolve, posix } from 'node:path'
import { homedir, uptime } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { projectRoot, privateConfigDirectory } from '../config/local.mjs'
import { probeRunningAgent } from './first-start-config.mjs'
import { ensureReleaseWeb } from './start-release-web.mjs'
import { readWebPort, saveWebPort, webPortAvailable } from './web-port.mjs'
import { installingApplication } from './installation-guard.mjs'
import {
  bundledDependencyArchive,
  unpackBundledDependencies,
} from './mac-offline-dependencies.mjs'

const execute = promisify(execFile)

/** 为 Finder 启动的服务补齐常见 Mac 命令目录，不执行或修改用户 Shell 配置。
 * @param environment 当前启动环境。
 * @param nodePath 本次使用的包内 Node。
 * @param userHome 当前用户目录。
 */
export function macEnvironment(
  environment = process.env,
  nodePath = process.execPath,
  userHome = homedir(),
) {
  return {
    ...environment,
    PATH: [
      ...new Set(
        [
          dirname(nodePath),
          ...(environment.PATH || '').split(':'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          posix.join(userHome, '.local/bin'),
          '/usr/bin',
          '/bin',
          '/usr/sbin',
          '/sbin',
        ].filter(Boolean),
      ),
    ].join(':'),
  }
}

/** 防止多个 Mac 安装窗口同时安装依赖；崩溃后的过期锁可重新取得。
 * @param directory 本机私有配置目录。
 * @param name 安装或服务启动使用的固定锁名。
 */
export function acquireMacInstallation(directory, name = 'mac-install.lock') {
  const file = join(directory, 'setup', name)

  mkdirSync(dirname(file), { recursive: true })

  if (existsSync(file)) {
    const original = readFileSync(file, 'utf8')
    const previous = Number(original)
    let running = lstatSync(file).mtimeMs >= Date.now() - uptime() * 1000 - 5000

    if (running) {
      try {
        process.kill(previous, 0)
      } catch (error) {
        running = error.code !== 'ESRCH'
      }
    }

    if (running || readFileSync(file, 'utf8') !== original) {
      throw Object.assign(
        new Error('另一个安装或服务启动流程正在运行，请稍后重试。'),
        { code: 'CODER_BUSY' },
      )
    }

    rmSync(file)
  }

  writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 })

  return () => {
    if (
      existsSync(file) &&
      readFileSync(file, 'utf8') === String(process.pid)
    ) {
      rmSync(file)
    }
  }
}

/** 写入随项目路径更新的 macOS 桌面应用，点击后自动启动本机服务。
 * @param workspace 当前项目路径，允许空格和单引号。
 * @param desktop 当前用户桌面路径。
 */
export function writeMacDesktopLauncher(workspace, desktop) {
  const application = join(desktop, 'CodeR.app')
  const app = join(application, 'Contents')
  const icon = join(workspace, 'scripts/assets/coder-logo.icns')
  const quote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'"

  if (
    existsSync(application) &&
    (lstatSync(application).isSymbolicLink() ||
      !existsSync(join(app, 'Info.plist')) ||
      !readFileSync(join(app, 'Info.plist'), 'utf8').includes(
        '<string>local.coder.launcher</string>',
      ))
  ) {
    throw new Error('桌面已有其他 CodeR.app，请先更名后重试，未覆盖该应用。')
  }

  if (!existsSync(icon)) {
    throw new Error('缺少 CodeR 桌面图标，请重新解压交付包。')
  }

  mkdirSync(join(app, 'MacOS'), { recursive: true })

  mkdirSync(join(app, 'Resources'), { recursive: true })

  copyFileSync(icon, join(app, 'Resources', 'coder-logo.icns'))

  writeFileSync(
    join(app, 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleName</key><string>CodeR</string><key>CFBundleExecutable</key><string>CodeR</string><key>CFBundleIconFile</key><string>coder-logo.icns</string><key>CFBundleIdentifier</key><string>local.coder.launcher</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>',
  )

  writeFileSync(
    join(app, 'MacOS', 'CodeR'),
    '#!/bin/bash\nexec /bin/bash ' +
      quote(join(workspace, 'Start-CodeR.command')) +
      ' --open\n',
    { mode: 0o755 },
  )

  const updated = new Date()

  utimesSync(dirname(app), updated, updated)
}

/** 启动已安装的 Mac 代理与网页，不安装依赖、不打开浏览器或等待用户登录。
 * @param options 已安装路径以及可替换的进程、网络和等待操作。
 */
export async function startMacServices(options = {}) {
  const directory = options.directory || privateConfigDirectory()
  const workspace = options.workspace || projectRoot

  if (installingApplication(workspace)) {
    return { paused: true }
  }
  const runtime = options.nodePath || process.execPath
  const command = options.execute || execute
  const spawnProcess = options.spawn || spawn
  const wait =
    options.wait || ((ms) => new Promise((ready) => setTimeout(ready, ms)))
  const production = existsSync(join(workspace, 'release.json'))
  const loader = pathToFileURL(
    join(workspace, 'node_modules/tsx/dist/loader.mjs'),
  ).href
  const env = {
    ...macEnvironment(options.environment || process.env, runtime),
    CODER_CONFIG_DIR: directory,
  }

  let release

  for (let attempt = 0; attempt < 640; attempt++) {
    try {
      release = acquireMacInstallation(directory, 'mac-services.lock')

      break
    } catch (error) {
      if (error.code !== 'CODER_BUSY') {
        throw error
      }

      await wait(250)
    }
  }

  if (!release) {
    throw new Error('另一个服务启动流程尚未完成，请稍后重试。')
  }

  /** 启动与安装窗口分离的后台服务，账号和日志留在私有目录。
   * @param args 包内 Node 的固定服务入口参数。
   * @param label 服务日志名称。
   */
  function background(args, label) {
    const log = openSync(join(directory, 'logs', label + '.log'), 'a', 0o600)

    try {
      const service = spawnProcess(runtime, args, {
        cwd: label === 'web' ? join(workspace, 'apps/mobile') : workspace,
        env,
        detached: true,
        stdio: ['ignore', log, log],
      })

      const state = { process: service, error: null, label }

      service.once('error', (error) => {
        state.error = error
      })

      if (!options.supervise) {
        service.unref()
      }

      return state
    } finally {
      closeSync(log)
    }
  }

  /** 后台服务启动失败时立即停止等待，并保留原始原因和日志位置。
   * @param service 本安装流程启动的后台服务。
   */
  function assertRunning(service) {
    if (service && (service.error || service.process.exitCode !== null)) {
      throw new Error(
        (service.label === 'agent' ? '电脑代理' : '网页服务') +
          '启动失败：' +
          (service.error?.message ||
            '进程已退出，退出码 ' + service.process.exitCode) +
          '；请查看 ' +
          join(directory, 'logs', service.label + '.log'),
      )
    }
  }

  try {
    const connection = JSON.parse(
      (
        await command(
          runtime,
          [join(workspace, 'scripts/first-start-config.mjs'), 'connection'],
          { cwd: workspace, env },
        )
      ).stdout,
    )
    const probe = () =>
      (options.probeAgent || probeRunningAgent)({
        port: connection.port,
        token: connection.token,
        directory,
      })

    mkdirSync(join(directory, 'logs'), { recursive: true })

    if (!(await probe()).running) {
      const agent = background(
        [
          '--import',
          loader,
          join(
            workspace,
            production
              ? 'apps/pc-agent/app/main.mjs'
              : 'apps/pc-agent/src/main.ts',
          ),
        ],
        'agent',
      )

      let ready = false

      for (let attempt = 0; attempt < 60; attempt++) {
        await wait(500)

        assertRunning(agent)

        if ((await probe()).running) {
          ready = true

          break
        }
      }

      if (!ready) {
        throw new Error('电脑代理未能就绪，请查看安装日志。')
      }
    }

    let webStarted = false
    let webService
    let webPort = readWebPort(workspace, directory)
    const lastPort = Math.min(webPort + 99, 65535)
    const portAvailable = options.portAvailable || webPortAvailable

    if (production) {
      await (options.startWeb || ensureReleaseWeb)({
        workspace,
        directory,
        spawn: spawnProcess,
        supervise: options.supervise,
        host: options.webHost,
      })
    }

    for (let attempt = 0; !production && attempt < 120; attempt++) {
      if (
        webService &&
        !webService.error &&
        webService.process.exitCode !== null &&
        webPort < lastPort &&
        !(await portAvailable(webPort))
      ) {
        webPort++

        webStarted = false

        webService = undefined
      }

      assertRunning(webService)

      try {
        const manifest = await (options.fetch || fetch)(
          'http://127.0.0.1:' + webPort + '/package.json',
          {
            signal: AbortSignal.timeout(2000),
          },
        ).then((response) => response.json())

        if (
          manifest?.name !== 'mobile' ||
          !manifest.dependencies?.['@coder/protocol']
        ) {
          throw Object.assign(
            new Error('网页端口已被其他应用占用：' + webPort),
            { code: 'CODER_WEB_PORT_BUSY' },
          )
        }

        saveWebPort(webPort, workspace, directory)

        break
      } catch (error) {
        if (
          error.code === 'CODER_WEB_PORT_BUSY' ||
          error instanceof SyntaxError ||
          error.name === 'TimeoutError'
        ) {
          if (webStarted || webPort >= lastPort) {
            throw error
          }

          webPort++

          continue
        }

        if (!webStarted) {
          if (!(await portAvailable(webPort))) {
            if (webPort >= lastPort) {
              throw new Error('未找到可用的网页端口，请关闭闲置服务后重试。')
            }

            webPort++

            continue
          }
          const uni = [
            join(
              workspace,
              'apps/mobile/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
            ),
            join(
              workspace,
              'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
            ),
          ].find(existsSync)

          if (!uni) {
            throw new Error('缺少网页依赖，请重新安装。')
          }

          webService = background(
            [
              uni,
              '-p',
              'h5',
              '--host',
              options.webHost || '0.0.0.0',
              '--port',
              String(webPort),
              '--strictPort',
            ],
            'web',
          )

          webStarted = true
        }

        if (attempt === 119) {
          throw new Error('网页服务未就绪，请查看日志。')
        }

        await wait(1000)
      }
    }

    return { ready: true }
  } finally {
    release()
  }
}

/** 使用包内 Node 准备 macOS 环境，与 Windows 共用同一个安装界面和配置规则。
 * @param progressFile 安装界面轮询的私有状态文件。
 * @param options 可替换的目录与系统操作，供隔离验证完整安装流程。
 */
export async function runMacSetup(progressFile, options = {}) {
  if (installingApplication(options.workspace || projectRoot)) {
    throw new Error('程序安装尚未完成，请重新运行安装器。')
  }
  const directory = options.directory || privateConfigDirectory()
  const workspace = options.workspace || projectRoot
  const runtime = options.nodePath || process.execPath
  const command = options.execute || execute
  const spawnProcess = options.spawn || spawn
  const production = existsSync(join(workspace, 'release.json'))
  const helper = join(workspace, 'scripts/first-start-config.mjs')
  const npm =
    options.npmPath || join(dirname(runtime), 'node_modules/npm/bin/npm-cli.js')
  const loader = pathToFileURL(
    join(workspace, 'node_modules/tsx/dist/loader.mjs'),
  ).href
  let step = 0
  let release = () => {}
  const env = {
    ...macEnvironment(options.environment || process.env, runtime),
    CODER_CONFIG_DIR: directory,
  }

  /** 发布不含密钥的阶段状态。
   * @param index 当前阶段序号。
   * @param detail 当前操作说明。
   * @param status 运行、等待、失败或完成状态。
   */
  function progress(index, detail, status = 'running') {
    step = index

    writeFileSync(
      progressFile + '.next',
      JSON.stringify({ step, detail, status, directory }),
      { mode: 0o600 },
    )

    renameSync(progressFile + '.next', progressFile)

    options.onProgress?.({ step, detail, status, directory })
  }

  /** 安装 npm 依赖，并将 npm 的输出直接写入安装日志。
   * @param args npm 命令参数。
   */
  async function installDependencies(args) {
    const child = spawnProcess(runtime, [npm, ...args], {
      cwd: workspace,
      env,
      stdio: 'inherit',
    })

    await new Promise((resolveRun, rejectRun) => {
      child.once('error', rejectRun)

      child.once('exit', (code, signal) =>
        code === 0
          ? resolveRun()
          : rejectRun(
              new Error(
                'npm ci 安装运行依赖失败（' +
                  (signal ? '信号 ' + signal : '退出码 ' + code) +
                  '），请查看安装日志中的 npm 错误。',
              ),
            ),
      )
    })
  }

  /** 读取固定 helper 的 JSON 响应。
   * @param action 固定安装动作。
   * @param withLoader 是否启用依赖安装后的 TypeScript 加载器。
   * @param extra 固定动作的额外参数。
   */
  async function config(action, withLoader = false, extra = []) {
    const result = await command(
      runtime,
      [...(withLoader ? ['--import', loader] : []), helper, action, ...extra],
      { cwd: workspace, env },
    )

    return JSON.parse(result.stdout)
  }

  try {
    release = acquireMacInstallation(directory)

    progress(0, '检查 Node.js')

    if (!existsSync(npm)) {
      throw new Error('包内 npm 不完整，请重新解压交付包。')
    }

    const configuration = await config('initialize')

    Object.assign(env, configuration.environment)

    progress(
      2,
      production
        ? '检查正式包运行依赖（网页已预编译）'
        : '检查项目依赖，首次安装可能需要几分钟',
    )

    const stamp = join(workspace, 'node_modules/.coder-dependencies.sha256')
    const fingerprint =
      createHash('sha256')
        .update(readFileSync(join(workspace, 'package-lock.json')))
        .digest('hex') +
      ':' +
      process.platform +
      '/' +
      process.arch +
      '/' +
      process.versions.node +
      ':' +
      workspace

    if (
      !existsSync(stamp) ||
      readFileSync(stamp, 'utf8') !== fingerprint ||
      !existsSync(fileURLToPath(loader))
    ) {
      const archive = production && bundledDependencyArchive(workspace)

      if (archive) {
        progress(2, '解压包内运行依赖')

        await unpackBundledDependencies(workspace, archive, command)
      } else {
        await installDependencies([
          'ci',
          '--prefix',
          workspace,
          production ? '--omit=dev' : '--include=dev',
          '--no-audit',
          '--no-fund',
        ])
      }

      writeFileSync(stamp, fingerprint)
    } else {
      progress(2, '运行依赖已就绪，复用现有安装')
    }

    progress(3, '准备所选 CLI')

    await config('prepare-codex', true)

    if (options.verifyInstallation) {
      progress(3, '检查所选 CLI 能否正常运行')

      const result = await config('verify-clis', true, ['codex'])

      for (const [provider, version] of Object.entries(result.versions || {})) {
        progress(3, provider + '：' + version)
      }
    }

    progress(4, '启动电脑代理和网页服务')

    await (options.startServices || startMacServices)({
      ...options,
      workspace,
      directory,
      nodePath: runtime,
      environment: env,
    })

    progress(5, options.finishSetup ? '准备服务器启动配置' : '创建桌面快捷方式')

    if (options.finishSetup) {
      await options.finishSetup({ workspace, directory, runtime })
    } else {
      writeMacDesktopLauncher(
        workspace,
        options.desktop || join(homedir(), 'Desktop'),
      )
    }

    progress(
      6,
      options.finishSetup ? '服务器安装完成' : '安装完成，桌面快捷方式已创建',
      'completed',
    )
  } catch (error) {
    progress(step, error.message, 'failed')

    throw error
  } finally {
    release()
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    if (process.argv.includes('--services-only')) {
      await startMacServices()
    } else {
      await runMacSetup(process.argv[2])
    }
  } catch (error) {
    // 避免 Node 输出整行混淆源码，把前面的 npm 错误挤出日志窗口。
    console.error(error.message)

    process.exitCode = 1
  }
}
