import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { parseEnv } from 'node:util'
import {
  followPrivateConfigPath,
  privateConfigDirectory,
} from '../../../../config/local.mjs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface ClaudeConfiguration {
  port: number
  token: string
  dataDirectory: string
  cliDirectory: string
  binary: string
  binaryArgs: string[]
  environment: NodeJS.ProcessEnv
}

/** Resolve a CLI executable without passing prompts through a shell.
 * @param environment Claude-specific configuration and the inherited PATH.
 */
export function claudeBinary(environment: NodeJS.ProcessEnv) {
  const config = join(privateConfigDirectory(environment), 'agent.claude.env')
  const explicit =
    environment.CLAUDE_BIN?.trim() ||
    (existsSync(config)
      ? parseEnv(readFileSync(config, 'utf8')).CLAUDE_BIN?.trim()
      : undefined)
  const directories = (environment.PATH || environment.Path || '').split(
    process.platform === 'win32' ? ';' : ':',
  )
  const candidates = explicit
    ? [followPrivateConfigPath(explicit, environment)]
    : [
        join(
          homedir(),
          '.local',
          'bin',
          process.platform === 'win32' ? 'claude.exe' : 'claude',
        ),
        ...directories.flatMap((directory) => [
          join(
            directory,
            process.platform === 'win32' ? 'claude.exe' : 'claude',
          ),
          join(
            directory,
            'node_modules',
            '@anthropic-ai',
            'claude-code',
            'bin',
            process.platform === 'win32' ? 'claude.exe' : 'claude',
          ),
          join(
            directory,
            'node_modules',
            '@anthropic-ai',
            'claude-code',
            'cli.js',
          ),
        ]),
      ]

  for (const candidate of candidates) {
    if (
      !isAbsolute(candidate) ||
      !existsSync(candidate) ||
      !statSync(candidate).isFile()
    ) {
      continue
    }

    if (new RegExp('\\.(cmd|bat|ps1)$', 'i').test(candidate)) {
      const native = join(
        dirname(candidate),
        'node_modules',
        '@anthropic-ai',
        'claude-code',
        'bin',
        'claude.exe',
      )

      if (existsSync(native)) {
        return { binary: native, binaryArgs: [] }
      }

      throw new Error(
        'CLAUDE_BIN 请指向 Claude 原生程序或 cli.js，不能直接启动 shell 包装脚本',
      )
    }

    return new RegExp('\\.[cm]?js$', 'i').test(candidate)
      ? { binary: process.execPath, binaryArgs: [candidate] }
      : { binary: candidate, binaryArgs: [] }
  }

  throw new Error(
    '未找到 Claude CLI，请安装 Claude Code 或设置 CLAUDE_BIN 的绝对路径',
  )
}

/** Resolve existing ancestors so symlinked directories cannot overlap Codex storage.
 * @param path Absolute path, including directories not created yet.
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

/** Test whether either directory contains the other.
 * @param first First storage directory.
 * @param second Second storage directory.
 */
function overlaps(first: string, second: string) {
  const left = canonicalPath(first)
  const right = canonicalPath(second)
  const key = (path: string) =>
    process.platform === 'win32' ? path.toLowerCase() : path
  const a = key(left)
  const b = key(right)

  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
}

/** Read isolated Claude settings; AGENT_* and CODEX_* never select its listener or data.
 * @param environment Process environment after loading .env.claude.local.
 * @param token Random fallback connection token.
 * @param requireBinary Whether to resolve the CLI before starting the status service.
 */
export function claudeConfiguration(
  environment: NodeJS.ProcessEnv,
  token: string,
  requireBinary = true,
): ClaudeConfiguration {
  const port = Number(environment.CLAUDE_AGENT_PORT || 8789)
  const dataDirectory =
    environment.CLAUDE_AGENT_HOME ||
    join(privateConfigDirectory(environment), 'agent', 'claude')
  const cliDirectory =
    environment.CLAUDE_AGENT_CONFIG_DIR ||
    join(privateConfigDirectory(environment), 'cli', 'claude')

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('CLAUDE_AGENT_PORT 必须是 1–65535 的有效端口')
  }

  if (!isAbsolute(dataDirectory) || !isAbsolute(cliDirectory)) {
    throw new Error('Claude 数据和 CLI 配置目录必须使用绝对路径')
  }

  const protectedDirectories = [
    join(homedir(), '.codex'),
    join(homedir(), '.coder-agent'),
    join(homedir(), '.claude'),
    environment.CODEX_HOME,
    environment.CODER_CODEX_HOME,
    environment.CODER_DESKTOP_HOME,
  ].filter((path): path is string => Boolean(path))

  if (
    overlaps(dataDirectory, cliDirectory) ||
    protectedDirectories.some(
      (path) => overlaps(dataDirectory, path) || overlaps(cliDirectory, path),
    )
  ) {
    throw new Error(
      'Claude 代理、CLI、桌面 Claude 和 Codex 数据目录必须相互独立且不能嵌套',
    )
  }

  return {
    port,
    token: environment.CLAUDE_AGENT_TOKEN || token,
    dataDirectory,
    cliDirectory,
    ...(requireBinary
      ? claudeBinary(environment)
      : { binary: '', binaryArgs: [] }),
    environment: { ...environment, CLAUDE_CONFIG_DIR: cliDirectory },
  }
}
