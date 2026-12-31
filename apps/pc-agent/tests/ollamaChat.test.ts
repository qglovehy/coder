import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { KnowledgeModels } from '../src/services/KnowledgeModels'
import {
  startLocalChatBridge,
  localChatRequest,
  relayLocalChat,
} from '../src/api/localChatBridge'
import { ollamaRequest, ollamaResponse } from '../src/api/ollamaChat'

test('Ollama 使用明确的上下文窗口，思考、正文、用量及历史经统一协议保留，超限不重试成 502', async (t) => {
  const requests: {
    think?: string | boolean
    format?: {
      properties: { groups?: { items: { required: string[] } } }
    }
    options: { num_ctx: number; num_predict?: number }
    truncate: boolean
    messages: { role: string; thinking?: string; content: string }[]
  }[] = []
  const server = createServer(async (req, res) => {
    if (req.url === '/api/version') {
      res.setHeader('Content-Type', 'application/json')

      res.end('{"version":"0.18.0"}')

      return
    }

    const chunks: Buffer[] = []

    for await (const chunk of req) {
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))

    if (req.url === '/api/show') {
      res.setHeader('Content-Type', 'application/json')

      if (body.model === 'qwen3-coder:30b') {
        res.end(
          JSON.stringify({
            capabilities: ['completion'],
            thinking: { values: [false], default: false },
          }),
        )

        return
      }

      res.end(
        JSON.stringify({
          capabilities: ['completion', 'thinking'],
          thinking:
            body.model === 'qwen4:35b-a3b'
              ? {
                  values: [false, 'off', 'low', 'high', 'xhigh'],
                  default: 'high',
                }
              : { values: [false, true], default: true },
        }),
      )

      return
    }

    assert.equal(req.url, '/api/chat')

    requests.push(body)

    if (body.stream === false) {
      res.setHeader('Content-Type', 'application/json')

      res.end(JSON.stringify({ message: { content: '知识库整理结果' } }))

      return
    }

    if (
      body.model === 'qwen3.5:9b-q6_k' &&
      body.messages
        .slice(1)
        .some((message: { role: string }) => message.role === 'system')
    ) {
      res.writeHead(500, { 'Content-Type': 'application/json' })

      res.write('{"error":"Jinja Exception: System message ')

      setImmediate(() => res.end('must be at the beginning."}'))

      return
    }

    if (body.messages.at(-1).content === 'unavailable') {
      res.writeHead(500).end('{"error":"runner crashed"}')

      return
    }

    if (body.messages.at(-1).content === 'overflow') {
      res.writeHead(400).end(
        JSON.stringify({
          error:
            'the prompt is longer than the context length currently available to the model',
        }),
      )

      return
    }

    res.setHeader('Content-Type', 'application/x-ndjson')

    for (const chunk of [
      { message: { thinking: '分析' } },
      { message: { thinking: '完成', content: '你好' } },
      {
        message: { content: '。' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 150,
        eval_count: 20,
      },
    ]) {
      res.write(JSON.stringify(chunk) + '\n')
    }

    res.end()
  })

  server.listen(0, '127.0.0.1')

  await once(server, 'listening')
  const bridge = await startLocalChatBridge({
    id: ('api-' + 'c'.repeat(32)) as `api-${string}`,
    name: 'Ollama',
    type: 'codex',
    kind: 'local',
    localProtocol: 'chat_completions',
    model: 'qwen3.5:4b',
    apiKey: '',
    contextWindow: 24576,
    baseUrl:
      'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1',
  })

  t.after(() => {
    bridge.close()

    server.closeAllConnections()

    server.close()
  })

  /** 向当前私有适配器发送隔离测试请求。
   * @param input Responses 格式的用户消息和历史。
   * @param reasoning 本轮选择的模型及推理档位。
   * @param instructions 会话的系统说明。
   */
  async function send(
    input: unknown,
    reasoning?: { model: string; effort: string },
    instructions?: string,
  ) {
    return fetch(bridge.baseUrl + '/responses', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + bridge.apiKey },
      body: JSON.stringify({
        input,
        instructions,
        tools: [{ type: 'web_search' }],
        ...(reasoning
          ? { model: reasoning.model, reasoning: { effort: reasoning.effort } }
          : {}),
      }),
    })
  }
  const response = await send('你好')
  const events = (await response.text())
    .split('\n\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line.slice(6)))
  const completed = events.find(
    (event) => event.type === 'response.completed',
  ).response

  assert.equal(response.status, 200)

  assert.equal(requests[0].options.num_ctx, 24576)

  assert.equal(requests[0].truncate, false)

  assert.equal(requests[0].think, undefined)

  assert.deepEqual(
    completed.output.map((item: { type: string }) => item.type),
    ['reasoning', 'message'],
  )

  assert.equal(completed.output[0].summary[0].text, '分析完成')

  assert.equal(completed.output[1].content[0].text, '你好。')

  assert.equal(completed.usage.total_tokens, 170)

  assert.deepEqual(
    events
      .filter((event) => event.type === 'response.reasoning_summary_text.delta')
      .map((event) => event.delta),
    ['分析', '完成'],
  )

  await (
    await send([...completed.output, { role: 'user', content: '继续' }])
  ).text()

  assert.equal(requests[1].messages[0].thinking, '分析完成')

  assert.equal(requests[1].messages[0].content, '你好。')

  const root = mkdtempSync(join(tmpdir(), 'coder-ollama-notes-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ApiConnectionStore(join(root, 'connections.json'))
  const saved = store.save({
    name: 'Ollama',
    type: 'codex',
    kind: 'local',
    localProtocol: 'chat_completions',
    model: 'qwen3.5:4b',
    apiKey: '',
    contextWindow: 24576,
    baseUrl:
      'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1',
    revision: 0,
  })

  const knowledgeModels = new KnowledgeModels(store)

  assert.equal(knowledgeModels.contextWindow(saved.id), 24576)

  assert.equal(
    await knowledgeModels.complete(
      saved.id,
      '整理知识',
      '带引用的资料',
      undefined,
      undefined,
      6144,
    ),
    '知识库整理结果',
  )

  assert.equal(requests[2].options.num_ctx, 24576)

  assert.equal(requests[2].options.num_predict, 6144)

  assert.equal(requests[2].messages[1].content, '带引用的资料')

  await knowledgeModels.refresh(async () => [{
    provider: saved.id,
    models: [{
      id: 'qwen3.5:4b',
      name: 'qwen3.5:4b',
      isDefault: true,
      efforts: ['off', 'on'],
      defaultEffort: 'on',
    }],
  }])

  await knowledgeModels.complete(saved.id, '提词', '测试资料', 'on', undefined, 8192, 'index-terms')

  assert.equal(requests.at(-1)?.think, true)

  assert.equal(requests.at(-1)?.options.num_ctx, 24576)

  await knowledgeModels.complete(saved.id, '提词', '测试资料', 'off', undefined, 224, 'index-terms')

  assert.equal(requests.at(-1)?.think, false)

  assert.equal(requests.at(-1)?.options.num_ctx, 4096)

  await knowledgeModels.complete(
    saved.id,
    '优化搜索',
    '测试资料',
    'off',
    undefined,
    1536,
    'search-optimization',
  )
  const optimization = requests.at(-1)

  assert.equal(optimization?.think, false)

  assert.deepEqual(
    optimization?.format?.properties.groups?.items.required,
    ['end', 'terms'],
  )

  const overflow = await send('overflow')

  assert.equal(overflow.status, 400)

  assert.equal((await overflow.json()).error.code, 'context_length_exceeded')

  for (const [model, effort, think] of [
    ['qwen4:35b-a3b', 'low', 'low'],
    ['qwen4:35b-a3b', 'off', false],
    ['qwen3.5:4b', 'on', true],
    ['qwen3.5:4b', 'off', false],
    ['qwen3.5:4b', 'low', undefined],
    ['qwen3-coder:30b', 'high', undefined],
  ] as const) {
    const result = await send('你好', { model, effort })

    await result.text()

    assert.equal(result.status, 200)

    assert.equal(requests.at(-1)?.think, think)
  }

  const instructions = '用中文回答。'
  const history = [
    { role: 'developer', content: '允许使用工具。' },
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好！' },
    { role: 'developer', content: '简短回答。' },
    { role: 'user', content: '继续' },
  ]
  let before = requests.length
  const tolerant = await send(history, undefined, instructions)

  assert.equal(tolerant.status, 200)

  await tolerant.text()

  assert.equal(requests.length - before, 1)

  assert.deepEqual(
    requests[before].messages.map(({ role }) => role),
    ['system', 'system', 'user', 'assistant', 'system', 'user'],
  )

  before = requests.length
  const strictModel = { model: 'qwen3.5:9b-q6_k', effort: 'off' }
  const strict = await send(history, strictModel, instructions)

  assert.equal(strict.status, 200)

  assert.ok((await strict.text()).includes('"type":"response.completed"'))

  assert.equal(requests.length - before, 2)

  assert.deepEqual(requests[before + 1].messages, [
    {
      role: 'system',
      content: '用中文回答。\n\n允许使用工具。\n\n简短回答。',
    },
    { role: 'user', content: '你好' },
    { role: 'assistant', content: '你好！' },
    { role: 'user', content: '继续' },
  ])

  assert.equal(requests[before + 1].think, false)

  assert.deepEqual(requests[before + 1].options, requests[before].options)

  before = requests.length
  const failed = await send(
    [...history, { role: 'user', content: 'unavailable' }],
    undefined,
    instructions,
  )

  assert.equal(failed.status, 502)

  await failed.text()

  assert.equal(requests.length - before, 1)

  before = requests.length
  const overflowAfterRetry = await send(
    [...history, { role: 'user', content: 'overflow' }],
    strictModel,
    instructions,
  )

  assert.equal(overflowAfterRetry.status, 400)

  assert.equal(
    (await overflowAfterRetry.json()).error.code,
    'context_length_exceeded',
  )

  assert.equal(requests.length - before, 2)
})

test('Ollama 图片与工具参数正确转换，跨字节思考和工具返回可继续执行，不能只有思考就宣告成功', async () => {
  const body = {
    input: 'test',
    tools: [
      {
        type: 'function',
        name: 'exec_command',
        parameters: { type: 'object' },
      },
    ],
  }
  const bytes = new TextEncoder().encode(
    [
      { message: { thinking: '想一想' } },
      {
        message: {
          tool_calls: [
            {
              function: { name: 'exec_command', arguments: { cmd: 'echo ok' } },
            },
          ],
        },
      },
      { done: true, done_reason: 'stop' },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n'),
  )
  const events: Record<string, unknown>[] = []

  await relayLocalChat(
    ollamaResponse(
      new Response(
        new ReadableStream({
          /** 按单字节发送夹具，验证中文不会损坏。
           * @param controller 原生响应控制器。
           */
          start(controller) {
            for (const byte of bytes) {
              controller.enqueue(new Uint8Array([byte]))
            }

            controller.close()
          },
        }),
      ),
    ),
    body,
    (event) => events.push(event),
  )
  const output = (
    events.find((event) => event.type === 'response.completed')!.response as {
      output: {
        type: string
        summary: { text: string }[]
        arguments: string
        call_id: string
      }[]
    }
  ).output

  assert.equal(output[0].summary[0].text, '想一想')

  assert.deepEqual(JSON.parse(output[1].arguments), { cmd: 'echo ok' })
  const request = ollamaRequest(
    localChatRequest({
      tools: body.tools,
      input: [
        ...output,
        {
          type: 'function_call_output',
          call_id: output[1].call_id,
          output: [
            { type: 'input_text', text: '结果' },
            { type: 'input_text', text: 'ok' },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'input_image', image_url: 'data:image/png;base64,YQ==' },
          ],
        },
      ],
    }),
    32768,
  )

  assert.deepEqual(request.messages[0].tool_calls?.[0].function.arguments, {
    cmd: 'echo ok',
  })

  assert.equal(request.messages[1].tool_name, 'exec_command')

  assert.equal(request.messages[1].content, '结果\nok')

  assert.deepEqual(request.messages.at(-1)?.images, ['YQ=='])

  await assert.rejects(
    relayLocalChat(
      new Response(
        'data: {"choices":[{"delta":{"reasoning":"思考"},"finish_reason":"stop"}]}\n\n',
      ),
      body,
      () => {},
    ),
    new RegExp('未返回有效内容'),
  )
})

test('兼容接口的 CRLF 跨块分隔和 reasoning 字段仍逐条输出，混排正文保持原样', async () => {
  const answer =
    '结果\n```coder-mixed-v1\n{"type":"metric","label":"数量","value":2,"unit":null}\n```'
  const wire = [
    { choices: [{ delta: { reasoning: '整理引用' } }] },
    { choices: [{ delta: { content: answer }, finish_reason: 'stop' }] },
  ]
    .map((event) => 'data: ' + JSON.stringify(event) + '\r\n\r\n')
    .join('')
  const bytes = new TextEncoder().encode(wire)
  const events: Record<string, unknown>[] = []

  await relayLocalChat(
    new Response(
      new ReadableStream({
        /** 用单字节网络块覆盖 CRLF 分隔符与中文字符的边界。
         * @param controller SSE 流控制器。
         */
        start(controller) {
          for (const byte of bytes) {
            controller.enqueue(new Uint8Array([byte]))
          }

          controller.close()
        },
      }),
    ),
    { input: 'test' },
    (event) => events.push(event),
  )

  assert.equal(
    events.find(
      (event) => event.type === 'response.reasoning_summary_text.delta',
    )?.delta,
    '整理引用',
  )

  assert.equal(
    events.find((event) => event.type === 'response.output_text.done')?.text,
    answer,
  )
})
