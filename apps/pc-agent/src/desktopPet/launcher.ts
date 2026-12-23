import { execFile, spawn } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  projectRoot,
  privateConfigAnchor,
  privateConfigLocation,
} from '../../../../config/local.mjs'
import { stopDesktopPets } from '../../../../scripts/process-control.mjs'
import { launchWindowsDesktop } from '../services/DesktopLauncher'
import { readWebPort } from '../../../../scripts/web-port.mjs'
import { ensureReleaseWeb } from '../../../../scripts/start-release-web.mjs'
import { openWorkspaceTarget } from '../../../../scripts/desktop-mode.mjs'
import type { DesktopPetWorkbenchDestination } from './DesktopPet'

const execute = promisify(execFile)
const assets = join(projectRoot, 'scripts/desktop-pet')

/** 清理历史迁移目录的窗口，保留当前目录和其他安装的桌宠。
 * @param directory 当前桌宠使用的数据目录。
 * @param stop 可替换的旧窗口停止器。
 */
export function retirePreviousDesktopPets(
  directory: string,
  stop = stopDesktopPets,
) {
  const previous = privateConfigLocation(privateConfigAnchor())?.previous ?? []
  const identity = (path: string) => {
    const real = existsSync(path) ? realpathSync(path) : path

    return process.platform === 'win32' ? real.toLowerCase() : real
  }
  const current = identity(directory)

  const retired = previous.filter((path: string) => identity(path) !== current)

  if (retired.length) {
    return stop(projectRoot, retired)
  }
}

/** Start or reuse the local web service and open an authenticated workbench route.
 * @param destination Fixed destination selected in the pet menu.
 * @param connection Port and token of the primary agent.
 * @param directory Private config directory used to resolve this installation's web port.
 */
export async function openDesktopPetWorkbench(
  destination: DesktopPetWorkbenchDestination,
  connection: { port: number; token: string },
  directory: string,
) {
  if (existsSync(join(projectRoot, '.coder-install.lock'))) {
    throw new Error('CodeR 正在安装，请稍后重试')
  }

  if (existsSync(join(projectRoot, 'release.json'))) {
    await ensureReleaseWeb({ directory })
  } else if (process.platform === 'win32') {
    await execute(
      join(
        process.env.SystemRoot || 'C:/Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(projectRoot, 'scripts/start-mobile-chrome.ps1'),
        '-NodePath',
        process.execPath,
        '-ReuseExisting',
        '-NoBrowser',
        '-NoPause',
      ],
      { windowsHide: true, timeout: 150000 },
    )
  } else {
    await execute(
      process.execPath,
      [join(projectRoot, 'scripts/first-start-mac.mjs'), '--services-only'],
      {
        timeout: 180000,
      },
    )
  }

  const url = new URL('http://127.0.0.1:' + readWebPort(projectRoot, directory))
  const query = new URLSearchParams({ localSetup: JSON.stringify(connection) })

  if (destination !== 'workspace') {
    query.set('desktopPet', destination)
  }

  url.hash = '/pages/workspace/index?' + query.toString()

  try {
    if (process.platform === 'win32') {
      await launchWindowsDesktop('desktopPetWorkbench', url.href)
    } else {
      await openWorkspaceTarget(url.href, { directory })
    }
  } catch {
    throw new Error('无法打开本机 CodeR 工作台')
  }
}

/** Check that the installed native sprite can switch between the bundled poses. */
export function hasDesktopPetArtwork() {
  return [
    'xiaoma.png',
    'xiaoma-body.png',
    'xiaoma-left-arm.png',
    'xiaoma-right-arm.png',
  ].every((name) => existsSync(join(assets, name)))
}

/** Launch the bundled native window with the current user's desktop bootstrap.
 * @param directory private desktop pet configuration directory.
 */
export async function launchDesktopPet(directory: string) {
  if (process.platform === 'win32') {
    if (existsSync(join(projectRoot, '.coder-install.lock'))) {
      throw new Error('CodeR 正在安装，桌宠将在更新后恢复显示')
    }

    await launchWindowsDesktop('desktopPet')

    return
  }

  const uid = process.getuid?.()

  if (
    process.platform !== 'darwin' ||
    !uid ||
    statSync('/dev/console').uid !== uid
  ) {
    throw new Error('当前用户尚未登录系统桌面')
  }
  const manager = await execute('/bin/launchctl', ['managername'], {
    timeout: 3000,
  })

  closeSync(openSync(join(directory, 'desktop-pet.lock'), 'a', 0o600))
  const script = [
    'macos-motion.jxa',
    'macos-sprite.jxa',
    'macos-effects.jxa',
    'macos-face.jxa',
    'macos-accessories.jxa',
    'macos-menu.jxa',
    'macos.jxa',
  ]
    .map((file) => readFileSync(join(assets, file), 'utf8'))
    .join('\n')
  const options = [
    '/usr/bin/osascript',
    '-l',
    'JavaScript',
    '-',
    directory,
    assets,
  ]
  const args =
    manager.stdout.trim() === 'Aqua'
      ? options
      : ['/bin/launchctl', 'asuser', String(uid), ...options]
  const [command, ...parameters] = args
  const logs = join(directory, 'logs')

  mkdirSync(logs, { recursive: true, mode: 0o700 })
  const output = openSync(join(logs, 'desktop-pet.log'), 'a', 0o600)

  try {
    const child = spawn(command, parameters, {
      detached: true,
      stdio: ['pipe', output, output],
    })

    child.unref()

    child.stdin?.on('error', () => {})

    child.stdin?.end(script)

    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)

      child.once('error', reject)
    })
  } finally {
    closeSync(output)
  }
}
