import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import {
  privateConfigAnchor,
  privateConfigDirectory,
  privateConfigLocation,
  projectRoot,
} from '../../../../config/local.mjs'

const execute = promisify(execFile)

/** 在当前用户桌面处理指定操作，兼容后台会话 0，不允许任意命令。
 * @param kind 固定的配置目录、目录选择、浏览器登录或 CLI 终端登录操作。
 * @param url 已验证的网址或本地资源路径。
 */
export async function launchWindowsDesktop(
  kind:
    | 'configuration'
    | 'directoryPicker'
    | 'codexLogin'
    | 'claudeLogin'
    | 'geminiLogin'
    | 'knowledgeResource'
    | 'chatFileFolder'
    | 'chatFileSelect'
    | 'desktopPet'
    | 'desktopPetWorkbench',
  url = '',
) {
  const anchor = privateConfigAnchor()
  const directory = privateConfigDirectory()
  const previousDirectories = privateConfigLocation(anchor)?.previous ?? []
  const result = await execute(
    join(
      process.env.SystemRoot || 'C:/Windows',
      'System32/WindowsPowerShell/v1.0/powershell.exe',
    ),
    [
      '-NoProfile',
      '-STA',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(projectRoot, 'scripts/open-desktop-resource.ps1'),
      '-Kind',
      kind,
      '-ConfigDirectory',
      directory,
    ],
    {
      windowsHide: true,
      timeout: kind === 'directoryPicker' ? 310000 : 15000,
      env: {
        ...process.env,
        CODER_DESKTOP_URL: url,
        CODER_DESKTOP_ACTION_PREVIOUS: JSON.stringify([
          anchor,
          ...previousDirectories,
        ]),
      },
    },
  )

  if (kind === 'directoryPicker') {
    const selection = JSON.parse(
      result.stdout.replace(new RegExp('^\\uFEFF'), '').trim(),
    )

    if (selection.path !== null && typeof selection.path !== 'string') {
      throw new Error('电脑目录选择结果无效')
    }

    return selection.path as string | null
  }
}
