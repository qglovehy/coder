import { PersonalAssistant } from '../src/services/PersonalAssistant'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { PluginHarness } from '../../../packages/plugin-harness/src/PluginHarness'
import type { PluginView } from '../../../packages/plugin-sdk/src/index'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js'
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const pluginId = 'mcp-connector'
const { createPlugin } = await import(
  new URL('../../../plugins/mcp-connector/index.mjs', import.meta.url).href
)
const { connectionConfig, importServers } = await import(
  new URL('../../../plugins/mcp-connector/config.mjs', import.meta.url).href
)
const { secretCodec } = await import(
  new URL('../../plugin-host/src/secrets.mjs', import.meta.url).href
)
const { defaultRepairPolicy, repairInstructions, repairPolicyFromForm } =
  await import(
    new URL('../../../plugins/mcp-connector/repair-policy.mjs', import.meta.url)
      .href
  )

test('关闭打包和发布时命令不进入提示词，旧表单保留配置且留空可清除', () => {
  const previous = {
    ...defaultRepairPolicy,
    packageCommand: 'npm run bundle',
    releaseCommand: 'npm run publish:internal',
  }
  const input = {
    instructions: '',
    commit: 'false',
    push: 'false',
    package: 'false',
    release: 'false',
  }
  const disabled = repairPolicyFromForm(input, previous)

  assert.equal(disabled.packageCommand, previous.packageCommand)

  assert.equal(disabled.releaseCommand, previous.releaseCommand)

  assert.doesNotMatch(
    repairInstructions(disabled).join('\n'),
    new RegExp('npm run'),
  )

  const enabled = repairPolicyFromForm(
    { ...input, package: 'true', packageCommand: '', release: 'true' },
    previous,
  )
  const prompt = repairInstructions(enabled).join('\n')

  assert.equal(enabled.packageCommand, undefined)

  assert.match(prompt, new RegExp('查找打包命令'))

  assert.match(
    prompt,
    new RegExp('使用项目设置中的发布命令：npm run publish:internal'),
  )
})

test('开启一键打包发布会关闭单独操作，一键命令只出现一次', () => {
  const input = {
    instructions: '',
    commit: 'false',
    push: 'false',
    package: 'true',
    release: 'true',
    packageRelease: 'true',
    packageCommand: 'npm run bundle',
    releaseCommand: 'npm run publish:internal',
    packageReleaseCommand: 'npm run bundle-and-publish',
  }
  const policy = repairPolicyFromForm(input, defaultRepairPolicy)
  const prompt = repairInstructions(policy).join('\n')

  assert.equal(policy.package, false)

  assert.equal(policy.release, false)

  assert.equal(
    prompt.match(new RegExp('npm run bundle-and-publish', 'g'))?.length,
    1,
  )

  assert.match(prompt, new RegExp('只执行一次'))

  assert.doesNotMatch(
    prompt,
    new RegExp(
      '使用项目设置中的打包命令|使用项目设置中的发布命令|查找打包命令|查找发布命令',
    ),
  )

  const fallback = repairPolicyFromForm(
    { ...input, packageReleaseCommand: '' },
    policy,
  )

  assert.match(
    repairInstructions(fallback).join('\n'),
    new RegExp('查找一键打包发布命令'),
  )

  const packagingOnly = repairPolicyFromForm(
    { ...input, release: 'false', packageRelease: 'false' },
    policy,
  )
  const packagingPrompt = repairInstructions(packagingOnly).join('\n')

  assert.equal(packagingOnly.packageReleaseCommand, input.packageReleaseCommand)

  assert.match(
    packagingPrompt,
    new RegExp('使用项目设置中的打包命令：npm run bundle'),
  )

  assert.doesNotMatch(
    packagingPrompt,
    new RegExp('bundle-and-publish|publish:internal'),
  )
})

/** 等待后台连接及通知完成。
 * @param check 可异步检查的完成条件。
 */
async function eventually(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) {
      return
    }

    await delay(25)
  }

  assert.fail('MCP 后台操作未完成')
}

/** 创建真实独立插件宿主和隔离存储。
 * @param context 测试清理生命周期。
 */
async function fixture(context: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-mcp-connector-'))
  const harness = new PluginHarness({
    directory,
    changed: () => {},
    enqueue: async () => ({}),
  })

  context.after(async () => {
    harness.close()

    await delay(200)

    assert.ok(directory.startsWith(join(tmpdir(), 'coder-mcp-connector-')))

    rmSync(directory, { recursive: true, force: true })
  })

  assert.equal(
    (await harness.list()).find((entry) => entry.manifest.id === pluginId)
      ?.enabled,
    false,
  )

  await harness.request('enable', { pluginId, enabled: true })

  return {
    directory,
    harness,
    /** 模拟用户在插件界面执行管理操作。
     * @param action 插件动作。
     * @param input 当前表单或卡片参数。
     */
    invoke: (action: string, input: object = {}) =>
      harness.request<PluginView>('invoke', { pluginId, action, input }),
    /** 读取当前启用工具列表。 */
    tools: () =>
      harness.request<{ name: string; description: string }[]>('tools'),
  }
}

test('配置校验：HTTP、旧 SSE、stdio、认证头及完整导入校验', () => {
  assert.equal(
    connectionConfig({ command: 'node', env: { PRIVATE_KEY: 'line1\nline2' } })
      .env.PRIVATE_KEY,
    'line1\nline2',
  )

  assert.throws(
    () => createPlugin({ load: () => false }),
    new RegExp('数据损坏'),
  )

  assert.equal(
    connectionConfig({ url: 'http://127.0.0.1:47821/mcp' }).type,
    'http',
  )

  assert.equal(
    connectionConfig({ type: 'sse', url: 'https://example.com/sse' }).type,
    'sse',
  )

  assert.equal(
    connectionConfig({ command: 'node', args: ['server.mjs'] }).type,
    'stdio',
  )

  assert.throws(
    () => connectionConfig({ url: 'file:///test' }),
    new RegExp('HTTP'),
  )

  assert.throws(
    () => connectionConfig({ url: 'http://user:password@example.com' }),
    new RegExp('认证'),
  )

  assert.throws(
    () => connectionConfig({ command: 'node', args: 'server.mjs' }),
    new RegExp('数组'),
  )

  assert.throws(
    () =>
      connectionConfig({
        url: 'http://localhost',
        headers: { Authorization: 'bad\nheader' },
      }),
    new RegExp('格式'),
  )

  assert.throws(
    () => connectionConfig({ url: 'http://localhost', timeoutSeconds: 9 }),
    new RegExp('超时'),
  )

  assert.throws(
    () =>
      importServers(
        '{"mcpServers":{"ok":{"command":"node"},"bad":{"type":"unknown"}}}',
      ),
    new RegExp('支持'),
  )

  assert.throws(() => importServers('broken'), new RegExp('JSON'))
})

test('连接表单拒绝将 TOML 或令牌填入请求头，提示正确字段且不保存失败配置', async () => {
  let writes = 0
  const plugin = createPlugin({
    load: () => [],
    save: () => {
      writes++
    },
    seal: JSON.stringify,
    unseal: JSON.parse,
    changed: () => {},
  })

  try {
    for (const headers of [
      'test-token',
      '[mcp_servers.api_workbench]\nurl = "http://127.0.0.1:47821/mcp"\nhttp_headers = { Authorization = "Bearer test-token" }',
    ]) {
      await assert.rejects(
        plugin.invoke('save', {
          name: 'API Workbench',
          type: 'http',
          url: 'http://127.0.0.1:47821/mcp',
          headers,
        }),
        new RegExp('其他请求头须为 JSON 对象.*Bearer 令牌.*留空'),
      )
    }

    assert.equal(writes, 0)

    assert.equal(plugin.view().cards[0].title, '暂无 MCP 服务')
  } finally {
    await plugin.stop()
  }
})

test('凭据密文：跨插件不可解密、篡改拒绝、缺失密钥不回退明文', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-mcp-secrets-'))

  context.after(() => {
    assert.ok(directory.startsWith(join(tmpdir(), 'coder-mcp-secrets-')))

    rmSync(directory, { recursive: true, force: true })
  })
  const codec = secretCodec(directory, 'a')
  const encrypted = codec.seal({ token: 'private-token' })

  assert.doesNotMatch(encrypted, new RegExp('private-token'))

  assert.deepEqual(codec.unseal(encrypted), { token: 'private-token' })

  assert.throws(() => secretCodec(directory, 'b').unseal(encrypted))

  assert.throws(() => codec.unseal(encrypted.slice(0, -4) + 'AAAA'))

  rmSync(join(directory, 'secrets.key'))

  assert.throws(() => codec.unseal(encrypted))
})

test('导入校验和写盘失败不创建服务，清除认证保留业务配置并停用', async () => {
  let state: unknown = null
  let fail = true
  const plugin = createPlugin({
    load: () => state,
    save: (value: unknown) => {
      if (fail) {
        throw new Error('disk full')
      }

      state = value
    },
    seal: JSON.stringify,
    unseal: JSON.parse,
    changed: () => {},
  })

  try {
    await assert.rejects(
      plugin.invoke('import', {
        json: JSON.stringify({
          mcpServers: {
            valid: { url: 'http://127.0.0.1:1/mcp' },
            invalid: { type: 'unsupported' },
          },
        }),
      }),
      new RegExp('支持'),
    )

    assert.equal(state, null)

    await assert.rejects(
      plugin.invoke('save', {
        type: 'http',
        name: 'offline',
        url: 'http://127.0.0.1:1/mcp',
      }),
      new RegExp('disk full'),
    )

    assert.equal(plugin.view().cards[0].title, '暂无 MCP 服务')

    fail = false
    const view = await plugin.invoke('save', {
      type: 'http',
      name: 'offline',
      url: 'http://127.0.0.1:1/mcp',
      token: 'private-token',
    })
    const id = view.cards[0].id

    await plugin.invoke('clear-auth', { id })

    const cleared = await plugin.invoke('clear-auth', { id, confirmed: true })

    assert.equal(cleared.cards[0].status, '已停用')

    const stored = state as unknown as { connection: string }[]

    assert.ok(Array.isArray(stored), '服务配置已落盘')

    assert.deepEqual(JSON.parse(stored[0].connection).headers, {})

    assert.equal(JSON.parse(stored[0].connection).url, 'http://127.0.0.1:1/mcp')
  } finally {
    await plugin.stop()
  }
})

test('真实 HTTP：认证、分页发现、SSE 结果、结构化错误、工具开关及加密持久化', async (context) => {
  let authenticated = 0
  const description = 'HTTP tool\n' + '接口说明。'.repeat(80) + '搜索标记'
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer test-secret') {
      response.writeHead(401).end()

      return
    }

    authenticated++

    if (request.method !== 'POST') {
      response.writeHead(405).end()

      return
    }
    let body = ''

    for await (const chunk of request) {
      body += chunk
    }
    const message = JSON.parse(body)

    if (message.id === undefined) {
      response.writeHead(202).end()

      return
    }
    const result =
      message.method === 'initialize'
        ? {
            protocolVersion: message.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'test-http', version: '1' },
          }
        : message.method === 'tools/list'
          ? {
              tools: [
                {
                  name: message.params?.cursor ? 'second.tool' : 'first.tool',
                  description: message.params?.cursor ? undefined : description,
                  inputSchema: { type: 'object' },
                },
              ],
              ...(message.params?.cursor ? {} : { nextCursor: 'page2' }),
            }
          : {
              content: [
                { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
                { type: 'text', text: 'business failure' },
              ],
              structuredContent: { ok: false },
              isError: true,
            }

    if (message.method === 'tools/call') {
      response
        .writeHead(200, { 'Content-Type': 'text/event-stream' })
        .end(
          'event: message\ndata: ' +
            JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) +
            '\n\n',
        )
    } else {
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    }
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  context.after(() => {
    server.closeAllConnections()

    server.close()
  })
  const { port } = server.address() as { port: number }
  const { harness, invoke, tools, directory } = await fixture(context)
  const input = {
    type: 'http',
    name: '接口工作台',
    url: `http://127.0.0.1:${port}/mcp`,
    token: 'test-secret',
    timeoutSeconds: '180',
    _coderOperationId: 'same-operation',
  }
  const saved = await invoke('save', input)
  const id = saved.cards![0].id

  await eventually(async () => (await tools()).length === 2)

  const discovered = await tools()

  assert.match(
    discovered[0].name,
    new RegExp('^mcp-connector__[A-Za-z][\\w-]{0,63}$'),
  )

  assert.match(
    discovered[0].description,
    new RegExp('接口工作台.*first.tool', 's'),
  )

  const collapsed = await harness.request<PluginView>('view', { pluginId })

  assert.equal(collapsed.cards![0].disclosure?.content, undefined)

  const expanded = await invoke('tools', { id })
  const toolCards = expanded.cards![0].disclosure?.content?.cards

  assert.equal(expanded.cards![0].title, '接口工作台')

  assert.deepEqual(
    toolCards?.map(({ title, text }) => [title, text]),
    [
      ['first.tool', description],
      ['second.tool', ''],
    ],
  )

  assert.deepEqual(
    (
      await invoke('tools', { id, query: '搜索标记' })
    ).cards![0].disclosure?.content?.cards?.map((card) => card.title),
    ['first.tool'],
  )

  assert.equal((await invoke('home')).cards![0].disclosure?.content, undefined)

  const result = await harness.request<{
    _coderMcpResult: {
      content: { type: string }[]
      structuredContent: object
      isError: boolean
    }
  }>('tool.call', { name: discovered[0].name, arguments: {} })

  assert.equal(result._coderMcpResult.isError, true)

  assert.equal(result._coderMcpResult.content[0].type, 'image')

  assert.deepEqual(result._coderMcpResult.structuredContent, { ok: false })

  assert.ok(authenticated >= 4)

  await invoke('save', input)

  assert.equal(
    (await harness.request<PluginView>('view', { pluginId })).cards!.length,
    1,
    '重复提交不会重复创建',
  )

  const editing = await invoke('edit', { id })

  assert.doesNotMatch(
    JSON.stringify(editing),
    new RegExp('test-secret|Bearer test-secret'),
  )

  assert.doesNotMatch(
    readFileSync(join(directory, 'data/mcp-connector.json'), 'utf8'),
    new RegExp('test-secret|127\\.0\\.0\\.1'),
  )

  await invoke('save', { id, name: '接口工作台', timeoutSeconds: '180' })

  await eventually(async () => (await tools()).length === 2)

  assert.equal(
    (await tools())[0].name,
    discovered[0].name,
    '编辑和重连后名称稳定',
  )

  await invoke('toggle-tool', { id, tool: 'first.tool', enabled: false })

  assert.equal((await tools()).length, 1)

  await assert.rejects(
    harness.request('tool.call', { name: discovered[0].name, arguments: {} }),
    new RegExp('不可用'),
  )

  await invoke('toggle', { id, enabled: false })

  assert.equal((await tools()).length, 0)

  await invoke('toggle', { id, enabled: true })

  await eventually(async () => (await tools()).length === 1)

  await invoke('remove', { id })

  assert.equal((await tools()).length, 1, '删除需要明确确认')

  await invoke('remove', { id, confirmed: true })

  assert.equal((await tools()).length, 0)
})

test('真实 stdio：环境变量、动态工具、并发取消、单个服务失败不影响其他服务', async (context) => {
  const { harness, invoke, tools } = await fixture(context)
  const config = {
    mcpServers: {
      stdio: {
        command: process.execPath,
        args: [
          fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url)),
        ],
        env: { MCP_TEST_VALUE: 'provided-env' },
        cwd: tmpdir(),
      },
      offline: { url: 'http://127.0.0.1:1/mcp' },
    },
  }

  const saved = await invoke('import', {
    json: JSON.stringify(config),
    _coderOperationId: 'import-once',
  })
  const id = saved.cards!.find((entry) => entry.title === 'stdio')!.id

  await eventually(async () => (await tools()).length === 1)

  const name = (await tools())[0].name
  const called = await harness.request('tool.call', {
    name,
    arguments: { change: true },
  })

  assert.match(JSON.stringify(called), new RegExp('provided-env'))

  await eventually(async () => (await tools()).length === 2)

  const pending = harness.request('tool.call', {
    name,
    arguments: { wait: 10000 },
    requestId: 'cancel-test',
  })
  const rejected = assert.rejects(pending, new RegExp('取消'))

  await delay(100)

  assert.equal((await tools()).length, 2, '长任务不会阻塞工具发现')

  await harness.request('tool.cancel', { requestId: 'cancel-test' })

  await rejected

  assert.match(
    JSON.stringify(await harness.request('tool.call', { name, arguments: {} })),
    new RegExp('provided-env'),
  )

  await harness.request('tool.cancel', { requestId: 'cancel-before-call' })

  await assert.rejects(
    harness.request('tool.call', {
      name,
      arguments: {},
      requestId: 'cancel-before-call',
    }),
    new RegExp('取消'),
  )

  await invoke('toggle', { id, enabled: false })

  assert.equal((await tools()).length, 0)
})

test('真实旧版 SSE：GET 与 POST 均携带认证并可发现和调用工具', async (context) => {
  const mcp = new Server(
    { name: 'old-sse', version: '1' },
    { capabilities: { tools: {} } },
  )

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'sse-tool',
        description: 'old SSE tool',
        inputSchema: { type: 'object' },
      },
    ],
  }))

  mcp.setRequestHandler(CallToolRequestSchema, async () => ({
    content: [{ type: 'text', text: 'old-sse-result' }],
  }))
  let transport: SSEServerTransport | undefined
  const methods = new Set<string>()
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer sse-secret') {
      response.writeHead(401).end()

      return
    }

    methods.add(request.method!)

    if (request.method === 'GET') {
      transport = new SSEServerTransport('/messages', response)

      await mcp.connect(transport)
    } else if (request.method === 'POST' && transport) {
      await transport.handlePostMessage(request, response)
    } else {
      response.writeHead(405).end()
    }
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  context.after(async () => {
    await mcp.close()

    server.closeAllConnections()

    server.close()
  })
  const { port } = server.address() as { port: number }
  const { harness, invoke, tools } = await fixture(context)

  await invoke('save', {
    type: 'sse',
    name: '旧 SSE',
    url: `http://127.0.0.1:${port}/sse`,
    token: 'sse-secret',
    timeoutSeconds: '180',
  })

  await eventually(async () => (await tools()).length === 1)

  assert.match(
    JSON.stringify(
      await harness.request('tool.call', {
        name: (await tools())[0].name,
        arguments: {},
      }),
    ),
    new RegExp('old-sse-result'),
  )

  assert.deepEqual([...methods].sort(), ['GET', 'POST'])
})

test(
  '真实长任务超过旧 45 秒限制，期间其他调用与管理仍正常',
  { timeout: 60000 },
  async (context) => {
    const { harness, invoke, tools } = await fixture(context)

    await invoke('import', {
      json: JSON.stringify({
        mcpServers: {
          slow: {
            command: process.execPath,
            args: [
              fileURLToPath(
                new URL('./fixtures/mcp-server.mjs', import.meta.url),
              ),
            ],
          },
        },
      }),
    })

    await eventually(async () => (await tools()).length === 1)
    const name = (await tools())[0].name
    const long = harness.request('tool.call', {
      name,
      arguments: { wait: 46000 },
    })

    await delay(100)

    assert.ok(
      await harness.request('tool.call', {
        name,
        arguments: { text: '并发调用' },
      }),
    )

    assert.equal((await tools()).length, 1)

    assert.match(JSON.stringify(await long), new RegExp('46000'))

    assert.equal((await tools()).length, 1)
  },
)

test('重启恢复加密连接和工具开关，插件停用释放 stdio 子进程', async (context) => {
  const { harness, invoke, tools, directory } = await fixture(context)
  const saved = await invoke('import', {
    json: JSON.stringify({
      mcpServers: {
        persisted: {
          command: process.execPath,
          args: [
            fileURLToPath(
              new URL('./fixtures/mcp-server.mjs', import.meta.url),
            ),
          ],
          env: { MCP_TEST_VALUE: 'persistent-secret' },
        },
      },
    }),
  })
  const id = saved.cards![0].id

  await eventually(async () => (await tools()).length === 1)
  const originalName = (await tools())[0].name

  await invoke('toggle-tool', { id, tool: 'echo.with.dot', enabled: false })

  harness.close()

  await delay(200)

  const restored = new PluginHarness({
    directory,
    changed: () => {},
    enqueue: async () => ({}),
  })

  try {
    await eventually(async () => {
      const view = await restored.request<PluginView>('view', { pluginId })

      return view.cards![0].status === '已连接 · 0 个工具'
    })

    await restored.request('invoke', {
      pluginId,
      action: 'toggle-tool',
      input: { id, tool: 'echo.with.dot', enabled: true },
    })

    assert.equal(
      (await restored.request<{ name: string }[]>('tools'))[0].name,
      originalName,
    )

    const result = await restored.request<{
      _coderMcpResult: { content: { text: string }[] }
    }>('tool.call', { name: originalName, arguments: {} })
    const payload = JSON.parse(result._coderMcpResult.content[0].text)

    assert.equal(payload.env, 'persistent-secret')

    await restored.request('enable', { pluginId, enabled: false })

    await eventually(() => {
      try {
        process.kill(payload.pid, 0)

        return false
      } catch {
        return true
      }
    })
  } finally {
    restored.close()

    await delay(200)
  }
})

test('小 R 查询 MCP 线上 BUG，撤销后拒绝旧调用', async (t) => {
  const { harness, invoke, directory, tools } = await fixture(t)
  const saved = await invoke('import', {
    json: JSON.stringify({
      mcpServers: {
        issues: {
          command: process.execPath,
          args: [
            fileURLToPath(
              new URL('./fixtures/mcp-server.mjs', import.meta.url),
            ),
          ],
        },
      },
    }),
  })
  const id = saved.cards!.find((entry) => entry.title === 'issues')!.id

  await eventually(async () => (await tools()).length === 1)
  const catalog = () =>
    harness.request<{ readTools: { name: string }[] }>('assistant.toolCatalog')

  assert.deepEqual((await catalog()).readTools, [])
  const grant = { id, tool: 'echo.with.dot' }

  await invoke('toggle-assistant-read', { ...grant, enabled: true })
  const [{ name }] = (await catalog()).readTools
  const readTool = { tool: name, arguments: { query: 'production bugs' } }
  const agent = new PersonalAssistant(
    join(directory, 'assistant.json'),
    {
      list: () => [{ id: 'model', label: 'model' }],
      complete: async (_id, _prompt, input) => {
        assert.equal(JSON.parse(input).toolCatalog.readTools[0].name, name)

        return JSON.stringify({ readTool })
      },
    },
    () => {},
    harness,
  )

  t.after(() => agent.close())

  agent.apply({
    kind: 'send',
    requestId: crypto.randomUUID(),
    revision: 0,
    session: crypto.randomUUID(),
    fallback: { id: 'model', effort: '' },
    text: '查询线上有哪些 BUG',
  })

  await eventually(() => Boolean(agent.state().turns[0]?.reply))

  assert.equal(agent.state().turns[0].reply, 'BUG-42 登录失败')

  await invoke('toggle-assistant-read', { ...grant, enabled: false })

  assert.deepEqual((await catalog()).readTools, [])

  await assert.rejects(harness.request('assistant.readTool', readTool))
})
