import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { launchWindowsDesktop } from '../services/DesktopLauncher'

const execute = promisify(execFile)
let picking = false

const macPickerScript = `
/** 打开只接受单个文件夹的系统窗口，取消时返回空字符串。 */
function run() {
  ObjC.import('AppKit')
  const application = $.NSApplication.sharedApplication

  application.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
  const panel = $.NSOpenPanel.openPanel

  panel.title = '选择项目目录'
  panel.prompt = '选择目录'
  panel.canChooseDirectories = true
  panel.canChooseFiles = false
  panel.allowsMultipleSelection = false
  panel.canCreateDirectories = true
  panel.treatsFilePackagesAsDirectories = true
  panel.hidesOnDeactivate = false
  panel.level = $.NSModalPanelWindowLevel

  if (application.respondsToSelector('activate')) {
    void application.activate
  } else {
    application.activateIgnoringOtherApps(true)
  }

  // The request may come from a background process. Raise the panel even when
  // macOS does not grant application activation.
  void panel.orderFrontRegardless

  if (panel.runModal !== $.NSModalResponseOK) {
    return ''
  }

  return ObjC.unwrap(panel.URL.path)
}
`

/** 打开电脑系统目录窗口，取消时不创建项目；并发请求不能叠加窗口。
 * @param options 系统、原生命令与目录校验边界，测试时可替换。
 */
export async function selectNativeDirectory(
  options: {
    platform?: string
    command?: (
      file: string,
      args: string[],
      options: { timeout: number; maxBuffer: number },
    ) => Promise<{ stdout: string }>
    windows?: (kind: 'directoryPicker') => Promise<string | null | undefined>
    inspect?: (path: string) => Promise<{ isDirectory: () => boolean }>
  } = {},
) {
  if (picking) {
    throw new Error('目录选择窗口已打开，请先完成选择')
  }
  const platform = options.platform || process.platform
  const paths = platform === 'win32' ? win32 : posix

  if (platform === 'linux') {
    throw new Error('Linux 服务器请使用目录浏览')
  }

  if (platform !== 'win32' && platform !== 'darwin') {
    throw new Error('系统目录选择支持 Windows 和 macOS')
  }

  picking = true

  try {
    let selected: unknown

    if (platform === 'win32') {
      selected = await (options.windows || launchWindowsDesktop)(
        'directoryPicker',
      )
    } else {
      const result = await (options.command || execute)(
        '/usr/bin/osascript',
        ['-l', 'JavaScript', '-e', macPickerScript],
        { timeout: 310000, maxBuffer: 16384 },
      )

      selected = String(result.stdout).replace(new RegExp('\\r?\\n$'), '')
    }

    if (selected === null || selected === '') {
      return null
    }

    if (
      typeof selected !== 'string' ||
      !paths.isAbsolute(selected) ||
      selected.length > 2048 ||
      selected.includes('\0') ||
      !(await (options.inspect || stat)(selected)).isDirectory()
    ) {
      throw new Error('所选路径不是有效目录')
    }
    const path = paths.normalize(selected)

    return { path, name: (paths.basename(path) || path).slice(0, 100) }
  } catch (cause) {
    throw new Error(
      '无法选择电脑目录：' +
        (cause instanceof Error ? cause.message : '请确认已登录电脑桌面'),
    )
  } finally {
    picking = false
  }
}
