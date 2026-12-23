import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { privateConfigDirectory, projectRoot } from '../config/local.mjs'
import { prepareUninstaller } from './uninstall.mjs'
import { readWebPort } from './web-port.mjs'

const execute = promisify(execFile)

/** 读取本次安装独立的公网端口；旧版仅本机安装不自动暴露公网。
 * @param directory 当前用户的私有配置目录。
 */
export function linuxWebConfiguration(directory = privateConfigDirectory()) {
  let value

  try {
    value = JSON.parse(
      readFileSync(join(directory, 'linux-server.json'), 'utf8'),
    )
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }

    throw error
  }

  if (
    !Number.isInteger(value.port) ||
    value.port < 1024 ||
    value.port > 65535
  ) {
    throw new Error('Linux 公网端口必须为 1024–65535')
  }

  return value
}

/** 复用属于当前安装的公网入口，入口运行在安装目录外，卸载期间仍能报告结果。
 * @param options 当前安装目录、运行时及可替换的启动边界。
 */
export async function ensureLinuxWeb(options = {}) {
  const directory = options.directory || privateConfigDirectory()
  const configuration = linuxWebConfiguration(directory)

  if (!configuration) {
    return
  }
  const workspace = options.workspace || projectRoot
  const recordFile = join(directory, 'logs/linux-web.json')
  let record

  try {
    record = JSON.parse(readFileSync(recordFile, 'utf8'))
    const result = await fetch(
      'http://127.0.0.1:' + configuration.port + '/__coder/gateway',
      {
        headers: { Authorization: 'Bearer ' + record.secret },
        signal: AbortSignal.timeout(2000),
      },
    )
    const state = await result.json()

    if (
      result.ok &&
      state.workspace === workspace &&
      state.directory === directory
    ) {
      return record
    }
  } catch {
    // 旧记录不能证明端口可复用，后续绑定冲突会明确失败，不结束端口上的进程。
  }
  const connection = JSON.parse(
    (
      await (options.execute || execute)(
        options.nodePath || process.execPath,
        [join(workspace, 'scripts/first-start-config.mjs'), 'connection'],
        {
          cwd: workspace,
          env: {
            ...(options.environment || process.env),
            CODER_CONFIG_DIR: directory,
          },
        },
      )
    ).stdout,
  )
  const webPort = readWebPort(workspace, directory)

  if ([webPort, connection.port].includes(configuration.port)) {
    throw new Error('公网入口端口不能与内部网页或代理端口重复')
  }
  const result = await (options.prepare || prepareUninstaller)(
    workspace,
    directory,
    {
      openBrowser: false,
      gateway: {
        port: configuration.port,
        webPort,
        agentPort: connection.port,
      },
      systemd: Boolean(process.env.CODER_SYSTEMD_UNIT || options.supervise),
    },
  )
  const value = { ...result, port: configuration.port, workspace, directory }

  mkdirSync(join(directory, 'logs'), { recursive: true, mode: 0o700 })

  writeFileSync(recordFile + '.next', JSON.stringify(value), { mode: 0o600 })

  renameSync(recordFile + '.next', recordFile)

  return value
}

/** 从已认证代理激活同源卸载页，不向浏览器暴露本机维护密钥。
 * @param directory 当前用户的私有配置目录。
 */
export async function openLinuxUninstaller(
  directory = privateConfigDirectory(),
) {
  const record = JSON.parse(
    readFileSync(join(directory, 'logs/linux-web.json'), 'utf8'),
  )
  const response = await fetch(
    'http://127.0.0.1:' + record.port + '/__coder/prepare-uninstall',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + record.secret },
      signal: AbortSignal.timeout(5000),
    },
  )

  if (!response.ok) {
    throw new Error('无法准备服务器卸载页面，请检查公网入口服务')
  }

  return response.json()
}
