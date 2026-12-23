import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import {
  inside,
  samePath,
  verifyUninstallStaging,
  verifyTarget,
} from './uninstall-core.mjs'
import { macStartup } from './agent-startup-mac.mjs'

const execute = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))

/** 隔离 PowerShell 7 的模块搜索路径，让 Windows PowerShell 5 使用自己的系统模块。 */
export function windowsEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name.toUpperCase() !== 'PSMODULEPATH',
    ),
  )
}

/** 在用户确认后启动独立 Windows 工作进程，UAC 取消时不删除文件，网页继续显示结果。
 * @param keepConfig 是否保留私有配置。
 * @param update 向网页报告实际进度。
 * @param elevate 是否显示系统管理员确认，隔离测试使用普通权限。
 */
export async function runWindowsUninstall(keepConfig, update, elevate = true) {
  const resultFile = join(here, 'worker-' + randomUUID() + '.json')
  const arguments_ =
    '"' +
    join(here, 'uninstall-worker.mjs') +
    '" "' +
    join(here, 'plan.json') +
    '" ' +
    (keepConfig ? '1' : '0') +
    ' "' +
    resultFile +
    '"'
  const data = Buffer.from(
    JSON.stringify({
      executable: process.execPath,
      arguments: arguments_,
      directory: dirname(here),
    }),
    'utf8',
  ).toString('base64')
  const command = `$ErrorActionPreference='Stop'
$value=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}')) | ConvertFrom-Json
$worker=Start-Process -FilePath $value.executable -ArgumentList $value.arguments -WorkingDirectory $value.directory -WindowStyle Hidden -Wait -PassThru ${elevate ? '-Verb RunAs' : ''}
if($worker.ExitCode -ne 0){throw 'The uninstall worker did not complete.'}`
  const timer = setInterval(() => {
    try {
      const state = JSON.parse(readFileSync(resultFile + '.state', 'utf8'))

      update(state.status, state.detail)
    } catch {
      // 工作进程尚未写入第一个阶段，或正在原子替换状态文件。
    }
  }, 150)

  try {
    await execute(
      join(
        process.env.SystemRoot || 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoProfile',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, env: windowsEnvironment() },
    )
    const result = JSON.parse(readFileSync(resultFile, 'utf8'))

    if (!result.ok) {
      throw new Error(result.error)
    }
    const state = JSON.parse(readFileSync(resultFile + '.state', 'utf8'))

    update(state.status, state.detail)
  } catch (error) {
    if (existsSync(resultFile)) {
      throw error
    }

    throw new Error(
      '管理员确认未完成或卸载进程未能启动，安装目录尚未确认删除。请重试。',
    )
  } finally {
    clearInterval(timer)
  }
}

/** 生成不会被 Shell 解释的单个路径参数。
 * @param value 固定安装入口路径。
 */
export function shellQuote(value) {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'"
}

/** 解析 macOS ps 的固定列，保留进程启动时间用于防止 PID 复用。
 * @param text ps -axo pid,ppid,lstart,command 的输出。
 */
export function parseMacProcesses(text) {
  return text.split('\n').flatMap((line) => {
    const value = new RegExp('^\\s*(\\d+)\\s+(\\d+)\\s+(.{24})\\s+(.+)$').exec(
      line,
    )

    return value
      ? [
          {
            pid: Number(value[1]),
            parent: Number(value[2]),
            started: value[3],
            command: value[4],
          },
        ]
      : []
  })
}

/** 精确匹配安装路径的命令参数，拒绝相邻目录前缀与单纯的任意文本子串。
 * @param command 操作系统提供的命令行。
 * @param path 受控安装文件路径。
 */
export function commandHasPath(command, path) {
  const escaped = path.replace(new RegExp('[.*+?^${}()|[\\]\\\\]', 'g'), '\\$&')

  return new RegExp('(?:^|[\\s"\'])' + escaped + '(?=[\\s"\']|$)').test(command)
}

/** 找出安装服务与它们的后代进程，不使用端口号或 Node 名称推断归属。
 * @param processes 当前完整进程快照。
 * @param workspace 安装目录。
 * @param directory 可选的私有目录，只匹配本项目固定的登录脚本。
 */
export function ownedMacProcesses(processes, workspace, directory) {
  const entries = [
    'apps/pc-agent/src/main.ts',
    'apps/pc-agent/app/main.mjs',
    ...[
      'deepseek/main',
      'grok/main',
      'claude/main',
      'claude/login',
      'gemini/main',
      'gemini/login',
      'api/main',
    ].flatMap((entry) => [
      'apps/pc-agent/src/' + entry + '.ts',
      'apps/pc-agent/app/' + entry + '.mjs',
    ]),
    'apps/relay-server/src/main.ts',
    'apps/relay-server/app/main.mjs',
    'runtime/node-darwin-arm64/node',
    'runtime/node-darwin-x64/node',
    'runtime/node-linux-arm64/bin/node',
    'runtime/node-linux-x64/bin/node',
    'scripts/installer-server.mjs',
    'scripts/first-start-mac.mjs',
    'scripts/first-start-linux.mjs',
    'scripts/release-web.mjs',
    'scripts/start-release-web.mjs',
    'apps/mobile/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
    'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
  ].map((entry) => posix.join(workspace.replaceAll('\\', '/'), entry))
  const petAssets = posix.join(
    workspace.replaceAll('\\', '/'),
    'scripts/desktop-pet',
  )

  const owned = new Set(
    processes
      .filter((item) => {
        const command = item.command.trim()
        const executable = new RegExp('^(?:"([^"]+)"|(\\S+))').exec(command)
        const name = posix.basename(executable?.[1] || executable?.[2] || '')
        const node = name === 'node'
        const pet =
          name === 'osascript' &&
          new RegExp('\\s-l\\s+JavaScript\\s+-\\s').test(command) &&
          commandHasPath(command, petAssets)
        const bundled = entries
          .filter((entry) => entry.endsWith('/node'))
          .some(
            (entry) =>
              command.startsWith(entry + ' ') ||
              command.startsWith('"' + entry + '" '),
          )

        return (
          pet ||
          ((node ||
            bundled ||
            (directory &&
              ['bash', 'zsh', 'sh'].includes(
                posix.basename(executable?.[1] || executable?.[2] || ''),
              ))) &&
            entries.some((entry) => commandHasPath(command, entry)))
        )
      })
      .map((item) => item.pid),
  )
  let changed = true

  while (changed) {
    changed = false

    for (const item of processes) {
      if (owned.has(item.parent) && !owned.has(item.pid)) {
        owned.add(item.pid)

        changed = true
      }
    }
  }

  return processes.filter(
    (item) => owned.has(item.pid) && item.pid !== process.pid,
  )
}

/** 只移除由本安装目录生成的 Mac 桌面应用，保留同名其他应用。
 * @param workspace 当前安装目录。
 * @param desktop 当前用户的桌面目录。
 */
export function removeMacDesktopLauncher(workspace, desktop) {
  const app = join(desktop, 'CodeR.app')

  if (!existsSync(app) || lstatSync(app).isSymbolicLink()) {
    return
  }
  const launcher = join(app, 'Contents/MacOS/CodeR')
  const plist = join(app, 'Contents/Info.plist')

  if (
    existsSync(launcher) &&
    existsSync(plist) &&
    readFileSync(plist, 'utf8').includes(
      '<string>local.coder.launcher</string>',
    ) &&
    readFileSync(launcher, 'utf8').includes(
      'exec /bin/bash ' +
        shellQuote(join(workspace, 'Start-CodeR.command')) +
        ' --open',
    )
  ) {
    rmSync(app, { recursive: true })
  }
}

/** 检查其他 Mac 进程是否仍引用将被删除的共享配置，包括目录本身作为参数的情况。
 * @param processes 停止当前安装服务后的完整进程快照。
 * @param directory 当前私有配置目录。
 */
export function macConfigurationInUse(processes, directory) {
  return processes.some(
    (item) =>
      commandHasPath(item.command, directory) ||
      item.command.includes(directory + '/'),
  )
}

/** 拒绝系统容器、安装树内的挂载点和配置树内的挂载点，避免递归删除其他文件系统。
 * @param plan 当前卸载器生成的固定计划。
 * @param keepConfig 是否保留账号配置。
 * @param mountInfo Linux 挂载快照，测试时可提供隔离内容。
 */
export function verifyLinuxRemoval(
  plan,
  keepConfig,
  mountInfo = readFileSync('/proc/self/mountinfo', 'utf8'),
) {
  const targets = [
    plan.installation,
    ...(keepConfig ? plan.cliTools || [] : [plan.configuration]),
  ]
  const protectedPaths = [
    '/',
    '/bin',
    '/boot',
    '/dev',
    '/etc',
    '/home',
    '/opt',
    '/proc',
    '/root',
    '/run',
    '/srv',
    '/sys',
    '/tmp',
    '/usr',
    '/var',
    '/www',
    '/www/wwwroot',
  ]
  const mounts = mountInfo
    .split('\n')
    .filter(Boolean)
    .map((line) =>
      line
        .split(' ')[4]
        ?.replace(new RegExp('\\\\([0-7]{3})', 'g'), (_match, code) =>
          String.fromCharCode(parseInt(code, 8)),
        ),
    )

  for (const target of targets) {
    verifyTarget(target, plan.home)

    if (
      protectedPaths.some((path) => samePath(path, target.path)) ||
      mounts.some(
        (path) =>
          path && (samePath(target.path, path) || inside(target.path, path)),
      )
    ) {
      throw new Error(
        '拒绝删除系统目录或包含挂载点的目录，请先检查并移出挂载点。',
      )
    }
  }
}

/** 停止本安装的 Linux 用户服务和精确匹配的进程，独立网页卸载器持续提供结果。
 * @param plan 经过目录身份校验的固定卸载计划。
 * @param keepConfig 是否保留账号配置。
 * @param options 可替换的进程查询、信号及挂载快照，供隔离测试使用。
 */
export async function stopLinux(plan, keepConfig, options = {}) {
  const run = options.execute || execute
  const kill = options.kill || process.kill
  const checkRemoval = () =>
    verifyLinuxRemoval(plan, keepConfig, options.mountInfo)

  checkRemoval()
  const serviceFile = join(plan.home, '.config/systemd/user/coder.service')

  if (existsSync(serviceFile)) {
    if (lstatSync(serviceFile).isSymbolicLink()) {
      throw new Error('拒绝修改链接形式的 systemd 服务文件')
    }
    const result = await run(
      'systemctl',
      [
        '--user',
        'show',
        'coder.service',
        '--property=WorkingDirectory',
        '--value',
      ],
      { timeout: 15000 },
    )

    if (
      !result.stdout.trim() ||
      realpathSync(result.stdout.trim()) !==
        realpathSync(plan.installation.path)
    ) {
      throw new Error('systemd 服务不属于当前安装，未停止服务或删除文件')
    }

    await run('systemctl', ['--user', 'disable', '--now', 'coder.service'], {
      timeout: 120000,
    })
  }
  const list = async () =>
    parseMacProcesses(
      (
        await run('/bin/ps', ['-ww', '-axo', 'pid=,ppid=,lstart=,command='], {
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, LC_ALL: 'C' },
        })
      ).stdout,
    )
  const targets = ownedMacProcesses(
    await list(),
    plan.installation.path,
    plan.configuration.path,
  )

  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const current = await list()

    for (const target of targets.toReversed()) {
      if (
        current.some(
          (item) =>
            item.pid === target.pid &&
            item.started === target.started &&
            item.command === target.command,
        )
      ) {
        try {
          kill(target.pid, signal)
        } catch (error) {
          if (error.code !== 'ESRCH') {
            throw error
          }
        }
      }
    }

    if (
      !(await list()).some((item) =>
        targets.some(
          (target) =>
            target.pid === item.pid && target.started === item.started,
        ),
      )
    ) {
      break
    }

    await (
      options.wait || ((ms) => new Promise((ready) => setTimeout(ready, ms)))
    )(1000)
  }
  const remaining = await list()

  if (
    ownedMacProcesses(
      remaining,
      plan.installation.path,
      plan.configuration.path,
    ).length ||
    (!keepConfig && macConfigurationInUse(remaining, plan.configuration.path))
  ) {
    throw new Error('CodeR 服务或配置仍被使用，未删除安装目录')
  }

  checkRemoval()

  if (existsSync(serviceFile)) {
    rmSync(serviceFile)

    await run('systemctl', ['--user', 'daemon-reload'], { timeout: 15000 })
  }
}

/** 停止经过创建时间复核的 Mac 进程，等待退出后再次确认没有服务重启。
 * @param plan 本机固定卸载计划。
 * @param keepConfig 是否保留私有数据。
 */
async function stopMac(plan, keepConfig) {
  await macStartup('remove', {
    workspace: plan.installation.path,
    directory: plan.configuration.path,
  })

  const list = async () =>
    parseMacProcesses(
      (
        await execute(
          '/bin/ps',
          ['-ww', '-axo', 'pid=,ppid=,lstart=,command='],
          {
            maxBuffer: 8 * 1024 * 1024,
            env: { ...process.env, LC_ALL: 'C' },
          },
        )
      ).stdout,
    )
  const targets = ownedMacProcesses(
    await list(),
    plan.installation.path,
    plan.configuration.path,
  )

  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const current = await list()

    for (const target of targets.toReversed()) {
      if (
        current.some(
          (item) =>
            item.pid === target.pid &&
            item.started === target.started &&
            item.command === target.command,
        )
      ) {
        try {
          process.kill(target.pid, signal)
        } catch (error) {
          if (error.code !== 'ESRCH') {
            throw error
          }
        }
      }
    }

    for (let attempt = 0; attempt < 30; attempt++) {
      const remaining = await list()

      if (
        !remaining.some((item) =>
          targets.some(
            (target) =>
              item.pid === target.pid && item.started === target.started,
          ),
        )
      ) {
        break
      }

      await new Promise((ready) => setTimeout(ready, 100))
    }
  }
  const remaining = await list()

  if (
    ownedMacProcesses(
      remaining,
      plan.installation.path,
      plan.configuration.path,
    ).length ||
    remaining.some((item) =>
      targets.some(
        (target) => item.pid === target.pid && item.started === target.started,
      ),
    )
  ) {
    throw new Error('CodeR 进程尚未退出，未删除安装目录。')
  }

  if (
    (!keepConfig &&
      macConfigurationInUse(remaining, plan.configuration.path)) ||
    ['clis', 'cli-versions'].some((name) =>
      macConfigurationInUse(
        remaining,
        posix.join(plan.configuration.path, 'tools', name),
      ),
    )
  ) {
    throw new Error('.coder 仍被其他进程使用，请关闭对应程序后重试。')
  }

  removeMacDesktopLauncher(plan.installation.path, join(plan.home, 'Desktop'))
}

/** 清理当前安装的服务、启动项与快捷方式，Windows 权限不足时由系统显示管理员确认。
 * @param plan 本机固定卸载计划。
 * @param keepConfig 是否保留私有目录。
 */
export async function stopAndClean(plan, keepConfig) {
  if (process.platform === 'linux') {
    await stopLinux(plan, keepConfig)

    return
  }

  if (process.platform === 'darwin') {
    await stopMac(plan, keepConfig)

    return
  }

  if (process.platform !== 'win32') {
    throw new Error('卸载支持 Windows 和 macOS。')
  }
  const planFile = join(here, 'plan.json')
  const resultFile = join(here, 'windows-result.json')
  const powershell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  )

  await execute(
    powershell,
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(here, 'uninstall-windows.ps1'),
      '-Plan',
      planFile,
      '-Result',
      resultFile,
      '-KeepConfig',
      keepConfig ? '1' : '0',
    ],
    { windowsHide: true, maxBuffer: 1024 * 1024, env: windowsEnvironment() },
  )
  const result = JSON.parse(readFileSync(resultFile, 'utf8'))

  if (!result.ok) {
    throw new Error(result.error || '系统入口或服务尚未清理完成。')
  }
}

/** 本次卸载器退出后清理自身，不创建启动项或计划任务，也不在安装目录内留下运行文件。
 * @param staging 卸载器自己创建的临时目录。
 */
export function cleanUninstallStaging(staging) {
  const target = verifyUninstallStaging(staging)

  if (inside(target, process.cwd()) || samePath(target, process.cwd())) {
    throw new Error('卸载器工作目录必须位于临时目录之外。')
  }

  if (process.platform !== 'win32') {
    rmSync(target, { recursive: true, maxRetries: 20, retryDelay: 100 })

    return
  }
  const encodedPath = Buffer.from(target, 'utf8').toString('base64')
  const encodedParent = Buffer.from(realpathSync(tmpdir()), 'utf8').toString(
    'base64',
  )
  const command = `$ErrorActionPreference='Stop'
$target=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
$parent=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedParent}'))
$expected=[IO.Path]::GetFullPath((Join-Path $parent ([IO.Path]::GetFileName($target))))
if($target -ne $expected -or [IO.Path]::GetFileName($target) -notmatch '^coder-uninstall-[0-9a-f-]{36}$'){exit 1}
for($attempt=0;$attempt -lt 1200;$attempt++){
 $owner=Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue
 if(-not $owner -or $owner.Path -ne (Join-Path $target 'node.exe')){break}
 Start-Sleep -Milliseconds 100
}
for($attempt=0;$attempt -lt 300;$attempt++){
 try {
  if(Test-Path -LiteralPath $target){
   if((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){exit 1}
   Remove-Item -LiteralPath $target -Recurse -Force
  }
  exit 0
 } catch {Start-Sleep -Milliseconds 200}
}
exit 1`
  const powershell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  )
  const cleanup = join(target, 'cleanup.vbs')
  const invocation =
    '"' +
    powershell +
    '" -NoProfile -EncodedCommand ' +
    Buffer.from(command, 'utf16le').toString('base64')

  // WScript 通过系统进程创建独立的隐藏窗口，避免无控制台的 PowerShell 静默提前退出。
  writeFileSync(
    cleanup,
    'Set shell = CreateObject("WScript.Shell")\nWScript.Quit shell.Run("' +
      invocation.replaceAll('"', '""') +
      '", 0, True)\n',
    'utf8',
  )
  const child = spawn(
    join(process.env.SystemRoot || 'C:\\Windows', 'System32/wscript.exe'),
    ['//B', '//NoLogo', cleanup],
    {
      cwd: dirname(target),
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: windowsEnvironment(),
    },
  )

  child.on('error', (error) => {
    console.error('卸载临时文件自清理未能启动：' + error.message)
  })

  child.unref()
}
