import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import { assertAcpDirectories } from '../acp/directories'
import type { AcpConfiguration } from '../acp/types'
import { directApiEnvironment } from '../api/environment'

export type DeepCodeConfiguration = AcpConfiguration

/** Resolve npm's JavaScript entry directly, including Windows global installs.
 * @param environment Inherited paths and optional DEEPCODE_BIN override.
 */
export function deepcodeBinary(environment: NodeJS.ProcessEnv) {
  const explicit = environment.DEEPCODE_BIN?.trim()
  const paths = (environment.PATH || environment.Path || '')
    .split(process.platform === 'win32' ? ';' : ':')
    .filter(isAbsolute)
  const roots = [...paths, join(homedir(), 'AppData', 'Roaming', 'npm')]
  const candidates = explicit
    ? [explicit]
    : roots.flatMap((root) => [
        join(root, 'node_modules/@vegamo/deepcode-cli/cli.js'),
        join(root, 'node_modules/@vegamo/deepcode-cli/dist/cli.js'),
        join(dirname(root), 'lib/node_modules/@vegamo/deepcode-cli/cli.js'),
        join(
          dirname(root),
          'lib/node_modules/@vegamo/deepcode-cli/dist/cli.js',
        ),
        join(root, 'deepcode'),
      ])

  for (const candidate of candidates) {
    if (
      !isAbsolute(candidate) ||
      !existsSync(candidate) ||
      !statSync(candidate).isFile()
    ) {
      continue
    }

    if (new RegExp('\\.(cmd|bat|ps1)$', 'i').test(candidate)) {
      throw new Error(
        'DEEPCODE_BIN 请指向 npm 包内的 cli.js，不能使用 Shell 脚本',
      )
    }

    return new RegExp('\\.[cm]?js$', 'i').test(candidate)
      ? { binary: process.execPath, binaryArgs: [candidate] }
      : { binary: candidate, binaryArgs: [] }
  }

  throw new Error('未安装 Deep Code，请在设置 → CLI 工具中下载')
}

/** Keep credentials and native conversation history inside dedicated private storage.
 * @param environment Loaded agent configuration and inherited environment.
 * @param token Shared phone authentication token.
 * @param requireBinary Whether startup must resolve an installed program.
 */
export function deepcodeConfiguration(
  environment: NodeJS.ProcessEnv,
  token: string,
  requireBinary = true,
): DeepCodeConfiguration {
  const root = privateConfigDirectory(environment)
  const port = Number(environment.DEEPCODE_AGENT_PORT || 8792)
  const dataDirectory =
    environment.DEEPCODE_AGENT_HOME || join(root, 'agent/deepseek')
  const cliDirectory =
    environment.DEEPCODE_AGENT_CLI_HOME || join(root, 'cli/deepseek')

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DEEPCODE_AGENT_PORT 必须是有效端口')
  }

  assertAcpDirectories(dataDirectory, cliDirectory, [
    ...['.deepcode', '.deepcode-plus', '.codex'].map((name) =>
      join(homedir(), name),
    ),
    ...['codex'].flatMap((provider) => [
      join(root, 'agent', provider),
      join(root, 'cli', provider),
    ]),
    ...['CODEX_HOME', 'CODER_CODEX_HOME', 'CODER_DESKTOP_HOME']
      .map((key) => environment[key])
      .filter((path): path is string => Boolean(path)),
  ])

  return {
    port,
    token: environment.DEEPCODE_AGENT_TOKEN || token,
    dataDirectory,
    cliDirectory,
    ...(requireBinary
      ? deepcodeBinary(environment)
      : { binary: '', binaryArgs: [] }),
    environment: {
      ...directApiEnvironment(environment),
      HOME: cliDirectory,
      USERPROFILE: cliDirectory,
      DEEPCODE_TELEMETRY_ENABLED: '0',
    },
  }
}

/** Read the dedicated CLI settings without hiding malformed configuration.
 * @param configuration Private CLI home and environment overrides.
 */
export function deepcodeSettings(configuration: DeepCodeConfiguration) {
  const file = join(configuration.cliDirectory, '.deepcode/settings.json')
  const settings = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : {}

  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Deep Code settings.json 必须是 JSON 对象')
  }

  if (
    settings.mcpServers !== undefined &&
    (!settings.mcpServers ||
      typeof settings.mcpServers !== 'object' ||
      Array.isArray(settings.mcpServers))
  ) {
    throw new Error('Deep Code mcpServers 必须是 JSON 对象')
  }

  return settings as Record<string, unknown> & {
    env?: Record<string, string>
    mcpServers?: Record<string, unknown>
  }
}

/** Resolve the exact account used by the CLI, without returning secrets to clients.
 * @param configuration Dedicated CLI settings and inherited environment.
 */
export function deepcodeAccount(configuration: DeepCodeConfiguration) {
  const settings = deepcodeSettings(configuration)

  return {
    key:
      configuration.environment.DEEPCODE_API_KEY || settings.env?.API_KEY || '',
    baseUrl:
      configuration.environment.DEEPCODE_BASE_URL ||
      settings.env?.BASE_URL ||
      'https://api.deepseek.com',
    model:
      configuration.environment.DEEPCODE_MODEL ||
      String(settings.model || settings.env?.MODEL || 'deepseek-flash'),
  }
}

/** Only query the official account endpoint; custom providers never receive this key.
 * @param baseUrl Configured CLI endpoint.
 */
export function officialDeepSeek(baseUrl: string) {
  return new RegExp('^https:\\/\\/api\\.deepseek\\.com(?:\\/v1)?\\/?$').test(
    baseUrl,
  )
}

/** Find the package entry under a verified npm installation root.
 * @param root Installed @vegamo/deepcode-cli directory.
 */
export function deepcodePackageEntry(root: string) {
  const metadata = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const entry =
    typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.deepcode
  const binary = typeof entry === 'string' ? resolve(root, entry) : ''

  if (
    !binary ||
    !(binary.startsWith(root + '/') || binary.startsWith(root + '\\')) ||
    !new RegExp('\\.[cm]?js$', 'i').test(binary) ||
    !existsSync(binary)
  ) {
    throw new Error('Deep Code 安装包入口无效，未修改配置')
  }

  return binary
}
