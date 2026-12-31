import { randomUUID } from 'node:crypto'
import { directApiFetch } from './directFetch'

type Item = Record<string, unknown>

const noThinking = { efforts: [] as string[], defaultEffort: '' }

/** 将 Ollama 的布尔开关和分级选项统一为选择器使用的字符串。
 * @param value Ollama 返回的档位或默认值。
 */
function thinkingLevel(value: unknown) {
  if (value === false || value === 'false') {
    return 'off'
  }

  if (value === true || value === 'true') {
    return 'on'
  }

  return typeof value === 'string' &&
    new RegExp('^[a-z][a-z0-9_-]{0,31}$', 'i').test(value)
    ? value
    : undefined
}

/** 读取模型公开的思考能力，无需加载权重。
 * @param endpoint 已识别的 Ollama 原生聊天地址。
 * @param apiKey 已配置的服务密钥。
 * @param model 服务实际发布的模型标识。
 */
export async function ollamaThinking(
  endpoint: string,
  apiKey: string,
  model: string,
) {
  try {
    const response = await directApiFetch(
      endpoint.replace(new RegExp('\\/chat$'), '/show'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
        },
        body: JSON.stringify({ model }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      },
    )
    const reader = response.body?.getReader()

    if (!reader) {
      return noThinking
    }

    const chunks: Uint8Array[] = []
    let size = 0

    try {
      if (!response.ok) {
        return noThinking
      }

      while (true) {
        const { done, value } = await reader.read()

        if (done) {
          break
        }

        size += value.byteLength

        if (size > 1024 * 1024) {
          return noThinking
        }

        chunks.push(value)
      }
    } finally {
      await reader.cancel()
    }

    const { capabilities, thinking } = JSON.parse(
      Buffer.concat(chunks).toString('utf8'),
    )

    if (!Array.isArray(capabilities) || !capabilities.includes('thinking')) {
      return noThinking
    }

    const values: unknown[] = Array.isArray(thinking?.values)
      ? thinking.values
      : []
    const efforts = [
      ...new Set(
        values.map(thinkingLevel).filter((level) => level !== undefined),
      ),
    ]
    const preferred = thinkingLevel(thinking?.default)

    return {
      efforts,
      defaultEffort:
        preferred && efforts.includes(preferred) ? preferred : efforts[0] || '',
    }
  } catch {
    return noThinking
  }
}

/** 仅在同源标准版本接口确认后使用 Ollama 原生协议，其他兼容服务保持原协议。
 * @param baseUrl 用户配置的 OpenAI 兼容服务地址。
 * @param apiKey 用户配置的可选密钥。
 */
export async function ollamaEndpoint(baseUrl: string, apiKey: string) {
  const url = new URL(baseUrl)

  if (!new RegExp('\\/v1\\/?$').test(url.pathname)) {
    return undefined
  }

  url.pathname = url.pathname.replace(new RegExp('\\/v1\\/?$'), '/api/version')

  try {
    const response = await directApiFetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
      headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
    })

    if (!response.ok) {
      await response.body?.cancel()

      return undefined
    }
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let size = 0

    try {
      while (reader) {
        const { value, done } = await reader.read()

        if (done) {
          break
        }

        size += value.length

        if (size > 4096) {
          return undefined
        }

        chunks.push(value)
      }
    } finally {
      await reader?.cancel()
    }
    const text = Buffer.concat(chunks).toString('utf8')

    if (text.length < 4096 && typeof JSON.parse(text).version === 'string') {
      return url.href.replace(new RegExp('\\/version$'), '/chat')
    }
  } catch {
    // 标准 OpenAI 兼容服务不必提供 Ollama 版本接口。
  }

  return undefined
}

/** 将已规范化的 Chat Completions 请求转换为 Ollama，明确设置窗口且禁止静默截断。
 * @param body 兼容层转换后的完整请求。
 * @param contextWindow 本次接入设置的窗口大小。
 * @param effort 模型支持且本次选中的思考档位。
 */
export function ollamaRequest(
  body: Item,
  contextWindow: number,
  effort?: string,
) {
  const toolNames = new Map<unknown, unknown>()
  const think = effort === 'off' ? false : effort === 'on' ? true : effort

  return {
    model: body.model,
    stream: true,
    truncate: false,
    ...(think === undefined ? {} : { think }),
    options: {
      num_ctx: contextWindow,
      ...(body.max_tokens ? { num_predict: body.max_tokens } : {}),
    },
    ...(body.tools ? { tools: body.tools } : {}),
    messages: (body.messages as Item[]).map((message) => {
      const images: string[] = []
      const content = Array.isArray(message.content)
        ? message.content
            .map((part: Item) => {
              if (part.type === 'image_url') {
                const url = (part.image_url as Item)?.url
                const match =
                  typeof url === 'string' &&
                  new RegExp('^data:image\\/[^;]+;base64,(.+)$', 's').exec(url)

                if (!match) {
                  throw new Error('本地模型 Ollama 图片须使用已上传的图片数据')
                }

                images.push(match[1])

                return ''
              }

              return String(part.text || '')
            })
            .join('\n')
        : message.content || ''

      const toolCalls = Array.isArray(message.tool_calls)
        ? message.tool_calls.map((call: Item) => {
            const tool = call.function as Item

            toolNames.set(call.id, tool.name)

            return {
              ...call,
              function: {
                ...tool,
                arguments: JSON.parse(String(tool.arguments)),
              },
            }
          })
        : undefined
      const toolName =
        message.role === 'tool'
          ? toolNames.get(message.tool_call_id)
          : undefined

      return {
        ...message,
        content,
        ...(images.length ? { images } : {}),
        ...(message.reasoning_content
          ? { thinking: message.reasoning_content }
          : {}),
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
        ...(toolName ? { tool_name: toolName } : {}),
      }
    }),
  }
}

/** 为只接受一条开头系统说明的模板合并纯文本说明，保留聊天和工具消息的顺序。
 * @param request 被 Ollama 模板拒绝的原生聊天请求。
 */
export function mergeOllamaSystemMessages(
  request: ReturnType<typeof ollamaRequest>,
) {
  const { messages } = request
  const system = messages.filter((message) => message.role === 'system')

  if (
    !system.length ||
    (system.length === 1 && system[0] === messages[0]) ||
    system.some(
      (message) =>
        typeof message.content !== 'string' || message.images?.length,
    )
  ) {
    return undefined
  }

  return {
    ...request,
    messages: [
      {
        ...system[0],
        content: system.map((message) => message.content).join('\n\n'),
      },
      ...messages.filter((message) => message.role !== 'system'),
    ],
  }
}

/** 把原生逐行流转换为统一 SSE，思考、工具、用量和错误交给同一兼容层处理。
 * @param response Ollama 原生流式响应。
 */
export function ollamaResponse(response: Response) {
  if (!response.ok || !response.body) {
    return response
  }
  let pending = ''
  let toolIndex = 0
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()

  /** 输出一个完整原生事件，拒绝异常大小的单行。
   * @param line 原生 NDJSON 数据行。
   * @param controller 下游 SSE 流控制器。
   */
  function emit(
    line: string,
    controller: TransformStreamDefaultController<Uint8Array>,
  ) {
    if (!line.trim()) {
      return
    }
    const chunk = JSON.parse(line)
    const message = chunk.message || {}
    const calls = (message.tool_calls || []).map((call: Item) => ({
      index: toolIndex++,
      id: 'call_' + randomUUID().replaceAll('-', ''),
      type: 'function',
      function: {
        ...(call.function as Item),
        arguments: JSON.stringify((call.function as Item).arguments || {}),
      },
    }))
    const event = chunk.error
      ? { error: chunk.error }
      : {
          choices: [
            {
              delta: {
                content: message.content,
                reasoning_content: message.thinking,
                ...(calls.length ? { tool_calls: calls } : {}),
              },
              finish_reason: chunk.done
                ? chunk.done_reason === 'length'
                  ? 'length'
                  : toolIndex
                    ? 'tool_calls'
                    : 'stop'
                : null,
            },
          ],
          ...(chunk.done
            ? {
                usage: {
                  prompt_tokens: chunk.prompt_eval_count || 0,
                  completion_tokens: chunk.eval_count || 0,
                },
              }
            : {}),
        }

    controller.enqueue(
      encoder.encode('data: ' + JSON.stringify(event) + '\n\n'),
    )
  }

  return new Response(
    response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        /** 分帧解码原生数据，中文可以跨网络字节块。
         * @param chunk 当前网络字节块。
         * @param controller SSE 输出控制器。
         */
        transform(chunk, controller) {
          pending += decoder.decode(chunk, { stream: true })

          if (pending.length > 1024 * 1024) {
            throw new Error('本地模型 Ollama 响应超过单行大小限制')
          }
          let split: number

          while ((split = pending.indexOf('\n')) >= 0) {
            emit(pending.slice(0, split), controller)

            pending = pending.slice(split + 1)
          }
        },
        /** 处理没有换行符的最后一条记录。
         * @param controller SSE 输出控制器。
         */
        flush(controller) {
          emit(pending + decoder.decode(), controller)
        },
      }),
    ),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}
