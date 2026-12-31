import { createServer, type ServerResponse } from 'node:http'
import { randomUUID, createHash } from 'node:crypto'
import { zstdDecompressSync, gunzipSync } from 'node:zlib'
import { once } from 'node:events'
import type { StoredApiConnection } from './ApiConnectionStore'
import { directApiFetch } from './directFetch'
import { chatChunks } from './chatChunks'
import {
  mergeOllamaSystemMessages,
  ollamaEndpoint,
  ollamaRequest,
  ollamaResponse,
  ollamaThinking,
} from './ollamaChat'

type Item = Record<string, unknown>
interface Tool extends Item {
  type: string
  name: string
}

/** 展开命名空间，并将完整工具标识映射为 OpenAI 函数允许的名称。
 * @param tools Responses 工具定义。
 * @param namespace 父级命名空间。
 */
function flattenTools(
  tools: Tool[],
  namespace = '',
): (Tool & { wireName: string; namespace: string })[] {
  return tools.flatMap((tool) => {
    // Chat Completions 没有服务商托管搜索；旧会话可能仍携带这些声明。
    if (tool.type === 'web_search' || tool.type === 'web_search_preview') {
      return []
    }

    if (tool.type === 'namespace' && Array.isArray(tool.tools)) {
      return flattenTools(
        tool.tools as Tool[],
        namespace ? namespace + '.' + tool.name : tool.name,
      )
    }
    const name = namespace ? namespace + '__' + tool.name : tool.name
    const readable = name.replace(new RegExp('[^a-zA-Z0-9_-]', 'g'), '_')

    return [
      {
        ...tool,
        namespace,
        wireName: readable,
      },
    ]
  })
}

/** 保留可辨认的工具名，并为重名或超长名称生成稳定标识。
 * @param tools Codex 本次发布的工具定义。
 */
function flatTools(tools: Tool[]) {
  const definitions = flattenTools(tools)
  const names = new Map<string, number>()

  for (const { wireName } of definitions) {
    names.set(wireName, (names.get(wireName) || 0) + 1)
  }

  return definitions.map((tool) => {
    if (tool.wireName.length <= 64 && names.get(tool.wireName) === 1) {
      return tool
    }

    const digest = createHash('sha256')
      .update(JSON.stringify([tool.namespace, tool.name]))
      .digest('hex')
      .slice(0, 20)

    return { ...tool, wireName: tool.wireName.slice(0, 43) + '_' + digest }
  })
}
interface ResponseInput {
  model?: string
  instructions?: string
  input: string | Item[]
  tools?: Tool[]
  stream?: boolean
  max_output_tokens?: number
  reasoning?: { effort?: string }
}

/** 把 Responses 图片转换成 Chat Completions 图片内容。
 * @param part Responses 的图片内容。
 */
function chatImage(part: Item) {
  return {
    type: 'image_url',
    image_url: {
      url: part.image_url,
      ...(part.detail ? { detail: part.detail } : {}),
    },
  }
}

/** 保留工具的原始文本和其他结构化结果。
 * @param output 已移出图片的工具结果。
 */
function toolOutputText(output: unknown) {
  if (typeof output === 'string') {
    return output
  }

  if (
    Array.isArray(output) &&
    output.length > 0 &&
    output.every(
      (part) => part?.type === 'input_text' && typeof part.text === 'string',
    )
  ) {
    return output.map((part) => part.text).join('\n')
  }

  return JSON.stringify(output)
}

/** 将 Responses 历史转换为 Chat Completions，保留工具结果和图片。
 * @param body Codex 提交的完整历史。
 */
export function localChatRequest(body: ResponseInput) {
  const messages: Item[] = []
  const definitions = flatTools(body.tools || [])
  const toolImages: Item[] = []

  // Chat Completions 的工具消息只接受文本，且并行工具结果之间不能插入用户消息。
  const flushToolImages = () => {
    if (toolImages.length) {
      messages.push({ role: 'user', content: toolImages.splice(0) })
    }
  }

  if (body.instructions) {
    messages.push({ role: 'system', content: body.instructions })
  }

  for (const item of typeof body.input === 'string'
    ? [{ role: 'user', content: body.input }]
    : body.input) {
    const toolOutput =
      item.type === 'function_call_output' ||
      item.type === 'custom_tool_call_output'

    if (!toolOutput) {
      flushToolImages()
    }

    if (item.type === 'reasoning' && Array.isArray(item.summary)) {
      messages.push({
        role: 'assistant',
        content: '',
        reasoning_content: item.summary
          .map((part: Item) => String(part.text || ''))
          .join('\n'),
      })
    } else if (
      item.type === 'function_call' ||
      item.type === 'custom_tool_call'
    ) {
      const last = messages.at(-1)
      const call = {
        id: item.call_id,
        type: 'function',
        function: {
          name:
            definitions.find(
              (tool) =>
                tool.name === item.name &&
                tool.namespace === (item.namespace || ''),
            )?.wireName || item.name,
          arguments:
            item.type === 'custom_tool_call'
              ? JSON.stringify({ input: item.input })
              : item.arguments,
        },
      }

      if (last?.role === 'assistant') {
        last.tool_calls = [
          ...(Array.isArray(last.tool_calls) ? last.tool_calls : []),
          call,
        ]
      } else {
        messages.push({ role: 'assistant', content: null, tool_calls: [call] })
      }
    } else if (toolOutput) {
      const parts = Array.isArray(item.output) ? item.output : []
      const images = parts.filter(
        (part) =>
          part?.type === 'input_image' &&
          typeof part.image_url === 'string' &&
          part.image_url,
      )
      let content: string | undefined

      if (images.length) {
        const other = parts.filter((part) => !images.includes(part))

        content = other.length
          ? toolOutputText(other)
          : '工具返回了图片，见随后的图片内容。'

        toolImages.push(
          {
            type: 'text',
            text: '以下是工具调用 ' + item.call_id + ' 返回的图片。',
          },
          ...images.map(chatImage),
        )
      } else {
        content = toolOutputText(item.output)
      }

      messages.push({
        role: 'tool',
        tool_call_id: item.call_id,
        content,
      })
    } else if (item.role) {
      const content = Array.isArray(item.content)
        ? item.content.map((part: Item) => {
            if (part.type === 'input_image') {
              return chatImage(part)
            }

            return { type: 'text', text: String(part.text || '') }
          })
        : item.content

      const last = messages.at(-1)

      if (
        item.role === 'assistant' &&
        last?.role === 'assistant' &&
        last.reasoning_content &&
        !last.content
      ) {
        last.content = content
      } else {
        messages.push({
          role: item.role === 'developer' ? 'system' : item.role,
          content,
        })
      }
    }
  }

  flushToolImages()

  const tools = definitions.map((tool) => {
    if (tool.type !== 'function' && tool.type !== 'custom') {
      throw new Error('本地模型暂不支持工具类型：' + tool.type)
    }

    return {
      type: 'function',
      function: {
        name: tool.wireName,
        description: tool.description,
        parameters:
          tool.type === 'custom'
            ? {
                type: 'object',
                properties: {
                  input: {
                    type: 'string',
                    description: '工具的完整原始文本输入',
                  },
                },
                required: ['input'],
                additionalProperties: false,
              }
            : tool.parameters,
      },
    }
  })

  return {
    messages,
    stream: true,
    ...(tools.length ? { tools } : {}),
    ...(body.max_output_tokens ? { max_tokens: body.max_output_tokens } : {}),
  }
}

/** 将 Chat Completions 增量转换为 Codex 使用的 Responses 事件。
 * @param upstream 模型的真实 SSE 流。
 * @param body 原始请求，用于恢复自由文本工具。
 * @param send 下游事件输出。
 */
export async function relayLocalChat(
  upstream: Response,
  body: ResponseInput,
  send: (event: Item) => void,
) {
  const id = 'resp_' + randomUUID().replaceAll('-', '')
  const definitions = flatTools(body.tools || [])
  const output: Item[] = []
  const calls = new Map<
    number,
    { item: Item; index: number; args: string; custom: boolean }
  >()
  let message: Item | undefined
  let reasoning: Item | undefined
  let thought = ''
  let text = ''
  let finished = false
  let usage: Item | undefined

  send({
    type: 'response.created',
    response: { id, object: 'response', status: 'in_progress', output: [] },
  })

  for await (const chunk of chatChunks(upstream)) {
    if (chunk.error) {
      throw new Error('本地模型返回推理错误，请检查模型服务日志')
    }
    const choice = (
      chunk.choices as {
        delta?: {
          content?: string
          reasoning_content?: string
          reasoning?: string
          tool_calls?: {
            index: number
            id?: string
            function?: { name?: string; arguments?: string }
          }[]
        }
        finish_reason?: string
      }[]
    )?.[0]

    if (chunk.usage) {
      usage = chunk.usage as Item
    }

    if (!choice) {
      continue
    }

    if (choice.finish_reason) {
      if (
        !['stop', 'tool_calls', 'function_call'].includes(choice.finish_reason)
      ) {
        throw new Error(
          '本地模型输出未完成（' +
            choice.finish_reason +
            '），请调整模型上下文或输出限制',
        )
      }

      finished = true
    }
    const delta = choice.delta

    const reasoningDelta = delta?.reasoning_content || delta?.reasoning

    if (reasoningDelta) {
      if (!reasoning) {
        reasoning = {
          id: 'rs_' + randomUUID(),
          type: 'reasoning',
          status: 'in_progress',
          summary: [],
        }

        output.push(reasoning)

        send({
          type: 'response.output_item.added',
          output_index: output.indexOf(reasoning),
          item: { ...reasoning },
        })

        send({
          type: 'response.reasoning_summary_part.added',
          item_id: reasoning.id,
          output_index: output.indexOf(reasoning),
          summary_index: 0,
          part: { type: 'summary_text', text: '' },
        })
      }

      thought += reasoningDelta

      send({
        type: 'response.reasoning_summary_text.delta',
        item_id: reasoning.id,
        output_index: output.indexOf(reasoning),
        summary_index: 0,
        delta: reasoningDelta,
      })
    }

    if (delta?.content) {
      if (!message) {
        message = {
          id: 'msg_' + randomUUID(),
          type: 'message',
          role: 'assistant',
          status: 'in_progress',
          content: [],
        }

        output.push(message)

        send({
          type: 'response.output_item.added',
          output_index: output.indexOf(message),
          item: { ...message },
        })

        send({
          type: 'response.content_part.added',
          item_id: message.id,
          output_index: output.indexOf(message),
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        })
      }

      text += delta.content

      send({
        type: 'response.output_text.delta',
        item_id: message.id,
        output_index: output.indexOf(message),
        content_index: 0,
        delta: delta.content,
      })
    }

    for (const call of delta?.tool_calls || []) {
      let state = calls.get(call.index)

      if (!state) {
        const name = call.function?.name

        const definition = definitions.find((tool) => tool.wireName === name)

        if (!name || !call.id || !definition) {
          throw new Error('本地模型返回了无效的工具调用')
        }
        const custom = definition.type === 'custom'
        const item: Item = {
          id: 'fc_' + randomUUID(),
          type: custom ? 'custom_tool_call' : 'function_call',
          call_id: call.id,
          name: definition.name,
          ...(definition.namespace ? { namespace: definition.namespace } : {}),
          ...(custom ? { input: '' } : { arguments: '' }),
          status: 'in_progress',
        }

        state = { item, index: output.length, args: '', custom }

        calls.set(call.index, state)

        output.push(item)

        send({
          type: 'response.output_item.added',
          output_index: state.index,
          item: { ...item },
        })
      }

      state.args += call.function?.arguments || ''

      if (!state.custom && call.function?.arguments) {
        send({
          type: 'response.function_call_arguments.delta',
          item_id: state.item.id,
          output_index: state.index,
          delta: call.function.arguments,
        })
      }
    }
  }

  if (!finished || (!message && !calls.size)) {
    throw new Error('本地模型响应中断或未返回有效内容')
  }

  if (reasoning) {
    const part = { type: 'summary_text', text: thought }

    reasoning.summary = [part]

    send({
      type: 'response.reasoning_summary_text.done',
      item_id: reasoning.id,
      output_index: output.indexOf(reasoning),
      summary_index: 0,
      text: thought,
    })

    send({
      type: 'response.reasoning_summary_part.done',
      item_id: reasoning.id,
      output_index: output.indexOf(reasoning),
      summary_index: 0,
      part,
    })
  }

  if (message) {
    message.content = [{ type: 'output_text', text, annotations: [] }]

    send({
      type: 'response.output_text.done',
      item_id: message.id,
      output_index: output.indexOf(message),
      content_index: 0,
      text,
    })
  }

  for (const state of calls.values()) {
    const args = JSON.parse(state.args)

    if (state.custom) {
      if (typeof args.input !== 'string') {
        throw new Error('本地模型的工具输入格式无效')
      }

      state.item.input = args.input
    } else {
      state.item.arguments = state.args

      send({
        type: 'response.function_call_arguments.done',
        item_id: state.item.id,
        output_index: state.index,
        arguments: state.args,
      })
    }
  }

  for (const [index, item] of output.entries()) {
    item.status = 'completed'

    send({ type: 'response.output_item.done', output_index: index, item })
  }

  send({
    type: 'response.completed',
    response: {
      id,
      object: 'response',
      status: 'completed',
      output,
      usage: {
        input_tokens: Number(usage?.prompt_tokens || 0),
        output_tokens: Number(usage?.completion_tokens || 0),
        total_tokens: Number(
          usage?.total_tokens ??
            Number(usage?.prompt_tokens || 0) +
              Number(usage?.completion_tokens || 0),
        ),
      },
    },
  })
}

/** 读取有限的错误正文，并释放上游响应。
 * @param response 上游返回的失败响应。
 */
async function readUpstreamError(response: Response) {
  const reader = response.body?.getReader()
  const chunks: Uint8Array[] = []
  let remaining = 8192

  try {
    while (reader && remaining > 0) {
      const { done, value } = await reader.read()

      if (done) {
        break
      }
      const chunk = value.subarray(0, remaining)

      chunks.push(chunk)

      remaining -= chunk.byteLength
    }
  } finally {
    await reader?.cancel()
  }

  return Buffer.concat(chunks).toString('utf8')
}

/** 只监听回环地址，以随机口令保护单个接入的协议适配器。
 * @param connection 电脑端私有模型配置。
 * @param onError 测试注入的原始错误观察器，不向客户端传递服务端详情。
 */
export async function startLocalChatBridge(
  connection: StoredApiConnection,
  onError?: (error: unknown) => void,
) {
  const nativeEndpoint = await ollamaEndpoint(
    connection.baseUrl,
    connection.apiKey,
  )
  const token = randomUUID()
  const controllers = new Set<AbortController>()
  const server = createServer(async (req, res: ServerResponse) => {
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(401).end()

      return
    }

    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(404).end()

      return
    }
    const controller = new AbortController()

    controllers.add(controller)

    res.once('close', () => controller.abort())
    const timeout = setTimeout(() => controller.abort(), 600_000)

    try {
      const chunks: Buffer[] = []
      let size = 0

      for await (const chunk of req) {
        size += chunk.length

        if (size > 16 * 1024 * 1024) {
          throw new Error('本地模型请求超过大小限制')
        }

        chunks.push(chunk)
      }
      const raw = Buffer.concat(chunks)
      const decoded =
        req.headers['content-encoding'] === 'zstd'
          ? zstdDecompressSync(raw, { maxOutputLength: 16 * 1024 * 1024 })
          : req.headers['content-encoding'] === 'gzip'
            ? gunzipSync(raw, { maxOutputLength: 16 * 1024 * 1024 })
            : raw
      const body = JSON.parse(decoded.toString('utf8')) as ResponseInput
      const chatBody = {
        ...localChatRequest(body),
        model:
          typeof body.model === 'string' && body.model
            ? body.model
            : connection.model,
      }
      const effort = body.reasoning?.effort
      const thinking =
        nativeEndpoint && typeof effort === 'string'
          ? await ollamaThinking(
              nativeEndpoint,
              connection.apiKey,
              chatBody.model,
            )
          : undefined
      const nativeRequest = nativeEndpoint
        ? ollamaRequest(
            chatBody,
            connection.contextWindow || 32768,
            effort && thinking?.efforts.includes(effort) ? effort : undefined,
          )
        : undefined
      const upstreamUrl =
        nativeEndpoint || connection.baseUrl + '/chat/completions'
      const sendUpstream = (payload: Item) =>
        directApiFetch(upstreamUrl, {
          method: 'POST',
          redirect: 'error',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...(connection.apiKey
              ? { Authorization: 'Bearer ' + connection.apiKey }
              : {}),
          },
          body: JSON.stringify(payload),
        })
      let upstream = await sendUpstream(nativeRequest ?? chatBody)
      let upstreamError = upstream.ok ? '' : await readUpstreamError(upstream)

      if (
        nativeRequest &&
        upstream.status === 500 &&
        upstreamError.includes(
          'Jinja Exception: System message must be at the beginning.',
        )
      ) {
        const merged = mergeOllamaSystemMessages(nativeRequest)

        if (merged) {
          upstream = await sendUpstream(merged)

          upstreamError = upstream.ok ? '' : await readUpstreamError(upstream)
        }
      }

      if (!upstream.ok) {
        const overflow = new RegExp(
          'context.{0,100}(?:length|window)|prompt.{0,30}(?:too long|longer)|context_length_exceeded',
          'i',
        ).test(upstreamError)

        res
          .writeHead(
            upstream.status >= 400 && upstream.status < 500
              ? upstream.status
              : 502,
            { 'Content-Type': 'application/json' },
          )
          .end(
            JSON.stringify({
              error: {
                message: overflow
                  ? '本地模型上下文不足，请在本地模型管理中增大上下文窗口，并确认服务支持该大小'
                  : '本地模型请求失败（HTTP ' +
                    upstream.status +
                    '），请检查地址、密钥及模型工具调用能力',
                ...(overflow
                  ? {
                      code: 'context_length_exceeded',
                      type: 'invalid_request_error',
                    }
                  : {}),
              },
            }),
          )

        return
      }

      if (nativeEndpoint) {
        upstream = ollamaResponse(upstream)
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      })
      let sequence = 0

      await relayLocalChat(upstream, body, (event) => {
        res.write(
          'data: ' +
            JSON.stringify({ ...event, sequence_number: sequence++ }) +
            '\n\n',
        )
      })

      res.end()
    } catch (error) {
      onError?.(error)

      const message =
        error instanceof Error && error.message.startsWith('本地模型')
          ? error.message
          : '本地模型请求失败或响应格式不兼容，请检查服务日志'

      if (!res.headersSent) {
        res
          .writeHead(502, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: { message } }))
      } else if (!res.destroyed) {
        res.end(
          'data: ' +
            JSON.stringify({
              type: 'error',
              message,
              code: 'local_model_error',
            }) +
            '\n\n',
        )
      }
    } finally {
      clearTimeout(timeout)

      controllers.delete(controller)
    }
  })

  server.listen(0, '127.0.0.1')

  await once(server, 'listening')
  const address = server.address()

  if (!address || typeof address === 'string') {
    throw new Error('本地模型适配端口分配失败')
  }

  return {
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
    apiKey: token,
    close: () => {
      for (const controller of controllers) {
        controller.abort()
      }

      server.closeAllConnections()

      server.close()
    },
  }
}
