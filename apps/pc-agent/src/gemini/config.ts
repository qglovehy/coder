import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { parseEnv } from 'node:util'
import {
  followPrivateConfigPath,
  privateConfigDirectory,
} from '../../../../config/local.mjs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export type { AcpConfiguration as GeminiConfiguration } from '../acp/types'
import type { AcpConfiguration as GeminiConfiguration } from '../acp/types'

/** 查找 Gemini 的程序或 npm 入口，避免通过 shell 执行用户输入。
 * @param environment Gemini 配置及继承的 PATH。
 */
export function geminiBinary(environment: NodeJS.ProcessEnv) {
  const config = join(privateConfigDirectory(environment), 'agent.gemini.env')
  const explicit =
    environment.GEMINI_BIN?.trim() ||
    (existsSync(config)
      ? parseEnv(readFileSync(config, 'utf8')).GEMINI_BIN?.trim()
      : undefined)
  const directories = (environment.PATH || environment.Path || '').split(
    process.platform === 'win32' ? ';' : ':',
  )
  const candidates = explicit
    ? [followPrivateConfigPath(explicit, environment)]
    : directories
        .filter(isAbsolute)
        .flatMap((directory) => [
          ...geminiPackageEntries(join(directory, 'node_modules')),
          ...geminiPackageEntries(join(directory, '../lib/node_modules')),
          join(
            directory,
            process.platform === 'win32' ? 'gemini.exe' : 'gemini',
          ),
        ])

  for (let candidate of candidates) {
    if (
      !isAbsolute(candidate) ||
      !existsSync(candidate) ||
      !statSync(candidate).isFile()
    ) {
      continue
    }

    if (new RegExp('\\.(cmd|bat|ps1)$', 'i').test(candidate)) {
      candidate =
        geminiPackageEntries(join(dirname(candidate), 'node_modules')).find(
          existsSync,
        ) || ''

      if (!existsSync(candidate)) {
        throw new Error('GEMINI_BIN 请指向 Gemini 程序或 npm 包入口')
      }
    }

    return new RegExp('\\.[cm]?js$', 'i').test(candidate)
      ? { binary: process.execPath, binaryArgs: [candidate] }
      : { binary: candidate, binaryArgs: [] }
  }

  throw new Error(
    '未找到 Gemini CLI，请安装 @google/gemini-cli 或设置 GEMINI_BIN 的绝对路径',
  )
}

/** 支持当前 npm bundle 及旧版独立安装的入口。
 * @param directory 全局 node_modules 的绝对路径。
 */
function geminiPackageEntries(directory: string) {
  const root = join(directory, '@google/gemini-cli')

  return [join(root, 'bundle/gemini.js'), join(root, 'dist/index.js')]
}

/** 解析尚未创建的路径的真实父目录，检测符号链接重叠。
 * @param path 绝对目录路径。
 */
function canonicalPath(path: string): string {
  if (existsSync(path)) {
    return realpathSync(path)
  }

  const parent = dirname(path)

  return parent === path
    ? path
    : resolve(canonicalPath(parent), relative(parent, path))
}

/** 判断两个配置目录是否相同或互相嵌套。
 * @param first 第一个绝对目录。
 * @param second 第二个绝对目录。
 */
function overlaps(first: string, second: string) {
  const paths = [first, second].map((path) => {
    const canonical = canonicalPath(path)

    return process.platform === 'win32' ? canonical.toLowerCase() : canonical
  })

  return (
    paths[0] === paths[1] ||
    paths[0].startsWith(paths[1] + sep) ||
    paths[1].startsWith(paths[0] + sep)
  )
}

/** 读取 Gemini 独立端口和存储配置，不覆盖用户原有 CLI 目录。
 * @param environment 本地配置加载后的环境变量。
 * @param token 随机生成的备用连接口令。
 * @param requireBinary 是否在读取配置时验证 CLI，状态服务允许延后验证。
 */
export function geminiConfiguration(
  environment: NodeJS.ProcessEnv,
  token: string,
  requireBinary = true,
): GeminiConfiguration {
  const port = Number(environment.GEMINI_AGENT_PORT || 8790)
  const dataDirectory =
    environment.GEMINI_AGENT_HOME ||
    join(privateConfigDirectory(environment), 'agent', 'gemini')
  const cliDirectory =
    environment.GEMINI_AGENT_CLI_HOME ||
    join(privateConfigDirectory(environment), 'cli', 'gemini')

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('GEMINI_AGENT_PORT 必须是 1–65535 的有效端口')
  }

  if (!isAbsolute(dataDirectory) || !isAbsolute(cliDirectory)) {
    throw new Error('Gemini 数据和 CLI 配置目录必须使用绝对路径')
  }

  const protectedDirectories = [
    join(homedir(), '.gemini'),
    join(homedir(), '.codex'),
    join(homedir(), '.coder-agent'),
    join(homedir(), '.claude'),
    join(homedir(), '.coder-claude-agent'),
    join(homedir(), '.kimi'),
    join(homedir(), '.kimi-code'),
    join(homedir(), '.kimi-remote-matexts'),
    environment.CODEX_HOME,
    environment.CODER_CODEX_HOME,
    environment.CODER_DESKTOP_HOME,
    environment.CLAUDE_AGENT_HOME,
    environment.CLAUDE_AGENT_CONFIG_DIR,
    environment.KIMI_AGENT_HOME,
    environment.KIMI_AGENT_CLI_HOME,
    environment.KIMI_CODE_HOME,
    environment.KIMI_SHARE_DIR,
  ].filter((path): path is string => Boolean(path))

  if (
    overlaps(dataDirectory, cliDirectory) ||
    protectedDirectories.some(
      (path) => overlaps(dataDirectory, path) || overlaps(cliDirectory, path),
    )
  ) {
    throw new Error(
      'Gemini 代理、CLI 与已有 Gemini、Codex、Claude 目录必须独立且不能嵌套',
    )
  }

  return {
    port,
    token: environment.GEMINI_AGENT_TOKEN || token,
    dataDirectory,
    cliDirectory,
    ...(requireBinary
      ? geminiBinary(environment)
      : { binary: '', binaryArgs: [] }),
    environment: { ...environment, GEMINI_CLI_HOME: cliDirectory },
  }
}
