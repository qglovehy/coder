import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { runMacSetup, startMacServices } from './first-start-mac.mjs'
import { linuxNpmPath } from './platform-runtime.mjs'
import { ensureLinuxWeb, linuxWebConfiguration } from './linux-web.mjs'
import { readWebPort, saveWebPort } from './web-port.mjs'
import { privateConfigDirectory, projectRoot } from '../config/local.mjs'

export { linuxNpmPath } from './platform-runtime.mjs'

/** 生成供应用内或手动启用的 systemd 配置，安装过程不修改系统服务。
 * @param options 安装路径、私有目录和当前 Node。
 */
export function writeLinuxService(options) {
  const { workspace, directory, runtime, codexHome } = options
  const quote = (value, expand = false) =>
    '"' +
    value
      .replaceAll('\\', '\\\\')
      .replaceAll('"', '\\"')
      .replaceAll('%', '%%')
      .replaceAll('$', () => (expand ? '$$' : '$')) +
    '"'

  if (
    [workspace, directory, runtime, codexHome].some(
      (value) => value && new RegExp('[\\r\\n\\0]').test(value),
    )
  ) {
    throw new Error('服务器路径包含不支持的控制字符')
  }

  const destination = join(directory, 'systemd')

  mkdirSync(destination, { recursive: true, mode: 0o700 })

  const path = join(destination, 'coder.service')

  writeFileSync(
    path,
    [
      '[Unit]',
      'Description=CodeR server',
      'After=network-online.target',
      'Wants=network-online.target',
      '',
      '[Service]',
      'Type=simple',
      'WorkingDirectory=' + quote(workspace),
      'Environment=' + quote('CODER_CONFIG_DIR=' + directory),
      ...(codexHome
        ? ['Environment=' + quote('CODER_CODEX_HOME=' + codexHome)]
        : []),
      'Environment=CODER_SYSTEMD_UNIT=coder.service',
      'ExecStart=' +
        [
          runtime,
          join(workspace, 'scripts/first-start-linux.mjs'),
          '--supervise',
        ]
          .map((value) => quote(value, true))
          .join(' '),
      'Restart=on-failure',
      'RestartSec=5',
      'TimeoutStopSec=30',
      'KillMode=control-group',
      'UMask=0077',
      '',
      '[Install]',
      'WantedBy=default.target',
      '',
    ].join('\n'),
    { mode: 0o600 },
  )

  return path
}

/** 启动 Linux 服务，网页只监听回环地址，供 SSH 转发或反向代理使用。
 * @param options 可替换的启动边界，供隔离测试使用。
 */
export async function startLinuxServices(options = {}) {
  const directory = options.directory || privateConfigDirectory()
  const workspace = options.workspace || projectRoot
  const publicWeb = linuxWebConfiguration(directory)

  if (publicWeb && readWebPort(workspace, directory) === publicWeb.port) {
    saveWebPort(
      publicWeb.port === 65535 ? 9007 : publicWeb.port + 1,
      workspace,
      directory,
    )
  }
  const settings = {
    ...options,
    environment: {
      ...(options.environment || process.env),
      ...(publicWeb ? { CODER_LINUX_PUBLIC: '1' } : {}),
    },
  }
  const state = await startMacServices({ ...settings, webHost: '127.0.0.1' })

  if (state.ready) {
    await ensureLinuxWeb(settings)
  }

  return state
}

/** 复用现有安装业务，不创建桌面入口或启用开机启动。
 * @param progressFile 网页轮询的进度文件。
 * @param options 安装路径及可替换系统操作。
 */
export function runLinuxSetup(progressFile, options = {}) {
  return runMacSetup(progressFile, {
    ...options,
    npmPath: options.npmPath || linuxNpmPath(options.nodePath),
    verifyInstallation: true,
    startServices: async (settings) => {
      const state = await (options.startServices || startLinuxServices)(
        settings,
      )

      if (!state?.ready) {
        throw new Error('服务器服务尚未就绪，安装未完成，请检查日志后重试')
      }

      return state
    },
    finishSetup: options.finishSetup || writeLinuxService,
  })
}

/** 将新启动的服务留在 systemd 控制组，任一服务退出时停止同组服务。
 * @param options 可替换的启动器、子进程和退出状态通知。
 */
export async function superviseLinuxServices(options = {}) {
  const children = new Set()
  const finish =
    options.onStop ||
    ((code) => {
      process.exitCode = code
    })
  let stopping = false

  /** 停止本次创建的服务，不接管或结束已有独立进程。
   * @param code 本次服务的退出状态。
   */
  function stop(code = 0) {
    if (stopping) {
      return
    }

    stopping = true

    process.off('SIGTERM', terminate)

    process.off('SIGINT', terminate)

    for (const child of children) {
      child.kill('SIGTERM')
    }

    finish(code)
  }

  /** 将系统停止请求转为正常关闭。 */
  function terminate() {
    stop(0)
  }

  process.once('SIGTERM', terminate)

  process.once('SIGINT', terminate)

  try {
    await (options.startServices || startLinuxServices)({
      supervise: true,
      spawn: (program, args, settings) => {
        const child = (options.spawn || spawn)(program, args, {
          ...settings,
          detached: false,
        })

        children.add(child)

        child.once('exit', () => {
          children.delete(child)

          stop(1)
        })

        child.once('error', () => stop(1))

        return child
      },
    })

    if (stopping || children.size !== 2) {
      throw new Error(
        '未能独立启动两个服务；如有已有 CodeR 进程，请停止后再启用 systemd。',
      )
    }

    return { stop }
  } catch (cause) {
    stop(1)

    throw cause
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    if (process.argv.includes('--services-only')) {
      await startLinuxServices()
    } else if (process.argv.includes('--supervise')) {
      await superviseLinuxServices()
    } else {
      await runLinuxSetup(process.argv[2])
    }
  } catch (cause) {
    console.error(cause.message)

    process.exitCode = 1
  }
}
