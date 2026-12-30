import type { RemoteModel } from '@coder/protocol/remote'
import type { StoredApiConnection } from './ApiConnectionStore'
import { directApiFetch } from './directFetch'
import { ollamaEndpoint, ollamaThinking } from './ollamaChat'

class ModelDirectoryUnsupported extends Error {}

/** 补充本地模型的推理档位，供会话和任务的模型选择器共用。
 * @param connection 已保存的本地接入配置。
 */
export async function readLocalModelCatalog(
  connection: StoredApiConnection,
): Promise<RemoteModel[]> {
  const { models } = await readLocalModels({ ...connection }).catch((error) => {
    if (!(error instanceof ModelDirectoryUnsupported)) {
      throw error
    }

    return { models: [] as string[] }
  })

  // Some services accept inference requests without publishing a model list.
  if (!models.includes(connection.model)) {
    models.unshift(connection.model)
  }
  const endpoint =
    connection.localProtocol === 'chat_completions'
      ? await ollamaEndpoint(connection.baseUrl, connection.apiKey)
      : undefined

  return Promise.all(
    models.map(async (id) => ({
      id,
      name: id,
      isDefault: id === connection.model,
      ...(endpoint
        ? await ollamaThinking(endpoint, connection.apiKey, id)
        : { efforts: [], defaultEffort: '' }),
    })),
  )
}

/** 读取用户指定的 OpenAI 兼容服务模型目录，不推理、不跟随重定向。
 * @param input 服务地址及可选密钥。
 * @param request 可替换的直连请求。
 */
export async function readLocalModels(
  input: Record<string, unknown>,
  request = directApiFetch,
) {
  let base: URL

  try {
    base = new URL(String(input.baseUrl || ''))
  } catch {
    throw new Error('请填写完整的本地模型服务地址')
  }

  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error('服务地址须为 HTTP 或 HTTPS，不能包含账号或查询参数')
  }
  const key = input.apiKey === undefined ? '' : input.apiKey

  if (
    typeof key !== 'string' ||
    key.length > 8192 ||
    new RegExp('\\s').test(key)
  ) {
    throw new Error('API Key 格式无效')
  }

  const gemini =
    input.localProtocol === 'generate_content' || input.type === 'gemini'
  const messages = input.localProtocol === 'messages'
  const path = base.pathname.replace(new RegExp('\\/+$'), '')

  base.pathname =
    path +
    (gemini && !new RegExp('\\/v1(?:beta)?$').test(path)
      ? '/v1beta'
      : messages && !path.endsWith('/v1')
        ? '/v1'
        : '') +
    '/models'

  try {
    const response = await request(base, {
      headers: {
        ...(messages || base.hostname === 'api.anthropic.com'
          ? { 'anthropic-version': '2023-06-01' }
          : {}),
        ...(key
          ? base.hostname === 'api.anthropic.com'
            ? { 'x-api-key': key }
            : base.hostname === 'generativelanguage.googleapis.com'
              ? { 'x-goog-api-key': key }
              : { Authorization: 'Bearer ' + key }
          : {}),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })

    if ([404, 405, 501].includes(response.status)) {
      throw new ModelDirectoryUnsupported(
        '读取模型失败（HTTP ' + response.status + '），可手动填写模型名称',
      )
    }

    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403
          ? '服务需要有效的 API Key'
          : '读取模型失败（HTTP ' + response.status + '）',
      )
    }
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0

    if (!reader) {
      throw new Error('服务未返回模型列表')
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

          throw new Error('模型列表超过大小限制')
        }

        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))

    const entries =
      gemini && Array.isArray(data?.models)
        ? data.models
            .filter(
              (item) =>
                typeof item?.name === 'string' &&
                Array.isArray(item.supportedGenerationMethods) &&
                item.supportedGenerationMethods.includes('generateContent'),
            )
            .map((item: { name: string }) => ({
              id: item.name.replace(new RegExp('^models\\/'), ''),
            }))
        : data?.data

    if (!Array.isArray(entries)) {
      throw new Error(
        '服务未返回所选协议的模型列表，请检查地址或手动填写模型名称',
      )
    }
    const models = [
      ...new Set<string>(
        entries
          .map((item: { id?: unknown }) => item?.id)
          .filter(
            (id: unknown): id is string =>
              typeof id === 'string' &&
              Boolean(id.trim()) &&
              id.length <= 200 &&
              !new RegExp('\\p{Cc}', 'u').test(id),
          ),
      ),
    ]

    if (!models.length) {
      throw new Error('服务暂无可用模型，请先在部署工具中加载模型')
    }

    return { models }
  } catch (error) {
    if (
      error instanceof Error &&
      new RegExp('^(服务|读取模型|模型列表)').test(error.message)
    ) {
      throw error
    }

    throw new Error('无法读取本地模型，请检查服务是否启动、地址和网络是否可达')
  }
}
