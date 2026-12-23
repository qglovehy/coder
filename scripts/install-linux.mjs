import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { privateConfigDirectory, projectRoot } from '../config/local.mjs'
import { runLinuxSetup } from './first-start-linux.mjs'
import { readWebPort } from './web-port.mjs'
import { linuxWebConfiguration } from './linux-web.mjs'

const execute = promisify(execFile)
const providers = {
  deepcode: 'deepseek',
}

/** 沿用上次 CLI 选择，显式参数只修改对应 CLI，拒绝拼写错误及冲突参数。
 * @param args 本次终端安装参数。
 * @param directory 当前用户的私有配置目录。
 */
export function linuxInstallationArgs(args, directory) {
  let selection = {}

  try {
    selection = JSON.parse(
      readFileSync(join(directory, 'installation.json'), 'utf8'),
    )

    if (
      !selection ||
      typeof selection !== 'object' ||
      Array.isArray(selection)
    ) {
      throw new Error('invalid selection')
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error(
        '安装选项无法读取，请检查 ' + join(directory, 'installation.json'),
      )
    }
  }

  for (const arg of args) {
    const match = new RegExp('^--(with|without)-(deepcode)$').exec(arg)

    if (!match) {
      throw new Error('未知安装参数：' + arg)
    }
    const [, mode, provider] = match
    const opposite =
      '--' + (mode === 'with' ? 'without' : 'with') + '-' + provider

    if (args.includes(opposite)) {
      throw new Error('CLI 安装参数冲突：' + provider)
    }

    selection[providers[provider]] = mode === 'with'
  }

  return Object.entries(providers)
    .filter(([, key]) => selection[key] === false)
    .map(([provider]) => '--without-' + provider)
}

/** 在终端完成现有 Linux 安装流程，仅在真实完成后输出连接方式。
 * @param options 安装目录、参数及可替换命令，用于隔离测试。
 */
export async function installLinux(options = {}) {
  if ((options.platform || process.platform) !== 'linux') {
    throw new Error('此安装入口仅支持 Linux')
  }
  const workspace = options.workspace || projectRoot
  const directory = options.directory || privateConfigDirectory()
  const runtime = options.nodePath || process.execPath
  const environment = options.environment || process.env
  const log = options.log || console.log
  const args = linuxInstallationArgs(
    options.args || process.argv.slice(2),
    directory,
  )
  const setupDirectory = join(directory, 'setup')

  mkdirSync(setupDirectory, { recursive: true, mode: 0o700 })
  const session = mkdtempSync(join(setupDirectory, 'terminal-'))
  const progressFile = join(session, 'progress.json')

  if (!linuxWebConfiguration(directory)) {
    const { writeFileSync } = await import('node:fs')

    writeFileSync(
      join(directory, 'linux-server.json'),
      JSON.stringify({ port: 9006 }) + '\n',
      { flag: 'wx', mode: 0o600 },
    )
  }

  log('开始安装 CodeR…')

  await (options.setup || runLinuxSetup)(progressFile, {
    ...options,
    workspace,
    directory,
    nodePath: runtime,
    environment,
    args,
    onProgress: ({ step, detail, status }) => {
      log((status === 'running' ? '[' + (step + 1) + '/7] ' : '') + detail)
    },
  })
  const state = JSON.parse(readFileSync(progressFile, 'utf8'))

  if (state.status !== 'completed') {
    throw new Error('安装未完成：' + (state.detail || state.status))
  }
  const result = await (options.execute || execute)(
    runtime,
    [join(workspace, 'scripts/first-start-config.mjs'), 'connection'],
    { cwd: workspace, env: { ...environment, CODER_CONFIG_DIR: directory } },
  )
  const connection = JSON.parse(result.stdout)
  const webPort =
    linuxWebConfiguration(directory)?.port || readWebPort(workspace, directory)

  if (
    !Number.isInteger(connection.port) ||
    connection.port < 1 ||
    connection.port > 65535 ||
    typeof connection.token !== 'string' ||
    !connection.token ||
    new RegExp('[\\r\\n\\0]').test(connection.token)
  ) {
    throw new Error('服务已安装，但连接配置无效，请检查 agent.env。')
  }
  const server = (environment.SSH_CONNECTION || '')
    .trim()
    .split(new RegExp('\\s+'))[2]
  const username = options.username || userInfo().username
  const host =
    isIP(server || '') === 6 ? '[' + server + ']' : server || '服务器IP'

  log('安装完成，代理与网页服务已启动。')

  log('网页：http://' + host + ':' + webPort)

  log('连接地址：ws://' + host + ':' + connection.port)

  log('连接口令：' + connection.token)

  log('账号登录：进入网页设置，完成所需 CLI 的授权。')

  log('运行用户：' + username + '；配置目录：' + directory)

  log(
    '宝塔防火墙与云安全组需放行 TCP ' +
      webPort +
      '、' +
      connection.port +
      '。HTTP/WS 为明文连接。',
  )

  log('开机启动尚未启用；服务模板：' + join(directory, 'systemd/coder.service'))

  return { webPort, agentPort: connection.port, progressFile }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await installLinux()
  } catch (error) {
    console.error('安装失败：' + error.message)

    process.exitCode = 1
  }
}
