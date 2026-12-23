import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { userInfo, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)

/** Quote a fixed path or service name as a single shell argument.
 * @param value Validated installation value.
 */
function quote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'"
}

/** Encode launchd values without interpreting paths as XML or shell commands.
 * @param value A plist string, number, boolean, array or dictionary.
 */
function plistValue(value) {
  const escape = (text) =>
    String(text)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&apos;')

  if (typeof value === 'boolean') {
    return value ? '<true/>' : '<false/>'
  }

  if (typeof value === 'number') {
    return '<integer>' + value + '</integer>'
  }

  if (typeof value === 'string') {
    return '<string>' + escape(value) + '</string>'
  }

  if (Array.isArray(value)) {
    return '<array>' + value.map(plistValue).join('') + '</array>'
  }

  return (
    '<dict>' +
    Object.entries(value)
      .map(([key, item]) => '<key>' + escape(key) + '</key>' + plistValue(item))
      .join('') +
    '</dict>'
  )
}

/** Describe a system job that runs only as the installation's ordinary owner.
 * @param options Installation, private configuration, runtime and optional test identity.
 */
export function macStartupDefinition(options) {
  const user = options.user || userInfo()

  if (
    !Number.isInteger(user.uid) ||
    user.uid <= 0 ||
    user.username === 'root'
  ) {
    throw new Error('请使用普通 macOS 用户配置自启动，代理不能以 root 运行。')
  }
  const workspace = resolve(options.workspace)
  const directory = resolve(options.directory)
  const nodePath = options.nodePath || process.execPath
  const codexHome = options.codexHome || join(directory, 'cli/codex')
  const hash = createHash('sha256').update(workspace).digest('hex').slice(0, 16)
  const label = 'local.coder.boot.' + user.uid + '.' + hash
  const logs = join(directory, 'logs')
  const definition = {
    Label: label,
    UserName: user.username,
    ProgramArguments: [
      nodePath,
      join(workspace, 'scripts/first-start-mac.mjs'),
      '--services-only',
    ],
    WorkingDirectory: workspace,
    EnvironmentVariables: {
      HOME: user.homedir,
      USER: user.username,
      LOGNAME: user.username,
      CODER_CONFIG_DIR: directory,
      CODER_CODEX_HOME: codexHome,
      PATH: [
        dirname(nodePath),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(user.homedir, '.local/bin'),
        '/usr/bin',
        '/bin',
        '/usr/sbin',
        '/sbin',
      ].join(':'),
    },
    RunAtLoad: true,
    KeepAlive: { SuccessfulExit: false },
    ThrottleInterval: 30,
    AbandonProcessGroup: true,
    StandardOutPath: join(logs, 'launchd-startup.log'),
    StandardErrorPath: join(logs, 'launchd-startup.log'),
    Umask: 63,
  }

  return {
    label,
    user,
    definition,
    file: join(
      options.launchDaemonsDirectory || '/Library/LaunchDaemons',
      label + '.plist',
    ),
    xml:
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0">' +
      plistValue(definition) +
      '</plist>\n',
  }
}

/** Check installation ownership before reading, replacing or removing a system job.
 * @param job Expected system job and ordinary owner.
 * @param command Native command executor, replaceable in isolated tests.
 * @param inspect File metadata reader, replaceable alongside native commands in tests.
 */
async function readOwnedJob(job, command, inspect = lstatSync) {
  if (!existsSync(job.file)) {
    return undefined
  }
  const stat = inspect(job.file)

  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (process.platform === 'darwin' && (stat.uid !== 0 || stat.mode & 0o022))
  ) {
    throw new Error('自启动配置权限不安全，未修改该文件。')
  }
  const result = await command(
    '/usr/bin/plutil',
    ['-convert', 'json', '-o', '-', job.file],
    { timeout: 10000 },
  )
  const value = JSON.parse(result.stdout)

  if (
    value.Label !== job.label ||
    value.UserName !== job.user.username ||
    value.WorkingDirectory !== job.definition.WorkingDirectory ||
    value.ProgramArguments?.length !== 3 ||
    value.ProgramArguments[1] !== job.definition.ProgramArguments[1] ||
    value.ProgramArguments[2] !== '--services-only'
  ) {
    throw new Error('同名自启动服务属于其他安装或用户，未修改。')
  }

  return value
}

/** Query the real system domain; a plist alone does not prove the job was loaded.
 * @param job Expected launchd label.
 * @param command Native command executor.
 */
async function loadedJob(job, command) {
  try {
    await command('/bin/launchctl', ['print', 'system/' + job.label], {
      timeout: 10000,
    })
    const disabled = await command(
      '/bin/launchctl',
      ['print-disabled', 'system'],
      { timeout: 10000 },
    )

    return !new RegExp(
      '"' + job.label.replaceAll('.', '\\.') + '"\\s*=>\\s*true',
    ).test(disabled.stdout)
  } catch (error) {
    if (
      new RegExp('could not find service|service not found', 'i').test(
        error.stderr || '',
      )
    ) {
      return false
    }

    throw new Error('无法读取系统自启动服务，请检查 launchctl 权限。')
  }
}

/** Configure a pre-login daemon through the native administrator prompt; never execute app code as root.
 * @param action Fixed status, enable, disable or uninstall operation.
 * @param options Installation paths and optional isolated system operations.
 */
export async function macStartup(action, options) {
  if (!['status', 'enable', 'disable', 'remove'].includes(action)) {
    throw new Error('不支持的自启动操作。')
  }
  const command = options.execute || execute
  const job = macStartupDefinition(options)
  const existing =
    action === 'status'
      ? undefined
      : await readOwnedJob(job, command, options.inspect)

  /** Read both persisted paths and the currently loaded system service. */
  async function status() {
    const value = await readOwnedJob(job, command, options.inspect)
    const loaded = value ? await loadedJob(job, command) : false

    return {
      supported: true,
      enabled: Boolean(
        loaded &&
        value?.ProgramArguments[0] === job.definition.ProgramArguments[0] &&
        value?.EnvironmentVariables?.CODER_CONFIG_DIR ===
          job.definition.EnvironmentVariables.CODER_CONFIG_DIR &&
        value?.EnvironmentVariables?.CODER_CODEX_HOME ===
          job.definition.EnvironmentVariables.CODER_CODEX_HOME,
      ),
      busy: false,
      mode: 'boot',
      message: '开机运行代理和网页；开启 FileVault 时须先解锁磁盘。',
      error: '',
    }
  }

  if (action === 'status') {
    return status()
  }

  if (!existing && action !== 'enable') {
    return status()
  }
  const consoleUser = await command('/usr/bin/stat', [
    '-f',
    '%Su',
    '/dev/console',
  ])

  if (consoleUser.stdout.trim() !== job.user.username) {
    throw new Error('请在 Mac 已登录的桌面配置自启动，以便确认系统管理员提示。')
  }
  const staging = mkdtempSync(join(tmpdir(), 'coder-launchd-'))

  try {
    const steps = ['set -eu']
    const service = quote('system/' + job.label)

    steps.push(
      'if /bin/launchctl print ' +
        service +
        ' >/dev/null 2>&1; then /bin/launchctl bootout ' +
        service +
        '; fi',
    )

    if (action === 'enable') {
      const file = join(staging, 'startup.plist')

      mkdirSync(dirname(job.definition.StandardOutPath), {
        recursive: true,
        mode: 0o700,
      })

      writeFileSync(job.definition.StandardOutPath, '', {
        flag: 'a',
        mode: 0o600,
      })

      writeFileSync(file, job.xml, { mode: 0o600 })

      steps.push(
        '/usr/bin/plutil -lint ' + quote(file),
        '/usr/bin/install -o root -g wheel -m 644 ' +
          quote(file) +
          ' ' +
          quote(job.file),
        '/bin/launchctl enable ' + service,
        '/bin/launchctl bootstrap system ' + quote(job.file),
      )
    } else {
      steps.push('/bin/rm -f ' + quote(job.file))
    }

    await command(
      '/usr/bin/osascript',
      [
        '-e',
        'on run argv\ndo shell script (item 1 of argv) with administrator privileges\nend run',
        steps.join('\n'),
      ],
      { timeout: 120000 },
    )
    const state = await status()

    if (state.enabled !== (action === 'enable')) {
      throw new Error('系统自启动状态未生效，请检查管理员确认和启动日志。')
    }

    return state
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2)

  /** Read fixed path arguments without evaluating user shell text.
   * @param name Supported path option.
   */
  function option(name) {
    const index = args.indexOf(name)

    if (index < 0 || !args[index + 1] || args[index + 1].startsWith('--')) {
      throw new Error('缺少自启动路径参数：' + name)
    }

    return args[index + 1]
  }

  try {
    if (process.platform !== 'darwin') {
      throw new Error('此入口仅适用于 macOS。')
    }

    console.log(
      JSON.stringify(
        await macStartup(args[0], {
          workspace: option('--workspace'),
          directory: option('--directory'),
          nodePath: option('--node'),
          codexHome: option('--codex-home'),
        }),
      ),
    )
  } catch (error) {
    console.error(error.message)

    process.exitCode = 1
  }
}
