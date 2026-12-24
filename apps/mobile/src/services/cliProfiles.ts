import { DEFAULT_MODEL, DEFAULT_EFFORT } from './modelSettings'
import {
  isApiProvider,
  isCodexProvider,
  type ApiConnection,
  type ApiCliType,
  type CliProvider,
} from '@coder/protocol/apiConnections'

export type { CliProvider } from '@coder/protocol/apiConnections'

/** 校验代理声明的 CLI 标识。
 * @param value 未验证的代理或持久化字段。
 */
export function isCliProvider(value: unknown): value is CliProvider {
  return (
    isCodexProvider(value) ||
    value === 'deepseek' ||
    value === 'grok' ||
    value === 'claude' ||
    value === 'gemini' ||
    isApiProvider(value)
  )
}

export interface CliProfile {
  modelId: string
  effort: string
  fast: boolean
}

/** 返回 CLI 的界面名称。
 * @param provider 当前选择的 CLI。
 */
export function cliLabel(provider: CliProvider) {
  if (isApiProvider(provider)) {
    return 'API 接入'
  }

  return {
    codex: 'Codex',
    codex2: 'Codex',
    codex3: 'Codex',
    deepseek: 'Deep Code',
    grok: 'Grok',
    claude: 'Claude',
    gemini: 'Gemini',
  }[provider]
}

/** 返回模型列表和会话共用的模型来源名称。
 * @param provider 模型所属接入。
 * @param connections 当前电脑返回的接入配置。
 */
export function cliConnectionLabel(
  provider: CliProvider,
  connections?: readonly Pick<ApiConnection, 'id' | 'name'>[],
) {
  return (
    connections?.find(({ id }) => id === provider)?.name || cliLabel(provider)
  )
}

/** 返回设置和 API 接入管理共用的工具名称。
 * @param provider CLI 程序标识。
 */
export function cliToolLabel(provider: ApiCliType) {
  return provider === 'grok' ? 'Grok' : cliLabel(provider) + ' CLI'
}

/** 返回 Codex 多账号的可访问身份名；界面文字使用徽标区分账号。
 * @param provider 当前选择的 CLI。
 */
export function cliAccountLabel(provider: CliProvider) {
  if (provider === 'codex2') {
    return 'Codex2'
  }

  if (provider === 'codex3') {
    return 'Codex3'
  }

  return cliLabel(provider)
}

/** 为内置首个 Codex 账号选择专属角标图标，通用品牌名保留给 API。
 * @param provider 已识别的执行接入。
 */
export function cliIcon(provider: CliProvider) {
  return provider === 'codex' ? 'codex1' : provider
}

/** 返回模型菜单、当前接入入口和回复共用的图标。
 * @param provider 接入标识。
 * @param connections 电脑返回的接入配置。
 * @param fallback 自定义接入配置缺失时的图标。
 */
export function cliConnectionIcon(
  provider: CliProvider,
  connections?: readonly Pick<ApiConnection, 'id' | 'type' | 'kind'>[],
  fallback?: () => string,
) {
  const connection = connections?.find(({ id }) => id === provider)

  if (connection) {
    return connection.kind === 'local' ? 'local-model' : connection.type
  }

  return isApiProvider(provider) ? (fallback?.() ?? 'link') : cliIcon(provider)
}

export const cliConnectionGroupNames = [
  'CLI 账号',
  'API 接入',
  '本地模型',
  '自定义接入',
] as const

/** 返回接入菜单与模型选择器共用的分组名称。
 * @param provider 模型所属接入。
 * @param connections 电脑返回的接入配置。
 */
export function cliConnectionGroup(
  provider: CliProvider,
  connections: readonly Pick<ApiConnection, 'id' | 'kind'>[],
) {
  if (!isApiProvider(provider)) {
    return 'CLI 账号'
  }

  const connection = connections.find(({ id }) => id === provider)

  return connection?.kind === 'local'
    ? '本地模型'
    : connection
      ? 'API 接入'
      : '自定义接入'
}

/** 创建 CLI 的独立模型默认值，连接地址和口令由电脑统一管理。
 * @param provider 配置所属的 CLI。
 */
export function defaultCliProfile(provider: CliProvider): CliProfile {
  return {
    modelId: isCodexProvider(provider) ? DEFAULT_MODEL : 'default',
    effort: !isCodexProvider(provider) ? '' : DEFAULT_EFFORT,
    fast: false,
  }
}

/** 校验 CLI 模型偏好，过滤存储中的损坏字段。
 * @param value 存储中的配置或当前活动配置。
 * @param provider 配置所属的 CLI。
 */
export function normalizeCliProfile(
  value: unknown,
  provider: CliProvider,
): CliProfile {
  const saved =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Partial<CliProfile>)
      : {}
  const defaults = defaultCliProfile(provider)

  return {
    modelId:
      typeof saved.modelId === 'string' && saved.modelId
        ? saved.modelId.slice(0, 200)
        : defaults.modelId,
    effort:
      typeof saved.effort === 'string' && saved.effort
        ? saved.effort.slice(0, 30)
        : defaults.effort,
    fast: saved.fast === true,
  }
}
