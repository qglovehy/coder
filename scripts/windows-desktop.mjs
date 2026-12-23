import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'

export const windowsDesktopLibraries = [
  'Microsoft.Web.WebView2.Core.dll',
  'Microsoft.Web.WebView2.WinForms.dll',
  'WebView2Loader.dll',
]
export const windowsDesktopDirectory = 'scripts/windows-desktop'
const executable = 'CodeR.Desktop.exe'
// 窗口程序在包中使用 .bin 后缀，启动时复制为 Windows 可执行文件。
export const windowsDesktopBinary = 'CodeR.Desktop.bin'

/** 按版本准备窗口程序缓存，避免运行中的窗口占用安装目录文件。
 * @param workspace 安装目录。
 * @param cache 用户自己的窗口程序缓存。
 */
function desktopHost(workspace, cache) {
  const source = join(workspace, windowsDesktopDirectory)
  const version = readFileSync(join(source, 'version.txt'), 'utf8').trim()

  if (!new RegExp('^[a-f0-9]{64}$').test(version)) {
    throw new Error('桌面窗口版本无效')
  }
  const target = join(cache, version)
  const program = join(target, executable)

  if (existsSync(program)) {
    return program
  }

  mkdirSync(cache, { recursive: true })
  const pending = mkdtempSync(join(cache, 'prepare-'))

  try {
    for (const file of windowsDesktopLibraries) {
      copyFileSync(join(source, file), join(pending, file))
    }

    copyFileSync(join(source, windowsDesktopBinary), join(pending, executable))

    try {
      renameSync(pending, target)
    } catch (error) {
      if (!existsSync(program)) {
        throw error
      }
    }

    return program
  } finally {
    rmSync(pending, { recursive: true, force: true })
  }
}

/** 启动正式版桌面窗口，通过管道交付连接地址。
 * @param url 启动页或工作台地址。
 * @param workspace 安装目录。
 * @param directory 私有配置目录。
 */
export async function openWindowsDesktop(url, workspace, directory) {
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const root = join(local, 'CodeR/Desktop')
  const file = desktopHost(workspace, join(root, 'Hosts'))
  const child = spawn(file, [join(directory, 'desktop-webview')], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  const written = finished(child.stdin)

  child.stdin.end(url)

  await Promise.all([once(child, 'spawn'), written])

  child.unref()

  return child
}
