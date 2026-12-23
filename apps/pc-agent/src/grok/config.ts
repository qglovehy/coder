import { existsSync, statSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import { assertAcpDirectories } from '../acp/directories'
import type { AcpConfiguration } from '../acp/types'

/** 查找官方原生程序，不通过 shell 执行。
 * @param environment 继承的 PATH 和可选 GROK_BIN 绝对路径。
 */
export function grokBinary(environment: NodeJS.ProcessEnv) {
  const root = privateConfigDirectory(environment)
  const configuration = join(root, 'agent.grok.env')
  const saved = existsSync(configuration)
    ? parseEnv(readFileSync(configuration, 'utf8')).GROK_BIN?.trim()
    : ''
  const provided = environment.GROK_BIN?.trim()
  const managed =
    provided &&
    resolve(provided).startsWith(resolve(root, 'tools/cli-versions/grok') + sep)
  const explicit = managed ? saved || provided : provided || saved
  const directories = [
    ...(environment.PATH || environment.Path || '').split(
      process.platform === 'win32' ? ';' : ':',
    ),
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.grok', 'bin'),
  ]
  const candidates = explicit
    ? [explicit]
    : directories
        .filter(isAbsolute)
        .map((directory) =>
          join(directory, process.platform === 'win32' ? 'grok.exe' : 'grok'),
        )

  for (const candidate of candidates) {
    if (
      !isAbsolute(candidate) ||
      !existsSync(candidate) ||
      !statSync(candidate).isFile()
    ) {
      continue
    }

    if (new RegExp('\\.(cmd|bat|ps1)$', 'i').test(candidate)) {
      throw new Error('GROK_BIN 请指向官方 Grok 可执行程序')
    }

    return { binary: candidate, binaryArgs: [] as string[] }
  }

  throw new Error(
    '未找到 Grok，请从 https://x.ai/cli 安装或设置 GROK_BIN 的绝对路径',
  )
}

/** 隔离 Grok 的账号、历史和附件，保持现有连接口令。
 * @param environment 已加载的代理配置。
 * @param token 主代理的连接口令。
 * @param requireBinary 是否立即检查安装。
 */
export function grokConfiguration(
  environment: NodeJS.ProcessEnv,
  token: string,
  requireBinary = true,
): AcpConfiguration {
  const root = privateConfigDirectory(environment)
  const dataDirectory = environment.GROK_AGENT_HOME || join(root, 'agent/grok')
  const cliDirectory = environment.GROK_AGENT_CLI_HOME || join(root, 'cli/grok')
  const port = Number(environment.GROK_AGENT_PORT || 8795)

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('GROK_AGENT_PORT 必须是有效端口')
  }

  assertAcpDirectories(dataDirectory, cliDirectory, [
    join(homedir(), '.grok'),
    ...['codex', 'codex2', 'codex3', 'deepseek'].flatMap((provider) => [
      join(root, 'agent', provider),
      join(root, 'cli', provider),
    ]),
    ...[
      'CODEX_HOME',
      'CODER_CODEX_HOME',
      'CODER_DESKTOP_HOME',
      'DEEPCODE_AGENT_HOME',
      'DEEPCODE_AGENT_CLI_HOME',
    ]
      .map((key) => environment[key])
      .filter((path): path is string => Boolean(path)),
  ])

  return {
    port,
    token: environment.GROK_AGENT_TOKEN || token,
    dataDirectory,
    cliDirectory,
    ...(requireBinary
      ? grokBinary(environment)
      : { binary: '', binaryArgs: [] }),
    environment: {
      ...environment,
      HOME: cliDirectory,
      USERPROFILE: cliDirectory,
      GROK_HOME: join(cliDirectory, '.grok'),
      GROK_AUTH_PATH: join(cliDirectory, '.grok', 'auth.json'),
    },
  }
}
