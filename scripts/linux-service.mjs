import { readFileSync, realpathSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
const execute = promisify(execFile)

/** 识别 CodeR 自己的用户服务，兼容尚未写入环境标记的旧模板。
 * @param environment 当前代理环境。
 * @param cgroup 当前代理所属的 Linux 控制组。
 */
export function linuxServiceUnit(environment = process.env, cgroup) {
  if (environment.CODER_SYSTEMD_UNIT) {
    if (environment.CODER_SYSTEMD_UNIT !== 'coder.service') {
      throw new Error('无法识别 CodeR 的 systemd 服务名称')
    }

    return 'coder.service'
  }

  const content = cgroup ?? readFileSync('/proc/self/cgroup', 'utf8')

  return new RegExp('\\/coder\\.service(?:\\/|\\s|$)', 'm').test(content)
    ? 'coder.service'
    : undefined
}

/** 复核用户服务的安装目录，防止重启影响另一份安装。
 * @param workspace 当前 CodeR 安装目录。
 * @param unit 已识别的 CodeR 用户服务名称。
 * @param run 系统命令执行器。
 */
async function verifyLinuxService(workspace, unit, run) {
  const result = await run(
    'systemctl',
    ['--user', 'show', unit, '--property=WorkingDirectory', '--value'],
    { timeout: 15000 },
  )

  if (
    !result.stdout.trim() ||
    realpathSync(result.stdout.trim()) !== realpathSync(workspace)
  ) {
    throw new Error('systemd 服务不属于当前 CodeR 安装，未停止或启动服务')
  }
}

/** 在独立定时单元中安排托管重启，给认证请求留出返回时间。
 * @param workspace 当前 CodeR 安装目录。
 * @param environment 当前代理的启动环境。
 * @param options 可替换的控制组快照和命令执行器。
 */
export async function scheduleLinuxAgentRestart(
  workspace,
  environment = process.env,
  options = {},
) {
  const unit = linuxServiceUnit(environment, options.cgroup)

  if (!unit) {
    return false
  }
  const run = options.execute || execute

  await verifyLinuxService(workspace, unit, run)

  await run(
    'systemd-run',
    [
      '--user',
      '--quiet',
      '--collect',
      '--unit=coder-restart-' + randomUUID(),
      '--on-active=1s',
      '--timer-property=AccuracySec=100ms',
      '--property=Type=exec',
      '--',
      'systemctl',
      '--user',
      'restart',
      unit,
    ],
    { timeout: 15000 },
  )

  return true
}

/** 核实服务安装路径后执行停止或恢复，避免控制其他项目的服务。
 * @param action 固定的 stop 或 start 操作。
 * @param workspace 当前安装目录。
 * @param unit 启动器记录的 CodeR 用户服务。
 * @param options 可替换的命令执行器。
 */
export async function controlLinuxService(
  action,
  workspace,
  unit,
  options = {},
) {
  if (!['stop', 'start'].includes(action) || unit !== 'coder.service') {
    throw new Error('Linux 服务操作无效')
  }
  const run = options.execute || execute

  await verifyLinuxService(workspace, unit, run)

  await run('systemctl', ['--user', action, unit], { timeout: 120000 })
}
