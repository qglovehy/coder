import { execFile } from 'node:child_process'
import { controlDockerServices } from './docker-control.mjs'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { controlLinuxService } from './linux-service.mjs'
import {
  commandHasPath,
  ownedMacProcesses,
  parseMacProcesses,
  windowsEnvironment,
} from './uninstall-platform.mjs'

const execute = promisify(execFile)

/** 读取系统提供的精确创建时间，缺失或无效时不推断父子关系。
 * @param item Windows 系统进程快照项。
 */
function windowsProcessTime(item) {
  return typeof item?.CreationDate === 'string' &&
    new RegExp('^\\d+$').test(item.CreationDate)
    ? BigInt(item.CreationDate)
    : null
}

/** 从系统快照中选择本安装的 Node 服务及子进程，不使用端口或模糊目录前缀。
 * @param items 系统进程快照。
 * @param workspace 安装目录。
 * @param directory 私有配置目录，包含开机启动时复制的桌宠入口。
 */
export function ownedWindowsProcesses(items, workspace, directory) {
  const byId = new Map(items.map((item) => [item.ProcessId, item]))
  const entries = [
    'scripts/start-workspace-services.mjs',
    'scripts/first-start-mac.mjs',
    'scripts/installer-server.mjs',
    'scripts/start-release-web.mjs',
    'scripts/release-web.mjs',
    'apps/mobile/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
    'node_modules/@dcloudio/vite-plugin-uni/bin/uni.js',
    'apps/relay-server/src/main.mjs',
    'apps/relay-server/app/main.mjs',
    ...[
      'main',
      'deepseek/main',
      'grok/main',
      'claude/main',
      'claude/login',
      'gemini/main',
      'gemini/login',
      'api/main',
    ].flatMap((name) => [
      'apps/pc-agent/src/' + name + '.ts',
      'apps/pc-agent/app/' + name + '.mjs',
    ]),
  ].map((name) => join(workspace, name).toLowerCase())
  const petEntries = [
    join(workspace, 'scripts/desktop-pet/windows.ps1'),
    ...(directory ? [join(directory, 'desktop-pet/windows.ps1')] : []),
  ].map((file) => file.toLowerCase().replaceAll('/', '\\'))
  const selected = new Set(
    items
      .filter(
        (item) =>
          item.ProcessId !== process.pid &&
          !item.IsService &&
          item.ExecutablePath &&
          windowsProcessTime(item) !== null &&
          isWindowsEntry(item),
      )
      .map((item) => item.ProcessId),
  )

  /** Match fixed agent, web and desktop pet entry arguments.
   * @param item Windows process with a verified creation time.
   */
  function isWindowsEntry(item) {
    const name = item.Name?.toLowerCase()
    const command = (item.CommandLine || '').toLowerCase().replaceAll('/', '\\')

    if (name === 'node.exe') {
      return entries.some((entry) =>
        commandHasPath(command, entry.replaceAll('/', '\\')),
      )
    }

    if (name !== 'powershell.exe' && name !== 'pwsh.exe') {
      return false
    }

    const script = new RegExp(
      '\\s-file\\s+(?:"([^"]+)"|([^\\s"]+))(?=\\s|$)',
    ).exec(command)

    return petEntries.includes(script?.[1] || script?.[2])
  }
  let changed = true

  while (changed) {
    changed = false

    for (const item of items) {
      if (
        item.ProcessId === process.pid ||
        item.IsService ||
        !item.ExecutablePath ||
        !selected.has(item.ParentProcessId) ||
        selected.has(item.ProcessId)
      ) {
        continue
      }
      const parentTime = windowsProcessTime(byId.get(item.ParentProcessId))
      const childTime = windowsProcessTime(item)

      // 历史父 PID 可能已被新 CodeR 进程复用，子进程不能早于当前父进程。
      if (
        parentTime !== null &&
        childTime !== null &&
        childTime >= parentTime
      ) {
        selected.add(item.ProcessId)

        changed = true
      }
    }
  }

  return items.filter(
    (item) => selected.has(item.ProcessId) && item.ProcessId !== process.pid,
  )
}

/** 仅选择指定配置目录的独立桌宠窗口，不包含代理、终端或其他安装。
 * @param items 带创建时间的系统进程快照。
 * @param workspace 当前安装目录。
 * @param directory 待停用的旧配置目录。
 * @param platform 窗口所属平台。
 */
export function ownedDesktopPetProcesses(
  items,
  workspace,
  directory,
  platform,
) {
  if (!directory) {
    return []
  }

  if (platform === 'win32') {
    const normalize = (value) => value.toLowerCase().replaceAll('/', '\\')
    const scripts = [
      join(workspace, 'scripts/desktop-pet/windows.ps1'),
      join(directory, 'desktop-pet/windows.ps1'),
    ].map(normalize)

    return ownedWindowsProcesses(items, workspace, directory).filter((item) => {
      const command = normalize(item.CommandLine || '')
      const script = new RegExp(
        '\\s-file\\s+(?:"([^"]+)"|([^\\s"]+))(?=\\s|$)',
      ).exec(command)
      const config = new RegExp(
        '\\s-configdirectory\\s+(?:"([^"]+)"|([^\\s"]+))(?=\\s|$)',
      ).exec(command)

      return (
        scripts.includes(script?.[1] || script?.[2]) &&
        normalize(directory) === (config?.[1] || config?.[2])
      )
    })
  }

  return ownedMacProcesses(items, workspace, directory).filter(
    (item) =>
      new RegExp('(?:^|\\/)osascript\\s').test(item.command) &&
      new RegExp('\\s-l\\s+JavaScript\\s+-\\s').test(item.command) &&
      commandHasPath(item.command, directory) &&
      commandHasPath(
        item.command,
        workspace.replaceAll('\\', '/') + '/scripts/desktop-pet',
      ),
  )
}

/** 停止迁移前的桌宠并核实退出，供迁移和历史残留清理复用。
 * @param workspace 当前安装目录。
 * @param directories 迁移前的逻辑与实际配置目录。
 * @param options 可注入系统命令的测试选项。
 */
export async function stopDesktopPets(workspace, directories, options = {}) {
  const platform = options.platform || process.platform

  if (
    !['win32', 'darwin'].includes(platform) ||
    process.env.CODER_DOCKER === '1'
  ) {
    return
  }

  for (const directory of new Set(directories)) {
    await stopInstallationServices(workspace, {
      ...options,
      platform,
      directory,
      desktopPetsOnly: true,
    })
  }
}

/** 读取带启动时间的进程快照，权限不足时明确报错。
 * @param platform Windows 或 macOS。
 * @param run 可替换的系统命令执行器。
 */
async function processes(platform, run) {
  if (platform === 'win32') {
    const result = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference="Stop"; $services=@{}; Get-CimInstance Win32_Service | ForEach-Object { if($_.ProcessId -gt 0){ $services[[int]$_.ProcessId]=$true } }; ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process | Select-Object Name,ProcessId,ParentProcessId,ExecutablePath,@{Name="CreationDate";Expression={if($_.CreationDate){$_.CreationDate.ToUniversalTime().Ticks.ToString()}}},CommandLine,@{Name="IsService";Expression={$services.ContainsKey([int]$_.ProcessId)}}) -Compress',
      ],
      {
        windowsHide: true,
        maxBuffer: 16 * 1024 ** 2,
        env: windowsEnvironment(),
      },
    )

    return JSON.parse(result.stdout)
  }
  const result = await run(
    '/bin/ps',
    ['-ww', '-axo', 'pid=,ppid=,lstart=,command='],
    { maxBuffer: 16 * 1024 ** 2, env: { ...process.env, LC_ALL: 'C' } },
  )

  return parseMacProcesses(result.stdout)
}

/** 停止当前安装的 Windows 进程，每个 PID 与创建时间组合只发送一次停止命令。
 * @param targets 已核实归属的进程快照。
 * @param run 系统命令执行器。
 * @param stopped 已发送停止命令的进程标识。
 */
async function stopWindowsTargets(targets, run, stopped) {
  const pending = []

  for (const target of targets.toReversed()) {
    const identity = target.ProcessId + ':' + target.CreationDate

    if (stopped.has(identity)) {
      continue
    }

    stopped.add(identity)

    pending.push(target)
  }

  if (!pending.length) {
    return
  }

  const staging = mkdtempSync(join(tmpdir(), 'coder-stop-process-'))
  const targetsFile = join(staging, 'targets.json')
  const command = `$ErrorActionPreference='Stop'
$targets=ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($env:CODER_PROCESS_STOP_TARGETS, [Text.Encoding]::UTF8))
$handles=@{}
foreach($expected in $targets){
  $running=Get-Process -Id $expected.ProcessId -ErrorAction SilentlyContinue
  if($running){
    [void]$running.Handle
    $handles[[int]$expected.ProcessId]=$running
  }
}
$processes=@{}
Get-CimInstance Win32_Process | ForEach-Object {
  $pidKey=[int]$_.ProcessId
  if($handles.ContainsKey($pidKey)){ $processes[$pidKey]=$_ }
}
foreach($expected in $targets){
  $pidKey=[int]$expected.ProcessId
  $actual=$processes[$pidKey]
  if($actual -and $actual.CreationDate -and $actual.CreationDate.ToUniversalTime().Ticks.ToString() -eq $expected.CreationDate -and $actual.CommandLine -ceq $expected.CommandLine){
    Stop-Process -InputObject $handles[$pidKey] -Force -ErrorAction Stop
  }
}`

  try {
    writeFileSync(targetsFile, JSON.stringify(pending), { mode: 0o600 })

    await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
      {
        windowsHide: true,
        env: {
          ...windowsEnvironment(),
          CODER_PROCESS_STOP_TARGETS: targetsFile,
        },
      },
    )
  } finally {
    rmSync(targetsFile, { force: true })

    rmdirSync(staging)
  }
}

/** 停止本安装服务并复核退出，供重启、迁移和桌宠管理使用。
 * @param workspace 由独立启动器固定的安装目录。
 * @param options 可替换平台与系统命令，供隔离测试使用。
 */
export async function stopInstallationServices(workspace, options = {}) {
  if (process.env.CODER_DOCKER === '1') {
    await controlDockerServices('stop', workspace)

    return
  }
  const platform = options.platform || process.platform
  const run = options.execute || execute
  const kill = options.kill || process.kill

  if (!['win32', 'darwin', 'linux'].includes(platform)) {
    throw new Error('进程管理支持 Windows、macOS 和 Linux')
  }
  const select = options.desktopPetsOnly
    ? (items, workspace, directory) =>
        ownedDesktopPetProcesses(items, workspace, directory, platform)
    : platform === 'win32'
      ? ownedWindowsProcesses
      : ownedMacProcesses
  const snapshot = await processes(platform, run)
  const targets = select(snapshot, workspace, options.directory)

  if (
    options.requiredPid &&
    !targets.some(
      (item) => (item.ProcessId || item.pid) === options.requiredPid,
    )
  ) {
    let alive = true

    try {
      process.kill(options.requiredPid, 0)
    } catch (error) {
      if (error.code === 'ESRCH') {
        alive = false
      } else {
        throw error
      }
    }

    if (alive) {
      throw new Error('无法核实当前代理的系统进程归属或权限，未替换程序文件')
    }
  }

  if (platform === 'linux' && options.serviceUnit) {
    await controlLinuxService('stop', workspace, options.serviceUnit, {
      execute: run,
    })
  }

  const stopped = new Set()

  if (platform === 'win32') {
    await stopWindowsTargets(targets, run, stopped)
  } else {
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      const current = await processes(platform, run)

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

      await new Promise((ready) => setTimeout(ready, 300))
    }
  }

  for (let attempt = 0; attempt < 30; attempt++) {
    const remaining = select(
      await processes(platform, run),
      workspace,
      options.directory,
    )

    if (!remaining.length) {
      return
    }

    if (platform === 'win32') {
      // 桌宠可能在首轮停服时已发出重新启动请求，复核时处理它的最新实例。
      await stopWindowsTargets(remaining, run, stopped)
    }

    await new Promise((ready) => setTimeout(ready, 200))
  }

  throw new Error(
    options.desktopPetsOnly
      ? '旧桌宠尚未退出，未切换存储目录，请稍后重试'
      : 'CodeR 进程尚未退出，未替换文件，请关闭相关服务后重试',
  )
}
