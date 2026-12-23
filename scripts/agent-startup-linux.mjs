import { execFile } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { writeLinuxService } from './first-start-linux.mjs'

const execute = promisify(execFile)
const unit = 'coder.service'

/** 查询或切换当前安装的开机启动。当前运行的服务保持在线。
 * @param action 固定的查询、启用或关闭操作。
 * @param options 当前安装路径、用户及可替换的系统边界。
 */
export async function linuxAgentStartup(action, options) {
  if (!['status', 'enable', 'disable'].includes(action)) {
    throw new Error('不支持的 Linux 自启动操作')
  }

  const run = options.execute || execute
  const uid = String(options.uid ?? process.getuid())
  const runtimeDirectory = '/run/user/' + uid
  const env = {
    ...process.env,
    LC_ALL: 'C',
    XDG_RUNTIME_DIR: runtimeDirectory,
  }

  delete env.DBUS_SESSION_BUS_ADDRESS
  const state = {
    supported: true,
    enabled: false,
    busy: false,
    mode: 'boot',
    message: '',
    error: '',
  }

  if (!(options.systemdAvailable ?? existsSync('/run/systemd/system'))) {
    return {
      ...state,
      supported: false,
      message: '当前 Linux 环境没有运行 systemd',
    }
  }

  /** 当前用户的 systemd 总线可用后，才读取或修改该用户的服务。 */
  function userBusAvailable() {
    return (
      options.userBusAvailable ??
      (existsSync(runtimeDirectory + '/bus') ||
        existsSync(runtimeDirectory + '/systemd/private'))
    )
  }

  /** 用当前用户启用 linger，无需提权或桌面交互。 */
  async function enableLinger() {
    try {
      await run('loginctl', ['--no-ask-password', 'enable-linger', uid], {
        timeout: 15000,
        env,
      })
    } catch (error) {
      throw new Error(
        '无法启用 systemd linger：' +
          String(error.stderr || error.message).trim(),
        { cause: error },
      )
    }
  }

  if (!userBusAvailable()) {
    if (action === 'status') {
      return {
        ...state,
        message: 'systemd 用户服务尚未运行，开启后由该用户托管',
      }
    }

    if (action === 'enable') {
      await enableLinger()

      for (let attempt = 0; attempt < 25 && !userBusAvailable(); attempt++) {
        await delay(200)
      }
    }

    if (!userBusAvailable()) {
      throw new Error('systemd 用户总线不可用')
    }
  }

  /** 查询或修改当前用户服务，始终使用非交互模式。
   * @param args systemctl 操作参数。
   */
  async function systemctl(args) {
    return (
      await run('systemctl', ['--user', '--no-ask-password', ...args], {
        timeout: 15000,
        env,
      })
    ).stdout.trim()
  }

  /** 核实当前安装拥有服务，避免覆盖同名服务或另一份安装。 */
  async function inspect() {
    const output = await systemctl([
      'show',
      '--property=LoadState,UnitFileState,FragmentPath,WorkingDirectory',
      unit,
    ]).catch((error) => {
      if (new RegExp('^LoadState=not-found$', 'm').test(error.stdout || '')) {
        return error.stdout
      }

      throw error
    })
    const fields = Object.fromEntries(
      output
        .split('\n')
        .map((line) => [
          line.slice(0, line.indexOf('=')),
          line.slice(line.indexOf('=') + 1),
        ]),
    )

    if (fields.LoadState === 'not-found') {
      return { present: false, enabled: false }
    }

    if (
      !fields.FragmentPath ||
      !fields.WorkingDirectory ||
      realpathSync(fields.WorkingDirectory) !== realpathSync(options.workspace)
    ) {
      throw new Error('同名 systemd 服务不属于当前 CodeR 安装')
    }
    const configLine = readFileSync(fields.FragmentPath, 'utf8')
      .split(new RegExp('\\r?\\n'))
      .find((line) => line.startsWith('Environment="CODER_CONFIG_DIR='))
    const expected =
      'Environment="CODER_CONFIG_DIR=' +
      options.directory
        .replaceAll('\\', '\\\\')
        .replaceAll('"', '\\"')
        .replaceAll('%', '%%') +
      '"'

    if (configLine !== expected) {
      throw new Error('systemd 服务使用了不同的 CodeR 配置目录')
    }

    return { present: true, enabled: fields.UnitFileState === 'enabled' }
  }

  /** 检查用户管理器能否在用户尚未登录时启动。 */
  async function lingerEnabled() {
    const result = await run(
      'loginctl',
      ['show-user', uid, '--property=Linger', '--value'],
      { timeout: 15000, env },
    )

    return result.stdout.trim() === 'yes'
  }

  const previous = await inspect()

  if (action === 'disable') {
    if (previous.present) {
      await systemctl(['disable', unit])
    }
  } else if (action === 'enable') {
    const linger = await lingerEnabled()

    if (!previous.enabled) {
      await systemctl([
        'enable',
        previous.present
          ? unit
          : (options.writeService || writeLinuxService)(options),
      ])
    }

    try {
      if (!linger) {
        await enableLinger()
      }

      if (!(await inspect()).enabled || !(await lingerEnabled())) {
        throw new Error('系统尚未确认用户服务和开机启动')
      }
    } catch (error) {
      if (!previous.enabled) {
        await systemctl(['disable', unit]).catch((rollback) => {
          throw new Error(
            '开机自启动未生效，且撤销服务启用失败：' + rollback.message,
            { cause: error },
          )
        })
      }

      throw new Error(
        '无法确认开机启动，请确认当前用户可启用 systemd linger：' +
          error.message,
        { cause: error },
      )
    }
  }

  const current = action === 'status' ? previous : await inspect()
  const enabled = current.enabled && (await lingerEnabled())

  return {
    ...state,
    enabled,
    message: enabled
      ? '已开启 · 无需登录，下次开机生效'
      : current.enabled
        ? '当前仅在用户登录后启动，开启可设置为开机启动'
        : '已关闭',
  }
}
