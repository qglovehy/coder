import type { ApiConnectionStore } from '../api/ApiConnectionStore'
import {
  isCodexProvider,
  isApiProvider,
  isImageModel,
} from '@coder/protocol/apiConnections'
import type { KnowledgeModel } from '@coder/protocol/personalKnowledge'
import type {
  RemoteModel,
  RemoteModelCatalogEntry,
} from '@coder/protocol/remote'
import { completeWithKnowledgeCodex } from './KnowledgeCodex'
import { executeAssistantCli } from './AssistantCli'
import type { CodexContinuation } from './CodexExec'
import { completeWithKnowledgeNative } from './KnowledgeNative'
import { searchOptimizationFormat } from './KnowledgeSearchOptimization'
import { directApiFetch } from '../api/directFetch'
import { chatChunks } from '../api/chatChunks'
import { miniMaxEfforts } from '../api/modelEfforts'
import { ollamaEndpoint, ollamaRequest } from '../api/ollamaChat'
import {
  alternativeModel,
  quotaExhausted,
} from '../../../../packages/feature-catalog/src/automation'
import {
  reviewAssistantDirection,
  reviewAssistantResult,
  type AssistantDirection,
  type AssistantReview,
} from './AssistantReview'

const codexModelId = new RegExp('^cli:(codex[23]?):([^\\p{Cc}]{1,200})$', 'u')

/** 只用可用的 Codex 替补，优先留在能继续原会话的账号。
 * @param id 额度已用完的模型标识。
 * @param choices 已核对可用的模型。
 * @param tried 本次已经失败的账号和模型。
 */
export function assistantFallbackModel(
  id: string,
  choices: { id: string; provider: string; model: string; effort?: string }[],
  tried: Set<string>,
) {
  const current = codexModelId.exec(id)

  if (!current) {
    return undefined
  }
  const target = { provider: current[1], model: current[2] }

  tried.add(target.provider + ':' + target.model)
  const available = choices.filter(({ provider }) => isCodexProvider(provider))

  return (
    alternativeModel(
      target,
      available.filter(({ provider }) => provider === target.provider),
      tried,
    ) ?? alternativeModel(target, available, tried)
  )
}

export class KnowledgeModelOutputLimitError extends Error {}
export class KnowledgeModelEmptyOutputError extends Error {}
export class ModelRequestInterruptedError extends Error {}

/** Restrict automatic knowledge processing to services on this computer.
 * @param hostname Normalized model service hostname.
 */
function localModelHost(hostname: string) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
}

/** 仅拼接正文，收到明确的结束原因后才交给原有的响应校验。
 * @param response 聊天接口的流式响应。
 */
async function readChatCompletion(response: Response) {
  let content = ''

  for await (const chunk of chatChunks(response)) {
    if (
      chunk.error ||
      chunk.status === 'failed' ||
      (chunk.base_resp &&
        (chunk.base_resp as { status_code?: number }).status_code)
    ) {
      return chunk
    }
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
    const text = choice?.delta?.content

    if (text != null && typeof text !== 'string') {
      throw new Error('模型正文格式错误')
    }

    content += text ?? ''
    const reason = choice?.finish_reason

    if (reason) {
      if (reason !== 'stop' && reason !== 'length') {
        return { status: 'failed' }
      }

      return { choices: [{ message: { content }, finish_reason: reason }] }
    }
  }
  throw new ModelRequestInterruptedError('模型响应中断，未收到完整的工具代码')
}

export class KnowledgeModelContextError extends Error {
  /** 提示用户缩短内容或更换上下文更大的模型。 */
  constructor() {
    super('模型上下文不足，请缩短智能体提示词或切换更大上下文的模型')
  }
}

/** 仅识别明确的长度错误，不记录服务商回传的原文。
 * @param detail 模型服务错误代码或描述。
 */
function contextExceeded(detail: string) {
  return new RegExp(
    'context_length_exceeded|maximum context length|exceeds? (?:the )?(?:available )?context (?:window|length)|prompt (?:is )?too long|input (?:is )?too long|上下文(?:长度)?(?:超|不足)',
    'i',
  ).test(detail)
}

/** 仅读取错误响应的前 4 KB，兼容分块返回的错误代码。
 * @param response 模型服务返回的非成功响应。
 */
async function rejectedForLength(response: Response) {
  const reader = response.body?.getReader()

  try {
    if (response.status === 413) {
      return true
    }

    if (!reader || ![400, 422].includes(response.status)) {
      return false
    }

    const decoder = new TextDecoder()
    let remaining = 4096
    let detail = ''

    while (remaining > 0) {
      const chunk = await reader.read().catch(() => undefined)

      if (!chunk || chunk.done) {
        break
      }

      detail += decoder.decode(chunk.value.subarray(0, remaining), {
        stream: true,
      })

      remaining -= chunk.value.byteLength

      if (contextExceeded(detail)) {
        return true
      }
    }

    return false
  } finally {
    void reader?.cancel().catch(() => {})
  }
}

/** Expose the Codex accounts and API connections used for text analysis. */
export class KnowledgeModels {
  private codex: KnowledgeModel[] = []
  private apiModels = new Map<string, RemoteModel[]>()
  private available: RemoteModelCatalogEntry[] = []
  /** 自动接力只使用已登录的 Codex 账号和已配置本地模型，跳过计费 API。 */
  alternatives() {
    const locals = new Set(
      this.store
        .list()
        .connections.filter((entry) => entry.kind === 'local')
        .map((entry) => entry.id),
    )

    return this.available.flatMap(
      ({ provider, models, dormant, error, authentication }) => {
        if (
          dormant ||
          error ||
          (authentication && authentication !== 'authenticated') ||
          (!isCodexProvider(provider) &&
            !(isApiProvider(provider) && locals.has(provider)))
        ) {
          return []
        }

        return models
          .filter((entry) => !isImageModel(entry.id))
          .map((entry) => ({
            provider,
            model: entry.id,
            effort: entry.efforts.includes(entry.defaultEffort)
              ? entry.defaultEffort
              : entry.efforts[0],
            id:
              (isApiProvider(provider) ? '' : 'cli:') +
              provider +
              ':' +
              entry.id,
          }))
      },
    )
  }
  private loading?: Promise<KnowledgeModel[]>

  /** Reuse the computer agent's existing API connections.
   * @param store Private API connection configuration.
   * @param completeCodex Isolated Codex text runner, replaceable in tests.
   * @param completeNative Isolated text runner for other logged-in CLI accounts.
   * @param assistantCli 独立的小R执行会话。
   */
  constructor(
    private store: ApiConnectionStore,
    private completeCodex = completeWithKnowledgeCodex,
    private completeNative = completeWithKnowledgeNative,
    private assistantCli = executeAssistantCli,
  ) {}

  /** Refresh model names from the same Codex catalogs as the conversation picker.
   * @param load Read the model catalogs for the configured Codex accounts.
   */
  refresh(load: () => Promise<RemoteModelCatalogEntry[]>) {
    this.loading ??= load()
      .then((entries) => {
        this.available = entries

        this.apiModels = new Map(
          entries.map(({ provider, models }) => [provider, models]),
        )

        this.codex = entries.flatMap(
          ({ provider, models, dormant, authentication, error }) =>
            !isApiProvider(provider) &&
            !dormant &&
            !error &&
            (!authentication || authentication === 'authenticated')
              ? models.map(({ id, name, efforts, defaultEffort }) => ({
                  id: `cli:${provider}:${id}`,
                  label: `${name} · ${isCodexProvider(provider) ? (provider === 'codex' ? 'Codex' : 'Codex' + provider.slice(-1)) : provider}`,
                  efforts,
                  defaultEffort,
                }))
              : [],
        )

        return this.list()
      })
      .finally(() => {
        this.loading = undefined
      })

    return this.loading
  }

  /** Return display labels without credentials or provider URLs.
   * @param pinModel 将接入的默认模型也保存为明确的模型标识。
   */
  list(pinModel = false) {
    const api = this.store
      .list()
      .connections.filter(({ model }) => !isImageModel(model))
      .flatMap(({ id, name, model, type, kind, baseUrl }) => {
        const local = localModelHost(new URL(baseUrl).hostname)
        const catalog = this.apiModels.get(id)
        const available = catalog?.length
          ? catalog
          : [
              {
                id: model,
                name: model,
                efforts: undefined,
                defaultEffort: undefined,
              },
            ]

        return available.map((entry) => ({
          id: !pinModel && entry.id === model ? id : id + ':' + entry.id,
          ...(pinModel && entry.id === model ? { defaultFor: id } : {}),
          ...(pinModel && { displayName: entry.name }),
          label: name + ' · ' + entry.id,
          ...(local && { local }),
          efforts: entry.efforts,
          defaultEffort: entry.defaultEffort,
          ...(kind !== 'local' &&
            type !== 'gemini' &&
            miniMaxEfforts(entry.id)),
        }))
      })

    return [...api, ...this.codex]
  }

  /** 读取同一接入的模型窗口，兼容本地模型的显式设置。
   * @param id 本轮模型标识。
   */
  contextWindow(id: string) {
    const [source, providerOrModel, ...modelParts] = id.split(':')

    if (source === 'cli') {
      return this.apiModels
        .get(providerOrModel)
        ?.find(({ id }) => id === modelParts.join(':'))?.contextWindow
    }

    return (
      this.apiModels
        .get(source)
        ?.find(({ id: model }) => model === id.slice(source.length + 1))
        ?.contextWindow ?? this.store.get(source).contextWindow
    )
  }

  /** Identify the service that would receive the note text.
   * @param id Knowledge processing model selected by the user.
   */
  destination(id: string) {
    const model = this.list().find((entry) => entry.id === id)

    if (!model) {
      throw new Error('请先选择可用的资料处理模型')
    }

    if (id.startsWith('cli:')) {
      return { label: model.label, local: false }
    }

    const { hostname, origin } = new URL(
      this.store.get(id.split(':')[0]).baseUrl,
    )

    return {
      label: model.label + ' · ' + origin,
      local: localModelHost(hostname),
    }
  }

  /** 校验小R本轮的模型和思考强度，未指定时采用可用的默认模型。
   * @param input 用户配置的模型和思考强度。
   */
  resolveAssistantModel(input: { id: string; effort: string }) {
    if (
      !input ||
      typeof input.id !== 'string' ||
      typeof input.effort !== 'string'
    ) {
      throw new Error('小R模型设置无效，请重新选择')
    }

    const choices = this.assistantModels()
    const model = input.id
      ? choices.find(({ id }) => id === input.id)
      : (choices.find(({ defaultFor }) => defaultFor === 'codex') ?? choices[0])

    if (!model) {
      throw new Error('小R没有可用的所选模型，请刷新模型后重新选择')
    }

    if (input.effort && !model.efforts?.includes(input.effort)) {
      throw new Error('当前模型不支持所选思考强度，请重新选择')
    }

    return {
      id: model.id,
      effort: input.id ? input.effort : model.defaultEffort || '',
    }
  }

  /** 公开会话目录中的文本模型，并保留各接入的默认选择。 */
  assistantModels(): (KnowledgeModel & {
    defaultFor?: string
    displayName?: string
  })[] {
    const defaults = new Map<string, string>()

    for (const { provider, models } of this.available) {
      const model = models.find(({ isDefault }) => isDefault)

      if (model) {
        const prefix = isApiProvider(provider) ? '' : 'cli:'

        defaults.set(prefix + provider + ':' + model.id, provider)
      }
    }

    return this.list(true).map((entry) => {
      const defaultFor = defaults.get(entry.id)

      return defaultFor ? { ...entry, defaultFor } : entry
    })
  }

  /** 使用所选接入处理小R任务，Codex 通过独立会话运行。
   * @param id 所选接入和模型标识。
   * @param instruction CodeR 的工具编写说明。
   * @param input 本次需求、示例附件和可用来源。
   * @param effort 用户所选思考强度。
   * @param signal 调用方取消信号。
   * @param options 本轮图片或工具编写示例。
   * @param outputLimit 文本接入的输出预算。
   */
  async executeAssistant(
    id: string,
    instruction: string,
    input: string,
    effort?: string,
    signal?: AbortSignal,
    options?: {
      example?: string
      toolGeneration?: boolean
      continuation?: CodexContinuation
      images?: { mime: string; data: string }[]
    },
    outputLimit?: number,
  ) {
    const account = codexModelId.exec(id)

    if (!account || !isCodexProvider(account[1])) {
      return this.complete(
        id,
        instruction,
        input,
        effort,
        signal,
        outputLimit,
        options?.toolGeneration ? 'tool' : undefined,
        options?.images,
      )
    }

    return this.assistantCli(
      {
        provider: account[1],
        model: account[2],
        effort,
        signal,
        images: options?.images,
      },
      instruction,
      input,
      options?.example
        ? { example: options.example, continuation: options.continuation }
        : undefined,
    )
  }

  /** 独立核对项目的验收证据，验收模型限流时只重新核对资料。
   * @param selected 发起本次任务的模型。
   * @param input 结束轮次与验收资料。
   * @param signal 本轮任务取消信号。
   */
  async reviewAssistant(
    selected: { id: string; effort: string },
    input: AssistantReview,
    signal: AbortSignal,
  ) {
    return reviewAssistantResult(
      input,
      this.assistantInspector(selected, signal),
    )
  }

  /** 收到项目会话回执后判断是否需要引导。
   * @param selected 发起本次任务的模型。
   * @param input 当前分工和新收到的回执。
   * @param signal 原轮结束或任务取消时停止分析。
   */
  async checkAssistantDirection(
    selected: { id: string; effort: string },
    input: AssistantDirection,
    signal: AbortSignal,
  ) {
    return reviewAssistantDirection(
      input,
      this.assistantInspector(selected, signal),
    )
  }

  /** 独立分析遇到额度限制时使用可用的替补模型。
   * @param selected 本次分工选择的模型。
   * @param signal 分工或本轮分析取消信号。
   */
  private assistantInspector(
    selected: { id: string; effort: string },
    signal: AbortSignal,
  ) {
    let model = this.resolveAssistantModel(selected)
    const tried = new Set<string>()

    return async (instruction: string, evidence: string) => {
      for (;;) {
        signal.throwIfAborted()

        try {
          return await this.executeAssistant(
            model.id,
            instruction,
            evidence,
            model.effort,
            signal,
          )
        } catch (error) {
          const next =
            error instanceof Error && quotaExhausted(error.message)
              ? assistantFallbackModel(model.id, this.alternatives(), tried)
              : undefined

          if (!next) {
            throw error
          }

          model = { id: next.id, effort: next.effort || '' }
        }
      }
    }
  }

  /** Invoke the selected configured model as a text-only request.
   * @param id Configured connection identifier.
   * @param instruction Application-owned analysis instructions.
   * @param input Selected sources and user answers.
   * @param effort Reasoning level supported by the selected model.
   * @param signal Optional cancellation of an in-flight model request.
   * @param outputLimit 为本次回复预留的基础 token 数。
   * @param purpose 任务及其输出格式。
   * @param images 随当前请求发送的图片。
   */
  async complete(
    id: string,
    instruction: string,
    input: string,
    effort?: string,
    signal?: AbortSignal,
    outputLimit = 8192,
    purpose?: 'initial' | 'retry' | 'tool' | 'index-terms' | 'search-optimization',
    images: { mime: string; data: string }[] = [],
  ) {
    signal?.throwIfAborted()

    const codex = codexModelId.exec(id)
    const selected = this.list(id.includes(':')).find(
      (model) => model.id === id,
    )

    if (effort && !selected?.efforts?.includes(effort)) {
      throw new Error('当前模型不支持所选思考强度，请刷新模型后重试')
    }

    if (codex && isCodexProvider(codex[1])) {
      return this.completeCodex(
        codex[1],
        codex[2],
        instruction,
        input,
        undefined,
        effort,
        signal,
        images,
      )
    }

    if (!selected) {
      throw new Error('请先选择受支持的 API 模型接入')
    }

    const native = new RegExp(
      '^cli:(claude|gemini|grok|deepseek):([^\\p{Cc}]{1,200})$',
      'u',
    ).exec(id)

    if (native) {
      if (images.length) {
        throw new Error(
          '当前 CLI 不支持在小R中读取图片，请选择支持图片的 API 模型或 Codex',
        )
      }

      return this.completeNative(
        native[1],
        native[2],
        instruction,
        input,
        effort,
        ...(signal ? [signal] : []),
      )
    }

    const separator = id.indexOf(':')
    const connection = this.store.get(
      separator < 0 ? id : id.slice(0, separator),
    )
    const { type, baseUrl, apiKey, kind, localProtocol } = connection
    const nativeEndpoint =
      kind === 'local' && localProtocol === 'chat_completions'
        ? await ollamaEndpoint(baseUrl, apiKey)
        : undefined
    const model = separator < 0 ? connection.model : id.slice(separator + 1)
    const endpoint = new URL(baseUrl)
    const responses =
      kind === 'local'
        ? localProtocol === 'responses'
        : type === 'codex' || endpoint.hostname === 'api.x.ai'

    if (
      endpoint.pathname === '/' &&
      ['api.x.ai', 'api.openai.com'].includes(endpoint.hostname)
    ) {
      endpoint.pathname = '/v1'
    }

    const claude =
      kind === 'local' ? localProtocol === 'messages' : type === 'claude'
    const gemini =
      kind === 'local'
        ? localProtocol === 'generate_content'
        : type === 'gemini'
    const miniMax = kind !== 'local' && !gemini && miniMaxEfforts(model)
    const level = miniMax ? effort || miniMax.defaultEffort : effort
    const profileAttempt =
      purpose === 'initial' || purpose === 'retry' ? purpose : undefined
    const streamChat =
      purpose === 'tool' && kind !== 'local' && !claude && !gemini && !responses
    const indexTask = purpose === 'index-terms' || purpose === 'search-optimization'
    const quickIndexTerms =
      indexTask && (!effort || effort === 'off' || effort === 'none')

    // 云端 M4 的思考和正文共享输出额度。保持原分批大小，额外给思考留空间。
    if (miniMax && profileAttempt) {
      outputLimit *= profileAttempt === 'retry' ? 4 : 2
    }

    endpoint.pathname =
      endpoint.pathname.replace(new RegExp('\\/$'), '') +
      (gemini
        ? (new RegExp('\\/v1(?:beta)?$').test(endpoint.pathname)
            ? ''
            : '/v1beta') +
          '/models/' +
          encodeURIComponent(model) +
          ':generateContent'
        : claude
          ? (new RegExp('\\/v1\\/?$').test(endpoint.pathname) ? '' : '/v1') +
            '/messages'
          : responses
            ? '/responses'
            : '/chat/completions')
    const body = gemini
      ? {
          systemInstruction: { parts: [{ text: instruction }] },
          contents: [
            {
              role: 'user',
              parts: [
                { text: input },
                ...images.map(({ mime, data }) => ({
                  inlineData: { mimeType: mime, data },
                })),
              ],
            },
          ],
          generationConfig: { maxOutputTokens: outputLimit },
        }
      : claude
        ? {
            model,
            system: instruction,
            messages: [
              {
                role: 'user',
                content: images.length
                  ? [
                      { type: 'text', text: input },
                      ...images.map(({ mime, data }) => ({
                        type: 'image',
                        source: { type: 'base64', media_type: mime, data },
                      })),
                    ]
                  : input,
              },
            ],
            max_tokens: outputLimit,
            ...(miniMax && { output_config: { effort: level } }),
          }
        : responses
          ? {
              model,
              instructions: instruction,
              input: images.length
                ? [
                    {
                      role: 'user',
                      content: [
                        { type: 'input_text', text: input },
                        ...images.map(({ mime, data }) => ({
                          type: 'input_image',
                          image_url: 'data:' + mime + ';base64,' + data,
                        })),
                      ],
                    },
                  ]
                : input,
              store: false,
              ...(level ? { reasoning: { effort: level } } : {}),
              max_output_tokens: outputLimit,
            }
          : {
              model,
              ...(streamChat && { stream: true }),
              messages: [
                { role: 'system', content: instruction },
                {
                  role: 'user',
                  content: images.length
                    ? [
                        { type: 'text', text: input },
                        ...images.map(({ mime, data }) => ({
                          type: 'image_url',
                          image_url: {
                            url: 'data:' + mime + ';base64,' + data,
                          },
                        })),
                      ]
                    : input,
                },
              ],
              ...(miniMax
                ? {
                    reasoning_effort: level,
                    max_completion_tokens: outputLimit,
                  }
                : { max_tokens: outputLimit }),
            }

    const timeout = AbortSignal.timeout(
      miniMax && profileAttempt ? 480_000 : 180_000,
    )
    let response: Response

    try {
      response = await directApiFetch(nativeEndpoint || endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: {
          ...(claude && endpoint.hostname === 'api.anthropic.com'
            ? { 'x-api-key': apiKey }
            : gemini &&
                endpoint.hostname === 'generativelanguage.googleapis.com'
              ? { 'x-goog-api-key': apiKey }
              : apiKey
                ? { Authorization: 'Bearer ' + apiKey }
                : {}),
          ...(claude ? { 'anthropic-version': '2023-06-01' } : {}),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(
          nativeEndpoint
            ? {
                ...ollamaRequest(
                  body,
                  quickIndexTerms
                    ? Math.min(connection.contextWindow || 4096, 4096)
                    : connection.contextWindow || 32768,
                  indexTask ? effort || 'off' : effort,
                ),
                stream: false,
                ...(purpose === 'index-terms' && {
                  format: {
                    type: 'object',
                    properties: {
                      terms: {
                        type: 'array',
                        maxItems: 8,
                        items: { type: 'string' },
                      },
                    },
                    required: ['terms'],
                    additionalProperties: false,
                  },
                }),
                ...(purpose === 'search-optimization' && {
                  format: searchOptimizationFormat,
                }),
              }
            : body,
        ),
      })
    } catch (cause) {
      signal?.throwIfAborted()

      if (timeout.aborted) {
        throw new ModelRequestInterruptedError(
          '等待模型响应超时，请重试或缩短待整理内容',
          { cause },
        )
      }

      throw new Error('无法连接模型服务，请检查接入地址及电脑网络后重试', {
        cause,
      })
    }

    if (!response.ok) {
      if (await rejectedForLength(response)) {
        throw new KnowledgeModelContextError()
      }

      if (purpose === 'tool' && [408, 504, 524].includes(response.status)) {
        throw new ModelRequestInterruptedError(
          '生成工具时模型服务超时（HTTP ' + response.status + '）',
        )
      }

      const detail =
        response.status === 429
          ? '，服务限流或额度受限，请稍后重试'
          : '，请检查接入后重试'

      throw new Error(
        '模型服务请求失败（HTTP ' + response.status + '）' + detail,
      )
    }

    const streaming =
      streamChat &&
      response.headers
        .get('content-type')
        ?.toLowerCase()
        .includes('text/event-stream')
    const result = await (
      streaming ? readChatCompletion(response) : response.json()
    ).catch((cause: unknown) => {
      signal?.throwIfAborted()

      if (timeout.aborted) {
        throw new ModelRequestInterruptedError(
          '读取模型响应超时，请重试或缩短待整理内容',
          { cause },
        )
      }

      if (cause instanceof ModelRequestInterruptedError) {
        throw cause
      }

      if (streaming && cause instanceof TypeError) {
        throw new ModelRequestInterruptedError(
          '模型响应中断，未收到完整的工具代码',
          { cause },
        )
      }

      throw new Error('无法读取模型响应，请检查接口协议或重试', { cause })
    })
    const serviceCode = result?.base_resp?.status_code

    if (
      contextExceeded(
        [
          result?.error?.code,
          result?.error?.message,
          typeof result?.error === 'string' ? result.error : '',
          result?.base_resp?.status_msg,
        ].join(' '),
      )
    ) {
      throw new KnowledgeModelContextError()
    }

    if (Number.isSafeInteger(serviceCode) && serviceCode !== 0) {
      throw new Error(
        '模型服务返回错误（服务代码 ' + serviceCode + '），请检查接入服务状态',
      )
    }

    if (result?.error || result?.status === 'failed') {
      throw new Error('模型服务返回处理失败，请查看接入服务状态或切换模型')
    }

    let answer: unknown

    try {
      answer = nativeEndpoint
        ? result?.message?.content
        : gemini
          ? result?.candidates?.[0]?.content?.parts
              ?.map((part: { text?: string }) => part.text || '')
              .join('')
          : claude
            ? result?.content
                ?.filter((part: { type: string }) => part.type === 'text')
                .map((part: { text: string }) => part.text)
                .join('\n')
            : responses
              ? result?.output
                  ?.filter((item: { type: string }) => item.type === 'message')
                  .flatMap(
                    (item: { content?: { type: string; text?: string }[] }) =>
                      item.content || [],
                  )
                  .filter(
                    (item: { type: string }) => item.type === 'output_text',
                  )
                  .map((item: { text?: string }) => item.text)
                  .join('\n')
              : result?.choices?.[0]?.message?.content
    } catch (cause) {
      throw new Error('模型响应格式不兼容，请检查接入协议或切换模型', { cause })
    }

    if (
      result?.incomplete_details?.reason === 'max_output_tokens' ||
      result?.choices?.[0]?.finish_reason === 'length' ||
      result?.stop_reason === 'max_tokens' ||
      result?.candidates?.[0]?.finishReason === 'MAX_TOKENS' ||
      result?.done_reason === 'length'
    ) {
      throw new KnowledgeModelOutputLimitError(
        profileAttempt === 'retry'
          ? '重试后仍达到输出长度上限，请降低思考强度或减少所选资料'
          : '模型达到输出长度上限，未返回完整正文。请缩短待整理内容或切换模型',
      )
    }

    if (typeof answer === 'string' && answer.trim()) {
      return answer
    }

    throw new KnowledgeModelEmptyOutputError(
      '模型服务未返回正文，请重试或切换模型',
    )
  }
}
