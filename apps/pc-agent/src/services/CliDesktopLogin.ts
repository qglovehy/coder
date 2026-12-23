import { mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  privateConfigDirectory,
  projectRoot,
} from '../../../../config/local.mjs'
import { launchWindowsDesktop } from './DesktopLauncher'

const execute = promisify(execFile)
type DesktopLoginProvider = 'claude' | 'gemini'

/** 生成固定 CLI 登录脚本，路径按系统转义，内容不含密钥。
 * @param provider ?????? CLI?
 * @param platform 当前操作系统。
 * @param directory 私有配置目录。
 * @param workspace 当前源码或发布包根目录。
 * @param node 当前使用的 Node 程序。
 */
export function cliDesktopLoginScript(
  provider: DesktopLoginProvider,
  platform: string,
  directory: string,
  workspace = projectRoot,
  node = process.execPath,
) {
  const source = fileURLToPath(import.meta.url).endsWith('.' + 'ts')
  const paths = platform === 'win32' ? win32 : posix
  const target = paths.join(
    workspace,
    'apps/pc-agent',
    source ? 'src' : 'app',
    provider,
    'login.' + (source ? 'ts' : 'mjs'),
  )
  const loaderPath = paths
    .join(workspace, 'node_modules/tsx/dist/loader.mjs')
    .replaceAll('\\', '/')
  const loaderUrl = new URL('file:///')

  if (platform === 'win32' && loaderPath.startsWith('//')) {
    const [host, ...parts] = loaderPath.slice(2).split('/')

    loaderUrl.hostname = host

    loaderUrl.pathname = '/' + parts.join('/')
  } else {
    loaderUrl.pathname = (platform === 'win32' ? '/' : '') + loaderPath
  }

  const args = source
    ? [node, '--import', loaderUrl.href, target]
    : [node, target]

  if (platform === 'win32') {
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"

    return (
      "\uFEFF$ErrorActionPreference = 'Stop'\n$env:CODER_CONFIG_DIR = " +
      quote(directory) +
      '\n& ' +
      args.map(quote).join(' ') +
      '\nif ($LASTEXITCODE -ne 0) { Read-Host "登录未完成，按回车关闭" }\n'
    )
  }

  if (platform !== 'darwin') {
    throw new Error('CLI 桌面登录支持 Windows 和 macOS')
  }
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"

  return (
    '#!/bin/bash\nexport CODER_CONFIG_DIR=' +
    quote(directory) +
    '\n' +
    args.map(quote).join(' ') +
    '\n'
  )
}

/** 由用户点击后打开电脑终端，账号授权始终留在本机。
 * @param provider 要启动的官方 CLI。
 */
export async function openCliDesktopLogin(provider: DesktopLoginProvider) {
  const directory = privateConfigDirectory()
  const target = join(
    directory,
    'login-' + provider + (process.platform === 'win32' ? '.ps1' : '.command'),
  )

  mkdirSync(directory, { recursive: true, mode: 0o700 })

  writeFileSync(
    target,
    cliDesktopLoginScript(provider, process.platform, directory),
    {
      mode: 0o700,
    },
  )

  if (process.platform === 'win32') {
    await launchWindowsDesktop(
      provider === 'claude' ? 'claudeLogin' : 'geminiLogin',
    )
  } else if (process.platform === 'darwin') {
    chmodSync(target, 0o700)

    await execute('/usr/bin/open', ['-a', 'Terminal', target], {
      timeout: 15000,
    })
  } else {
    throw new Error('CLI 桌面登录支持 Windows 和 macOS')
  }
}
