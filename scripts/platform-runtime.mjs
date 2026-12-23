import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 返回指定平台随包交付的依赖归档目录。
 * @param workspace CodeR 安装目录。
 * @param target 归档对应系统和架构。
 */
export function platformDependencyDirectory(workspace, target) {
  return join(
    workspace,
    target === 'win32-x64' ? 'runtime/node' : 'runtime/node-' + target,
  )
}

/** 识别 Codex Linux 和 macOS 压缩包内需要执行权限的程序。
 * @param name 解包根目录下以斜杠分隔的路径。
 */
export function bundledCodexExecutable(name) {
  return new RegExp(
    '^runtime\\/codex-(?:darwin|linux)-(?:arm64|x64)\\/(?:bin\\/[^/]+|codex-path\\/rg|codex-resources\\/voice\\/bin\\/[^/]+|codex\\/codex|path\\/rg)$',
  ).test(name)
}

/** 识别 Windows x64 Codex 随全量包交付的二进制文件。
 * @param name 交付目录下以斜杠分隔的相对路径。
 */
export function bundledWindowsCodexBinary(name) {
  const prefix = 'runtime/codex-win32-x64/'

  if (!name.startsWith(prefix)) {
    return false
  }
  const file = name.slice(prefix.length)

  return (
    [
      'bin/codex.exe',
      'bin/codex-code-mode-host.exe',
      'codex-path/rg.exe',
      'codex-resources/codex-command-runner.exe',
      'codex-resources/codex-windows-sandbox-setup.exe',
      'codex-resources/voice/bin/codex-voice-host.exe',
    ].includes(file) ||
    new RegExp('^codex-resources\\/voice\\/bin\\/[\\w.-]+\\.dll$').test(file)
  )
}

/** 识别 macOS 安装包中需要 Unix 执行权限的 Mihomo。
 * @param name 解包根目录下以斜杠分隔的路径。
 */
export function bundledProxyExecutable(name) {
  return new RegExp('^runtime\\/mihomo\\/darwin-(?:arm64|x64)\\/mihomo$').test(
    name,
  )
}

/** 获取各平台包内 Node 的固定位置。
 * @param workspace 安装目录。
 * @param platform 操作系统。
 * @param architecture CPU 架构。
 */
export function bundledNodePath(
  workspace,
  platform = process.platform,
  architecture = process.arch,
) {
  if (platform === 'win32') {
    return join(workspace, 'runtime/node/node.exe')
  }

  return join(
    workspace,
    'runtime/node-' + platform + '-' + architecture,
    platform === 'linux' ? 'bin/node' : 'node',
  )
}

/** 查找当前 Node 配套 npm，兼容官方包与发行版安装。
 * @param runtime 当前 Node 路径。
 * @param environment 安装进程环境。
 */
export function linuxNpmPath(
  runtime = process.execPath,
  environment = process.env,
) {
  const candidates = [
    join(dirname(runtime), '../lib/node_modules/npm/bin/npm-cli.js'),
    join(dirname(runtime), 'node_modules/npm/bin/npm-cli.js'),
    ...(environment.PATH || '')
      .split(':')
      .filter(Boolean)
      .map((directory) => join(directory, 'npm')),
  ]

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const path = realpathSync(candidate)

      if (new RegExp('[/\\\\]npm-cli\\.js$').test(path)) {
        return path
      }
    }
  }

  throw new Error(
    '未找到与 Node 配套的 npm，请安装完整 Node.js 24 或更新版本。',
  )
}
