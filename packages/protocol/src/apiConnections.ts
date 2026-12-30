export const downloadableCliTypes = [
  'deepseek',
  'grok',
  'claude',
  'gemini',
] as const
export type DownloadableCliType = (typeof downloadableCliTypes)[number]
export const apiCliTypes = ['codex', ...downloadableCliTypes] as const
export const imagePromptCommand = new RegExp('^\\/生图(?=\\s|$)', 'u')
export type ApiCliType = (typeof apiCliTypes)[number]
export type LocalModelProtocol =
  'chat_completions' | 'responses' | 'messages' | 'generate_content'

export const localModelProtocols: Record<
  ApiCliType,
  readonly [LocalModelProtocol, ...LocalModelProtocol[]]
> = {
  codex: ['chat_completions', 'responses'],
  deepseek: ['chat_completions'],
  grok: ['chat_completions', 'responses', 'messages'],
  claude: ['messages'],
  gemini: ['generate_content'],
}
export const apiModelTypeRequiredMessage =
  '此 Key 返回多种模型类型，请在更多设置中选择模型类型后保存'
export type ApiProvider = `api-${string}`
export type BuiltinCliProvider =
  'codex' | 'codex2' | 'codex3' | 'deepseek' | DownloadableCliType
export type CliProvider = BuiltinCliProvider | ApiProvider

/** 判断是否需要通过设置下载对应程序。
 * @param value CLI 标识。
 */
export function isDownloadableCli(value: string): value is DownloadableCliType {
  return downloadableCliTypes.some((type) => type === value)
}

/** 判断共享 Codex 引擎的内置账号入口。
 * @param provider 接入标识，不包含自定义 API 接入。
 */
export function isCodexProvider(
  provider: unknown,
): provider is 'codex' | 'codex2' | 'codex3' {
  return provider === 'codex' || provider === 'codex2' || provider === 'codex3'
}

/** 校验接入模型类型，前后端共用同一组可选值。
 * @param value 未验证的模型类型。
 */
export function isApiCliType(value: unknown): value is ApiCliType {
  return typeof value === 'string' && apiCliTypes.includes(value as ApiCliType)
}

export interface ApiConnection {
  id: ApiProvider
  name: string
  type: ApiCliType
  baseUrl: string
  model: string
  /** 省略时为历史 API Key 接入；本地服务独立管理。 */
  kind?: 'local'
  localProtocol?: LocalModelProtocol
  /** 本地服务的上下文窗口；Ollama 请求同时设置 num_ctx。 */
  contextWindow?: number
  /** 自定义额度查询路径或同源完整 URL；省略时使用默认接口。 */
  usageUrl?: string
  keyConfigured: boolean
}

export interface ApiConnectionsSnapshot {
  revision: number
  connections: ApiConnection[]
}

/** 校验可持久化的独立接入标识，不接受任意目录或对象属性。
 * @param value 未验证的接入标识。
 */
export function isApiProvider(value: unknown): value is ApiProvider {
  return (
    typeof value === 'string' && new RegExp('^api-[a-f0-9]{32}$').test(value)
  )
}

/** 识别需要图片生成接口的模型，不指定服务商或默认地址。
 * @param model 用户配置或服务目录返回的模型名。
 */
export function isImageModel(model: unknown): boolean {
  if (typeof model !== 'string') {
    return false
  }
  const parts = model.split('/')

  return new RegExp('^(?:gpt-image-|dall-e-)', 'i').test(
    parts[parts.length - 1] || model,
  )
}
