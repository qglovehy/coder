import { pathToFileURL } from 'node:url'
import { privateConfigDirectory, projectRoot } from '../config/local.mjs'
import { homedir } from 'node:os'
import {
  accessSync,
  constants,
  statSync,
  existsSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { openWindowsDesktop } from './windows-desktop.mjs'

const execute = promisify(execFile)

/** 使用操作系统打开已校验的网址或本机目录。
 * @param target 启动器生成的网址或限定的目录。
 */
export async function openDesktopTarget(target) {
  if (process.platform === 'win32') {
    await execute('rundll32.exe', ['url.dll,FileProtocolHandler', target], {
      windowsHide: true,
    })
  } else if (process.platform === 'darwin') {
    await execute('/usr/bin/open', [target], { timeout: 10000 })
  } else {
    throw new Error('服务器不支持打开桌面应用，请使用页面中的路径或链接。')
  }
}

/** 检查候选浏览器程序是否可用。
 * @param file 候选浏览器路径。
 */
function isBrowser(file) {
  try {
    accessSync(file, constants.X_OK)

    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** 列出当前系统的候选浏览器路径。
 * @param platform 目标操作系统。
 */
function browserPaths(platform) {
  return platform === 'darwin'
    ? ['Microsoft Edge', 'Google Chrome'].flatMap((name) =>
        ['/Applications', join(homedir(), 'Applications')].map(
          (root) => root + '/' + name + '.app/Contents/MacOS/' + name,
        ),
      )
    : platform === 'win32'
      ? [
          'Microsoft/Edge/Application/msedge.exe',
          'Google/Chrome/Application/chrome.exe',
        ].flatMap((file) =>
          [
            process.env.ProgramFiles,
            process.env['ProgramFiles(x86)'],
            process.env.LOCALAPPDATA,
          ]
            .filter(Boolean)
            .map((root) => join(root, file)),
        )
      : []
}

/** 根据系统支持和用户偏好读取或更新桌面模式。
 * @param directory 桌面模式偏好所在目录。
 * @param platform 目标操作系统。
 * @param enabled 是否启用该功能。
 * @param available 判断浏览器是否可用的函数。
 */
export function desktopMode(
  directory,
  platform,
  enabled,
  available = isBrowser,
) {
  const supported = platform === 'win32' || platform === 'darwin'
  const flag = join(directory, 'desktop-mode.flag')

  if (arguments.length >= 3) {
    if (!supported || typeof enabled !== 'boolean') {
      throw new Error('无法设置桌面模式')
    }

    const packagedWindows =
      platform === 'win32' &&
      existsSync(join(projectRoot, 'scripts/windows-desktop/version.txt'))

    if (
      enabled &&
      !packagedWindows &&
      !browserPaths(platform).some(available)
    ) {
      return { supported, enabled: existsSync(flag), browserMissing: true }
    }

    if (enabled && !existsSync(flag)) {
      writeFileSync(flag, '', { mode: 0o600, flag: 'ax' })
    } else if (!enabled) {
      rmSync(flag, { force: true })
    }
  }

  return { supported, enabled: supported && existsSync(flag) }
}

// Chromium expects logical screen coordinates. WPF reports DIPs and AppKit uses
// points measured from the bottom, so convert the Mac origin to the top left.
/** 读取系统显示区域并生成窗口启动选项。
 * @param platform 目标操作系统。
 * @param run 读取显示信息的命令执行器。
 */
export async function windowArguments(platform, run = promisify(execFile)) {
  const windows = platform === 'win32'

  if (!windows && platform !== 'darwin') {
    return []
  }

  const command = windows ? 'powershell.exe' : '/usr/bin/osascript'
  const args = windows
    ? [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName PresentationFramework; $a=[System.Windows.SystemParameters]::WorkArea; ConvertTo-Json -Compress -InputObject @($a.X,$a.Y,$a.Width,$a.Height)',
      ]
    : [
        '-l',
        'JavaScript',
        '-e',
        'ObjC.import("AppKit"); var s=$.NSScreen.screens.firstObject, a=s.visibleFrame; JSON.stringify([a.origin.x,s.frame.size.height-a.origin.y-a.size.height,a.size.width,a.size.height])',
      ]

  try {
    const { stdout } = await run(command, args, {
      windowsHide: true,
      timeout: 2500,
    })
    const [x, y, w, h] = JSON.parse(stdout)

    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
      return []
    }

    const width = Math.round(w * 0.72)
    const height = Math.round(h * 0.8)
    const left = Math.round(x + (w - width) / 2)
    const top = Math.round(y + (h - height) / 2)

    return [
      '--window-size=' + width + ',' + height,
      '--window-position=' + left + ',' + top,
    ]
  } catch (error) {
    console.warn(
      '无法读取屏幕可用区域，将使用浏览器默认窗口位置',
      error.code || error.name,
    )

    return []
  }
}

/** 生成独立浏览器配置目录的启动选项。
 * @param profile 独立窗口的配置目录。
 */
function profileArguments(profile) {
  return [
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
  ]
}

/** 尝试以独立窗口打开本地页面。
 * @param url 目标地址。
 * @param platform 目标操作系统。
 * @param launch 浏览器进程启动函数。
 * @param exists 判断候选浏览器是否存在的函数。
 * @param attempted 已经尝试的浏览器路径。
 * @param placement 生成初始窗口位置的函数。
 */
export async function openDesktopWindow(
  url,
  platform,
  launch = spawn,
  exists = isBrowser,
  attempted = new Set(),
  placement = windowArguments,
) {
  for (const file of browserPaths(platform)) {
    const browser = basename(file)

    if (attempted.has(browser) || !exists(file)) {
      continue
    }

    try {
      const args = ['--app=' + url, ...(await placement(platform))]

      // Keep startup flags independent of an already running system browser.
      const local =
        platform === 'darwin'
          ? join(homedir(), 'Library', 'Application Support')
          : process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
      const edge = browser === 'msedge.exe' || browser === 'Microsoft Edge'
      const profile = join(local, 'CodeR', 'Desktop', edge ? 'Edge' : 'Chrome')

      args.push(...profileArguments(profile))
      const child = launch(file, args, {
        detached: true,
        stdio: 'ignore',
      })

      await once(child, 'spawn')

      attempted.add(browser)

      child.unref()

      return true
    } catch (error) {
      console.warn('桌面窗口启动失败', error.code)
    }
  }

  return false
}

/** 按当前设置打开本机工作台。
 * @param url 启动页或工作台地址。
 * @param options 安装位置、私有目录和可替换的窗口启动函数。
 */
export async function openWorkspaceTarget(url, options = {}) {
  const {
    platform = process.platform,
    workspace = projectRoot,
    directory = privateConfigDirectory(),
    openTarget = openDesktopTarget,
    openWindowsWindow = openWindowsDesktop,
    openWindow = openDesktopWindow,
  } = options

  if (desktopMode(directory, platform).enabled) {
    if (platform === 'win32' && existsSync(join(workspace, 'release.json'))) {
      try {
        await openWindowsWindow(url, workspace, directory)

        return
      } catch (error) {
        console.warn('无法启动 CodeR 桌面窗口', error.code || error.name)
      }
    } else if (await openWindow(url, platform)) {
      return
    }
  }

  await openTarget(url)
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const directory = privateConfigDirectory()

  if (process.argv.includes('--open-workbench')) {
    const url = new URL(process.env.CODER_DESKTOP_URL)

    if (
      url.protocol !== 'http:' ||
      url.hostname !== '127.0.0.1' ||
      Number(url.port) < 9006 ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      !new RegExp(
        '^#/pages/workspace/index\\?localSetup=[^&]+(?:&desktopPet=(pending|settings|knowledge))?$',
      ).test(url.hash)
    ) {
      throw new Error('只能打开本机 CodeR 工作台。')
    }

    await openWorkspaceTarget(url.href, { directory })
  } else {
    const enabled = desktopMode(directory, process.platform).enabled

    console.log(enabled)

    if (enabled && process.argv.includes('--debug-window-args')) {
      for (const arg of await windowArguments(process.platform)) {
        console.log(arg)
      }

      for (const arg of profileArguments(
        join(directory, 'Desktop', 'DebugChrome'),
      )) {
        console.log(arg)
      }
    }
  }
}
