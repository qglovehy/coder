import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { ApiConnections } from '../src/api/ApiConnections'
import { readLocalModels } from '../src/api/localModels'
import {
  localChatRequest,
  relayLocalChat,
  startLocalChatBridge,
} from '../src/api/localChatBridge'
import { KnowledgeModels } from '../src/services/KnowledgeModels'
import { apiConnectionEnvironment } from '../src/api/environment'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import { RemoteCliConnection } from '../src/websocket/RemoteCliConnection'

const input = {
  name: '本机',
  kind: 'local',
  localProtocol: 'chat_completions',
  type: 'codex',
  model: 'deepseek-r1:8b',
  baseUrl: 'http://192.168.1.3:11434/v1',
  apiKey: '',
}

test('本地配置允许空密钥、局域网及任意模型名，隔离类别、保留历史和版本锁', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-local-store-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ApiConnectionStore(join(root, 'connections.json'))
  const api = new ApiConnections(
    { CODER_CONFIG_DIR: root },
    'test-token',
    8787,
    store,
  )

  t.after(() => api.close())
  const result = await api.save({ ...input, revision: 0 })

  assert.equal(result.connections[0].kind, 'local')

  assert.equal(result.connections[0].keyConfigured, false)

  assert.equal(new ApiConnectionStore(store.file).get(result.id).apiKey, '')

  assert.equal(api.redact(result.id, '正常错误信息'), '正常错误信息')

  const localUsage = await api.usage(result.id)

  assert.equal(localUsage.localModel, true)

  assert.deepEqual(localUsage.apiUsage, {
    unit: 'quota',
    total: null,
    used: null,
    remaining: null,
    unlimited: true,
    expiresAt: null,
  })

  assert.throws(
    () => store.save({ ...input, revision: 0 }),
    new RegExp('已被修改'),
  )

  for (const extra of [
    { localProtocol: 'unknown' },
    { baseUrl: 'file:///private' },
    { baseUrl: 'http://u:p@localhost' },
    { kind: undefined },
    { apiKey: 'has space' },
    { contextWindow: 0 },
    { contextWindow: 4096.5 },
    { contextWindow: '32768' },
  ]) {
    assert.throws(() =>
      store.save({ ...input, ...extra, id: result.id, revision: 1 }),
    )
  }
  const env = apiConnectionEnvironment(store.get(result.id), root, {}, 12345)

  assert.equal(env.CODER_LOCAL_MODEL, '1')

  assert.equal(env.OPENAI_API_KEY, 'local-model')

  assert.match(
    readFileSync(join(env.CODEX_HOME!, 'config.toml'), 'utf8'),
    new RegExp('^web_search = "disabled"$', 'm'),
  )
  const edited = await api.save({
    ...input,
    id: result.id,
    apiKey: 'secret-key',
    revision: 1,
  })

  assert.ok(!JSON.stringify(edited).includes('secret-key'))

  await api.save({ ...input, id: result.id, revision: 2 })

  assert.equal(store.get(result.id).apiKey, 'secret-key')

  await api.save({ ...input, id: result.id, clearApiKey: true, revision: 3 })

  assert.equal(store.get(result.id).apiKey, '')

  await api.remove({ id: result.id, revision: 4 })

  assert.equal(store.list().connections.length, 0)
})

test('模型目录真实读取、去重、过滤无效记录，不跟随重定向或泄露密钥', async () => {
  const result = await readLocalModels(
    { baseUrl: 'http://localhost:11434/v1/', apiKey: '' },
    async (url, options) => {
      assert.equal(String(url), 'http://localhost:11434/v1/models')

      assert.equal(new Headers(options?.headers).has('Authorization'), false)

      assert.equal(options?.redirect, 'error')

      return Response.json({
        data: [
          { id: 'qwen:8b' },
          { id: 'qwen:8b' },
          { id: 'other' },
          {},
          { id: 'bad\n' },
        ],
      })
    },
  )

  assert.deepEqual(result.models, ['qwen:8b', 'other'])

  for (const response of [
    Response.json({ data: [] }),
    Response.json({ data: [] }, { status: 403 }),
    Response.json({ bad: 'secret' }),
    new Response('secret', { status: 500 }),
  ]) {
    await assert.rejects(
      readLocalModels(
        { baseUrl: 'http://localhost/v1', apiKey: 'secret' },
        async () => response,
      ),
      (error: Error) => !error.message.includes('secret'),
    )
  }
})

test('协议转换保留并行工具调用、自由文本工具、图片及工具结果，断流不能成功', async () => {
  const body = {
    input: [
      { role: 'developer', content: '规则' },
      {
        role: 'user',
        content: [
          { type: 'input_image', image_url: 'data:image/png;base64,a' },
        ],
      },
      {
        type: 'custom_tool_call',
        call_id: 'a',
        name: 'apply_patch',
        input: 'patch',
      },
      { type: 'function_call', call_id: 'b', name: 'shell', arguments: '{}' },
      { type: 'custom_tool_call_output', call_id: 'a', output: 'ok' },
      { type: 'function_call_output', call_id: 'b', output: 'ok' },
    ],
    tools: [
      { type: 'custom', name: 'apply_patch' },
      { type: 'function', name: 'shell', parameters: { type: 'object' } },
    ],
  }
  const converted = localChatRequest(body)

  assert.equal(converted.messages[0].role, 'system')

  assert.equal((converted.messages[2].tool_calls as unknown[]).length, 2)

  assert.equal(converted.messages[3].role, 'tool')
  const chunks = [
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'a',
                function: { name: 'apply_patch', arguments: '{"input":' },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { arguments: '"patch"}' } }],
          },
        },
      ],
    },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]
  const events: Record<string, unknown>[] = []

  await relayLocalChat(
    new Response(
      chunks
        .map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n')
        .join('') + 'data: [DONE]\n\n',
    ),
    body,
    (event) => events.push(event),
  )
  const completed = events.find((event) => event.type === 'response.completed')!

  assert.equal(
    (completed.response as { output: { input: string }[] }).output[0].input,
    'patch',
  )

  await assert.rejects(
    relayLocalChat(
      new Response('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n'),
      { input: [] },
      () => {},
    ),
    new RegExp('中断'),
  )
})

test('旧会话中的服务端搜索声明不阻断本地对话，函数搜索工具仍保留', () => {
  const converted = localChatRequest({
    input: '你好',
    tools: [
      { type: 'web_search', name: '' },
      { type: 'web_search_preview', name: '' },
      { type: 'function', name: 'web_search', parameters: { type: 'object' } },
      {
        type: 'function',
        name: 'exec_command',
        parameters: { type: 'object' },
      },
    ],
  })

  assert.deepEqual(
    converted.tools?.map((tool) => tool.function.name),
    ['web_search', 'exec_command'],
  )

  assert.throws(
    () =>
      localChatRequest({
        input: '你好',
        tools: [{ type: 'unknown', name: '' }],
      }),
    new RegExp('不支持工具类型'),
  )
})

test('HTTP 适配器校验私有口令并发送用户所选模型，工具调用完成后可连续对话', async (t) => {
  const requests: Record<string, unknown>[] = []
  const upstream = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(404).end()

      return
    }
    const chunks: Buffer[] = []

    for await (const chunk of req) {
      chunks.push(chunk)
    }

    assert.equal(req.url, '/v1/chat/completions')

    assert.equal(req.headers.authorization, undefined)

    requests.push(JSON.parse(Buffer.concat(chunks).toString()))

    res.writeHead(200, { 'Content-Type': 'text/event-stream' })

    res.end(
      'data: {"choices":[{"delta":{"content":"本地答复"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    )
  })

  upstream.listen(0, '127.0.0.1')

  await once(upstream, 'listening')
  const url =
    'http://127.0.0.1:' + (upstream.address() as { port: number }).port
  const bridge = await startLocalChatBridge({
    ...input,
    kind: 'local',
    localProtocol: 'chat_completions',
    type: 'codex',
    id: ('api-' + 'a'.repeat(32)) as `api-${string}`,
    baseUrl: url + '/v1',
  })

  t.after(() => {
    bridge.close()

    upstream.closeAllConnections()

    upstream.close()
  })

  assert.equal(
    (await fetch(bridge.baseUrl + '/responses', { method: 'POST' })).status,
    401,
  )
  const response = await fetch(bridge.baseUrl + '/responses', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + bridge.apiKey },
    body: JSON.stringify({
      model: 'different:8b',
      input: '你好',
      stream: true,
      reasoning: { effort: 'high' },
      tools: [{ type: 'web_search' }],
    }),
  })
  const text = await response.text()

  assert.match(text, new RegExp('response.output_text.delta'))

  assert.match(text, new RegExp('response.completed'))

  assert.equal(requests[0].model, 'different:8b')

  assert.equal(Object.hasOwn(requests[0], 'reasoning_effort'), false)

  assert.equal(Object.hasOwn(requests[0], 'think'), false)
})

test('会话、笔记和资料库共用本地模型的推理档位，笔记请求使用所选模型和档位', async (t) => {
  let selected: { model: string; think?: string } | undefined
  const upstream = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')

    if (req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          data: [{ id: 'deepseek-r1:8b' }, { id: 'qwen:14b' }],
        }),
      )

      return
    }

    if (req.url === '/api/version') {
      res.end(JSON.stringify({ version: '0.40.22' }))

      return
    }

    if (req.method === 'GET') {
      res.writeHead(404).end()

      return
    }
    let text = ''

    for await (const chunk of req) {
      text += chunk
    }

    const body = JSON.parse(text)

    if (req.url === '/api/show') {
      res.end(
        JSON.stringify(
          body.model === 'qwen:14b'
            ? {
                capabilities: ['completion', 'thinking'],
                thinking: {
                  values: [false, 'off', 'low', 'high', 'xhigh'],
                  default: 'high',
                },
              }
            : { capabilities: ['completion'] },
        ),
      )

      return
    }

    selected = { model: body.model, think: body.think }

    res.end(JSON.stringify({ message: { content: '实际结果' } }))
  })

  upstream.listen(0, '127.0.0.1')

  await once(upstream, 'listening')
  const root = mkdtempSync(join(tmpdir(), 'coder-local-catalog-'))
  const store = new ApiConnectionStore(join(root, 'api-connections.json'))
  const saved = store.save({
    ...input,
    baseUrl:
      'http://127.0.0.1:' +
      (upstream.address() as { port: number }).port +
      '/v1',
    revision: 0,
  })
  const api = new ApiConnections({}, 'test', 8787, store)
  const gateway = new ProviderGateway(
    0,
    'test',
    'codex',
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    api,
  )

  gateway.listen((message, client) =>
    gateway.handle(message, client, async () => ({
      online: true,
      capabilities: [],
    })),
  )

  await gateway.ready()
  const remote = new RemoteCliConnection(
    'ws://127.0.0.1:' + gateway.port,
    'test',
    'codex',
  )

  await remote.open()
  const previous = {
    config: process.env.CODER_CONFIG_DIR,
    local: process.env.CODER_LOCAL_MODEL,
    id: process.env.CODER_API_CONNECTION_ID,
  }

  process.env.CODER_CONFIG_DIR = root

  process.env.CODER_LOCAL_MODEL = '1'

  process.env.CODER_API_CONNECTION_ID = saved.id

  t.after(() => {
    for (const [key, value] of Object.entries({
      CODER_CONFIG_DIR: previous.config,
      CODER_LOCAL_MODEL: previous.local,
      CODER_API_CONNECTION_ID: previous.id,
    })) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }

    api.close()

    upstream.closeAllConnections()

    upstream.close()

    rmSync(root, { recursive: true, force: true })
  })

  t.after(() => {
    remote.close()

    gateway.close()
  })
  const chat = await new CodexAdapter(new CodexRpcClient()).listModels()

  assert.deepEqual(chat, await api.models(saved.id))

  assert.deepEqual(
    chat.map(({ efforts, defaultEffort }) => [efforts, defaultEffort]),
    [
      [[], ''],
      [['off', 'low', 'high', 'xhigh'], 'high'],
    ],
  )
  const catalog = (await remote.request('device.modelCatalog', {})) as {
    provider: string
    models: typeof chat
  }[]

  assert.deepEqual(
    catalog.find((entry) => entry.provider === saved.id)?.models,
    chat,
  )

  assert.deepEqual(
    await remote.request('api.localModels', {
      id: saved.id,
      baseUrl: store.get(saved.id).baseUrl,
    }),
    { models: ['deepseek-r1:8b', 'qwen:14b'] },
  )

  assert.equal(
    api.isStarted(saved.id),
    false,
    '目录读取不启动本地模型的 Codex 子服务',
  )
  const notes = new KnowledgeModels(store)
  const models = await notes.refresh(async () => [
    { provider: saved.id, models: chat },
  ])

  assert.equal(models.length, 2)

  assert.equal(
    await notes.complete(models[1].id, '总结', '资料', 'low'),
    '实际结果',
  )

  assert.deepEqual(selected, { model: 'qwen:14b', think: 'low' })

  assert.equal(notes.destination(models[1].id).local, true)
})

test('本地上下文设置持久化并进入 CLI 压缩窗口，普通 API 不强制改写窗口或搜索', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-local-window-'))

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new ApiConnectionStore(join(root, 'api-connections.json'))
  const saved = store.save({ ...input, contextWindow: 24576, revision: 0 })
  const connection = new ApiConnectionStore(store.file).get(saved.id)
  const environment = apiConnectionEnvironment(connection, root, {}, 0)
  const config = readFileSync(
    join(environment.CODEX_HOME!, 'config.toml'),
    'utf8',
  )

  assert.equal(store.list().connections[0].contextWindow, 24576)

  assert.match(config, new RegExp('^model_context_window = 24576$', 'm'))

  assert.match(
    config,
    new RegExp('^model_auto_compact_token_limit = 19660$', 'm'),
  )
  const apiEnv = apiConnectionEnvironment(
    {
      ...connection,
      kind: undefined,
      contextWindow: undefined,
      localProtocol: undefined,
      apiKey: 'test',
    },
    root,
    {},
    0,
  )

  assert.doesNotMatch(
    readFileSync(join(apiEnv.CODEX_HOME!, 'config.toml'), 'utf8'),
    new RegExp(
      'web_search|model_context_window|model_auto_compact_token_limit',
    ),
  )
})
