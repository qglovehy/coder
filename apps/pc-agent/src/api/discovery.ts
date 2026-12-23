import {
  apiModelTypeRequiredMessage,
  apiCliTypes,
  isApiCliType,
  isImageModel,
  type ApiCliType,
} from '@coder/protocol/apiConnections'
import { directApiFetch } from './directFetch'

/** 按模型协议选择执行引擎；不支持的模型不伪装成可用 CLI。
 * @param model 服务商实际返回的模型名称。
 */
export function modelCliType(model: string): ApiCliType | undefined {
  const name = model.split('/').at(-1) || model

  if (isImageModel(name)) {
    return undefined
  }

  if (new RegExp('^(?:gpt-|codex|o[1-9](?:-|$))', 'i').test(name)) {
    return 'codex'
  }

  if (new RegExp('^deepseek(?:-|$)', 'i').test(name)) {
    return 'deepseek'
  }

  if (new RegExp('^grok(?:-|$)', 'i').test(name)) {
    return 'grok'
  }

  if (new RegExp('^claude(?:-|$)', 'i').test(name)) {
    return 'claude'
  }

  if (new RegExp('^gemini(?:-|$)', 'i').test(name)) {
    return 'gemini'
  }
}

/** 保留旧版手工配置的 Anthropic 兼容模型，避免新增类型后旧配置无法读取。
 * @param type 保存的接入类型。
 * @param modelType 从模型名识别的类型。
 */
export function matchesModelType(type: ApiCliType, modelType: ApiCliType) {
  return type === modelType
}

/** 只向用户已选定的服务商读取模型；不进行收费对话或遍历其他服务商。
 * @param input 名称、Key 及可选的高级设置。
 * @param request 可替换的 HTTP 请求，供隔离测试使用。
 * @param types 当前电脑可执行的模型类型。
 */
export async function discoverApiConnection(
  input: Record<string, unknown>,
  request = directApiFetch,
  types: readonly ApiCliType[] = apiCliTypes,
) {
  if (
    typeof input.apiKey !== 'string' ||
    !input.apiKey.trim() ||
    input.apiKey.length > 8192 ||
    new RegExp('\\s').test(input.apiKey.trim())
  ) {
    throw new Error('请填写有效的 API Key')
  }

  if (input.type && !isApiCliType(input.type)) {
    throw new Error('请选择有效的模型类型')
  }

  if (input.type && !types.includes(input.type as ApiCliType)) {
    throw new Error('请先在设置的 CLI 工具中下载对应程序')
  }

  const explicitModel =
    typeof input.model === 'string' ? input.model.trim() : ''
  const explicitModelType = explicitModel && modelCliType(explicitModel)

  if (
    input.type &&
    explicitModelType &&
    !matchesModelType(input.type as ApiCliType, explicitModelType)
  ) {
    throw new Error('模型名称与所选模型类型不一致，请检查更多设置')
  }

  const defaultBase =
    input.type === 'gemini' ? 'https://generativelanguage.googleapis.com' : ''

  if (!input.baseUrl && !defaultBase) {
    throw new Error('请填写 API 服务地址')
  }

  if (
    isApiCliType(input.type) &&
    explicitModel &&
    (input.baseUrl || input.type === 'gemini')
  ) {
    return {
      ...input,
      type: input.type,
      model: explicitModel,
      baseUrl: input.baseUrl || defaultBase,
    }
  }
  let base: URL

  try {
    base = new URL(
      typeof input.baseUrl === 'string' && input.baseUrl
        ? input.baseUrl
        : defaultBase,
    )
  } catch {
    throw new Error('服务地址无效')
  }

  if (
    !['https:', 'http:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
  ) {
    throw new Error('请使用不含密钥或查询参数的 HTTPS 服务地址')
  }
  const google =
    base.hostname === 'generativelanguage.googleapis.com' ||
    input.type === 'gemini'
  const service = base.href.replace(new RegExp('\\/$'), '')
  const versioned = new RegExp('\\/v1(?:beta)?$').test(service)
  const endpoint = google
    ? service + (versioned ? '' : '/v1beta') + '/models'
    : service.replace(new RegExp('\\/v1$'), '') + '/v1/models'
  let response: Response

  try {
    response = await request(endpoint, {
      headers:
        base.hostname === 'generativelanguage.googleapis.com'
          ? { 'x-goog-api-key': input.apiKey.trim() }
          : base.hostname === 'api.anthropic.com'
            ? {
                'x-api-key': input.apiKey.trim(),
                'anthropic-version': '2023-06-01',
              }
            : { Authorization: 'Bearer ' + input.apiKey.trim() },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
  } catch {
    throw new Error('无法读取可用模型，请检查网络或在更多设置中填写接入参数')
  }

  if (!response.ok) {
    throw new Error(
      response.status === 401 || response.status === 403
        ? 'Key 无效或无权读取模型，请检查授权'
        : '读取可用模型失败，请稍后重试或使用更多设置',
    )
  }
  let data: {
    data?: { id?: unknown }[]
    models?: { name?: unknown; supportedGenerationMethods?: unknown }[]
  }

  try {
    const reader = response.body?.getReader()
    let size = 0
    const chunks: Uint8Array[] = []

    if (!reader) {
      throw new Error('空响应')
    }

    try {
      while (true) {
        const { done, value } = await reader.read()

        if (done) {
          break
        }

        size += value.length

        if (size > 1024 * 1024) {
          await reader.cancel()

          throw new Error('响应过大')
        }

        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }

    data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('模型列表格式无效，请检查服务地址或使用更多设置')
  }
  const models =
    data && Array.isArray(data.data)
      ? data.data
          .map((value) =>
            value && typeof value === 'object' ? value.id : undefined,
          )
          .filter(
            (value): value is string =>
              typeof value === 'string' && value.length <= 200,
          )
      : google && Array.isArray(data?.models)
        ? data.models
            .filter(
              (entry) =>
                Array.isArray(entry?.supportedGenerationMethods) &&
                entry.supportedGenerationMethods.includes('generateContent') &&
                typeof entry.name === 'string' &&
                entry.name.length <= 200,
            )
            .map((entry) =>
              (entry.name as string).replace(new RegExp('^models\\/'), ''),
            )
        : []
  const executableModels = models.filter((value) => {
    const type = modelCliType(value)

    return type !== undefined && types.includes(type)
  })
  const families = new Set(executableModels.map(modelCliType))

  if (!input.type && !explicitModel && families.size > 1) {
    throw new Error(apiModelTypeRequiredMessage)
  }
  const model = explicitModel
    ? explicitModel
    : executableModels.find(
        (value) =>
          modelCliType(value) &&
          (!input.type || modelCliType(value) === input.type),
      )
  const type = input.type || (model && modelCliType(model))

  if (!model || !type || !isApiCliType(type) || !types.includes(type)) {
    throw new Error(
      '未识别到支持的模型，请在更多设置中选择模型类型并填写模型名称',
    )
  }

  return {
    ...input,
    type,
    model,
    baseUrl: base.href.replace(new RegExp('\\/$'), ''),
  }
}
