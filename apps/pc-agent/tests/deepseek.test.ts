import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import type {
  RemoteMessage,
  RemotePromptQueue,
  RemoteTurn,
  RemoteUsage,
} from '@coder/protocol/remote'
import { AcpSessions } from '../src/acp/AcpSessions'
import { AcpRuntime } from '../src/acp/AcpRuntime'
import { DeepCodeAdapter } from '../src/deepseek/DeepCodeAdapter'
import { ComputerUseRecords } from '../src/services/ComputerUseRecords'
import { computerUseServers } from '../src/config/computerUse'
import { pluginServers } from '../../../packages/plugin-harness/src/cli'
import { DeepCodeUsage } from '../src/deepseek/DeepCodeUsage'
import {
  deepcodeBinary,
  deepcodeConfiguration,
  deepcodeSettings,
} from '../src/deepseek/config'
import { deepcodeBilling } from '../src/deepseek/DeepCodeBilling'
import { nativeSessions } from '../src/deepseek/DeepCodeHistory'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import { AttachmentStore } from '../src/services/AttachmentStore'
import { agentRestartEnvironment } from '../src/services/AgentRestart'

const cli = fileURLToPath(
  new URL('./fixtures/deepcode-cli.mjs', import.meta.url),
)
const modelResponse = {
  data: [
    {
      id: 'deepseek-flash',
      context_window: 1048576,
      effort: {
        supported_levels: ['low', 'high', 'max'],
        default_level: 'high',
      },
    },
    {
      id: 'deepseek-v4-pro',
      context_window: 1048576,
      effort: {
        supported_levels: ['high', 'max'],
        default_level: 'high',
      },
    },
  ],
}
const fakeFetch: typeof fetch = async (input) =>
  new Response(
    JSON.stringify(
      String(input).endsWith('/models')
        ? modelResponse
        : {
            is_available: true,
            balance_infos: [
              {
                currency: 'CNY',
                total_balance: '1.2345',
                granted_balance: '0.2345',
                topped_up_balance: '1.00',
              },
            ],
          },
    ),
    { status: 200 },
  )

test('桌面 MCP 合并前拒绝损坏配置，不覆盖原有服务配置', (context) => {
  const app = fixture(context)
  const directory = join(app.configuration.cliDirectory, '.deepcode')

  mkdirSync(directory, { recursive: true })
  const file = join(directory, 'settings.json')

  for (const value of [null, [], 'invalid']) {
    const original = JSON.stringify({ mcpServers: value })

    writeFileSync(file, original)

    assert.throws(() => deepcodeSettings(app.configuration), new RegExp('mcpServers'))

    assert.equal(readFileSync(file, 'utf8'), original)
  }
})

test('重启释放从 Deep Code 配置继承的旧路径，同时保留单独指定的外部路径', (context) => {
  const app = fixture(context)
  const previous = process.env.CODER_CONFIG_DIR

  process.env.CODER_CONFIG_DIR = app.root

  writeFileSync(join(app.root, 'agent.env'), '')

  writeFileSync(
    join(app.root, 'agent.deepseek.env'),
    'DEEPCODE_BIN=' + JSON.stringify(cli.replaceAll('\\', '/')) + '\n',
  )

  try {
    const inherited = agentRestartEnvironment({
      DEEPCODE_BIN: cli.replaceAll('\\', '/'),
    })

    assert.equal(inherited.DEEPCODE_BIN, undefined)
    const explicit = agentRestartEnvironment({
      DEEPCODE_BIN: join(app.root, 'external-cli.mjs'),
    })

    assert.equal(explicit.DEEPCODE_BIN, join(app.root, 'external-cli.mjs'))
  } finally {
    if (previous === undefined) {
      delete process.env.CODER_CONFIG_DIR
    } else {
      process.env.CODER_CONFIG_DIR = previous
    }
  }
})

/** Create a real exec subprocess and isolated account without using production configuration.
 * @param context Test lifecycle responsible for closing owned processes and removing temporary files.
 * @param overrides Optional dedicated CLI environment overrides.
 */
function fixture(context: TestContext, overrides: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), 'coder-deepseek-'))
  const configuration = deepcodeConfiguration(
    {
      ...process.env,
      CODER_CONFIG_DIR: root,
      DEEPCODE_BIN: cli,
      DEEPCODE_API_KEY: 'sk-fixture-only-key',
      ...overrides,
    },
    'test-token',
  )
  const sessions = new AcpSessions(join(root, 'sessions'), 'Deep Code')
  const adapter = new DeepCodeAdapter(configuration, sessions, fakeFetch)

  context.after(async () => {
    adapter.close()

    await new Promise((resolveWait) => setTimeout(resolveWait, 150))

    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep))

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100,
    })
  })

  return { root, configuration, sessions, adapter }
}

/** Await an actual terminal event from a native process.
 * @param adapter Adapter publishing remote events.
 */
function completed(adapter: DeepCodeAdapter): Promise<RemoteTurn> {
  return new Promise((resolveTurn, reject) => {
    const timeout = setTimeout(() => {
      adapter.off('event', listener)

      reject(new Error('Deep Code task timed out'))
    }, 5000)
    const listener = (action: string, payload: { turn: RemoteTurn }) => {
      if (action === 'turn.completed') {
        clearTimeout(timeout)

        adapter.off('event', listener)

        resolveTurn(payload.turn)
      }
    }

    adapter.on('event', listener)
  })
}

test('Deep Code 真实子进程保留原生会话、重启恢复、自动压缩及本机计费统计', async (context) => {
  const app = fixture(context, {
    CODER_HOST_PROXY: 'http://host.docker.internal:7890',
    HTTP_PROXY: 'http://host.docker.internal:7890',
    https_proxy: 'http://host.docker.internal:7890',
    NODE_USE_ENV_PROXY: '1',
  })

  assert.equal(app.configuration.environment.CODER_HOST_PROXY, undefined)

  assert.equal(app.configuration.environment.HTTP_PROXY, undefined)

  assert.equal(app.configuration.environment.https_proxy, undefined)

  assert.equal(app.configuration.environment.NODE_USE_ENV_PROXY, undefined)

  assert.equal(app.configuration.environment.NO_PROXY, '*,127.0.0.1,localhost,::1')

  mkdirSync(join(app.configuration.cliDirectory, '.deepcode'), {
    recursive: true,
  })

  writeFileSync(
    join(app.configuration.cliDirectory, '.deepcode/settings.json'),
    JSON.stringify({
      mcpServers: { existing: { command: 'existing-server', args: [] } },
    }),
  )

  await app.adapter.initialize()
  const session = app.sessions.create('project', app.root, '')
  let pending = completed(app.adapter)

  app.adapter.start(session, 'first', [], 'deepseek-flash', 'max')
  const first = await pending

  assert.equal(first.status, 'completed')

  assert.ok(first.items.some((item) => item.type === 'reasoning'))

  assert.equal(
    first.items.filter((item) => item.type === 'agentMessage').length,
    1,
  )
  const nativeId = session.acpSessionId

  assert.match(nativeId, new RegExp('^[a-f\\d-]{36}$'))

  app.adapter.close()
  const sessions = new AcpSessions(join(app.root, 'sessions'), 'Deep Code')
  const restored = new DeepCodeAdapter(app.configuration, sessions, fakeFetch)

  context.after(() => restored.close())

  await restored.initialize()

  pending = completed(restored)

  restored.start(
    sessions.get(session.id),
    'COMPACT second',
    [],
    'deepseek-flash',
  )
  const second = await pending

  assert.equal(second.status, 'completed')

  assert.equal(sessions.get(session.id).acpSessionId, nativeId)

  assert.ok(
    second.items.some(
      (item) =>
        item.type === 'contextCompaction' && item.status === 'completed',
    ),
  )

  assert.equal(sessions.get(session.id).context?.usedTokens, 8)

  assert.equal(sessions.get(session.id).context?.contextWindow, 1048576)
  const billing = deepcodeBilling(app.configuration.cliDirectory, true)

  assert.equal(billing.models[0].requests, 2)

  assert.equal(billing.models[0].cacheMiss, 600)

  assert.equal(billing.models[0].reasoning, 80)

  assert.equal(
    billing.models[0].estimatedMin,
    (400 * 0.003 + 600 * 0.15 + 200 * 0.6) / 1_000_000,
  )

  assert.equal(restored.canCompact(), false)

  const generated = JSON.parse(
    readFileSync(
      join(
        app.configuration.cliDirectory,
        'conversations',
        session.id,
        '.deepcode/settings.json',
      ),
      'utf8',
    ),
  )

  assert.deepEqual(generated.permissions, {
    defaultMode: 'allowAll',
    allow: [],
    ask: [],
    deny: [],
  })

  assert.deepEqual(generated.mcpServers, {
    existing: { command: 'existing-server', args: [] },
    ...computerUseServers(process.platform, session.id),
    ...pluginServers(),
  })

  const selected = sessions.get(session.id)

  selected.permissionMode = 'ask'

  assert.throws(
    () => restored.start(selected, 'do not run', []),
    new RegExp('不支持远程工具审批'),
  )
})

test('Deep Code 原生引擎开放压缩按钮，自动压缩后继续，手动压缩不新增用户任务且保留会话', async (context) => {
  const app = fixture(context, {
    DEEPCODE_BIN: fileURLToPath(
      new URL('./fixtures/deepcode-native/cli.mjs', import.meta.url),
    ),
  })
  const registry = new ProjectRegistry([
    { id: 'project', name: '项目', path: app.root },
  ])
  const gateway = new ProviderGateway(0, 'test-token', 'deepseek', {})
  const runtime = new AcpRuntime(
    app.adapter,
    registry,
    gateway,
    new AttachmentStore(join(app.root, 'attachments')),
  )

  context.after(() => {
    runtime.close()

    gateway.close()
  })

  await runtime.initialize()

  assert.equal(app.adapter.canCompact(), true)
  const session = app.sessions.create('project', app.root, '')
  const client = { threads: new Set([session.id]) } as Parameters<
    typeof runtime.handle
  >[1]
  const scope = { projectId: 'project', threadId: session.id }
  const request = (
    action: string,
    payload: typeof scope & { id?: string } = scope,
  ) => runtime.handle({ version: 1, type: 'request', action, payload }, client)
  const status = (await request('device.status')) as { capabilities: string[] }

  assert.ok(status.capabilities.includes('thread.compact'))

  assert.ok(status.capabilities.includes('promptQueue.compact'))
  let pending = completed(app.adapter)

  app.adapter.start(session, 'AUTO 用户任务', [])
  const automatic = await pending

  assert.equal(automatic.status, 'completed')

  assert.equal(
    automatic.items.filter((item) => item.type === 'userMessage').length,
    1,
  )

  assert.equal(
    automatic.items.filter((item) => item.type === 'contextCompaction').length,
    1,
  )

  assert.equal(
    automatic.items.find((item) => item.type === 'contextCompaction')?.status,
    'completed',
  )
  const nativeId = session.acpSessionId

  pending = completed(app.adapter)

  await request('thread.compact')

  await assert.rejects(request('thread.compact'), new RegExp('结束当前任务'))
  const manual = await pending

  assert.equal(manual.status, 'completed')

  assert.equal(
    manual.items.some((item) => item.type === 'userMessage'),
    false,
  )

  assert.equal(session.acpSessionId, nativeId)

  assert.equal(session.context?.usedTokens, 8)

  await assert.rejects(
    request('thread.compact', { ...scope, projectId: 'other' }),
    new RegExp('项目'),
  )

  pending = completed(app.adapter)

  app.adapter.start(session, '先完成原任务', [])

  const queued = (await request('promptQueue.compact', {
    ...scope,
    id: 'queued-compact',
  })) as RemotePromptQueue

  assert.equal(queued.entries[0].kind, 'compact')

  assert.equal(queued.entries[0].status, 'pending')

  assert.equal((await pending).status, 'completed')

  const compacted = await completed(app.adapter)

  assert.equal(compacted.status, 'completed')

  assert.ok(compacted.items.some((item) => item.type === 'contextCompaction'))

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(
    ((await request('promptQueue.read')) as RemotePromptQueue).entries,
    [],
  )
})

test('原生压缩失败保留历史和真实错误，超限错误用服务端计数更新上下文', async (context) => {
  const app = fixture(context, {
    DEEPCODE_BIN: fileURLToPath(
      new URL('./fixtures/deepcode-native/cli.mjs', import.meta.url),
    ),
    DEEPCODE_TEST_COMPACT_FAIL: '1',
  })

  await app.adapter.initialize()
  const session = app.sessions.create('project', app.root, '')
  let pending = completed(app.adapter)

  app.adapter.start(session, 'OVERFLOW', [])

  assert.equal((await pending).status, 'failed')

  assert.equal(session.context?.usedTokens, 1152365)

  assert.equal(session.context?.contextWindow, 1048576)
  const nativeId = session.acpSessionId

  pending = completed(app.adapter)

  app.adapter.start(session, '', [], undefined, undefined, true)
  const failure = await pending

  assert.equal(failure.status, 'failed')

  assert.match(failure.error || '', new RegExp('摘要服务不可用'))

  assert.equal(session.acpSessionId, nativeId)

  assert.equal(
    failure.items.find((item) => item.type === 'contextCompaction')?.status,
    'failed',
  )
})

test('Deep Code 原生工具结果生成可读取截图并持久化至历史，不广播图片正文', async (context) => {
  const image =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const app = fixture(context, { DEEPCODE_TEST_COMPUTER_IMAGE: image })
  const attachments = new AttachmentStore(join(app.root, 'screenshots'))
  const recorder = new ComputerUseRecords(attachments, 'deepseek')

  app.adapter.computerUse = recorder

  context.after(() => {
    recorder.close()

    attachments.close()
  })

  await app.adapter.initialize()
  const session = app.sessions.create('project', app.root, '')
  const pending = completed(app.adapter)

  app.adapter.start(session, '查看屏幕', [])
  const turn = await pending
  const item = turn.items.find((entry) => entry.attachments?.length)!

  assert.equal(item.status, 'completed')

  assert.equal(
    attachments.read('project', { id: item.attachments![0].id, offset: 0 })
      .data,
    image,
  )

  assert.doesNotMatch(JSON.stringify(turn), new RegExp(image.slice(0, 24)))
  const restored = new AcpSessions(join(app.root, 'sessions'), 'Deep Code').get(
    session.id,
  )

  assert.deepEqual(
    restored.turns[0].items.find((entry) => entry.id === item.id)?.attachments,
    item.attachments,
  )
})

test('M4 会话的自定义 Chat 接入沿用用户指定的思考强度', async (context) => {
  const model = 'MiniMax-M4'
  const app = fixture(context, {
    DEEPCODE_MODEL: model,
    DEEPCODE_BASE_URL: 'http://127.0.0.1:43210/v1',
  })

  await app.adapter.initialize()

  assert.deepEqual(app.adapter.listModels()[0].efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  const session = app.sessions.create('project', app.root, '')
  const pending = completed(app.adapter)

  app.adapter.start(session, 'check model', [], model, 'medium')

  assert.equal((await pending).status, 'completed')
  const home = join(app.configuration.cliDirectory, 'conversations', session.id)
  const call = JSON.parse(readFileSync(join(home, '.deepcode/fixture-invocations.jsonl'), 'utf8'))

  assert.equal(call.effort, 'medium')
})

test('同一原生会话 Flash 与 Pro 来回切换使用每轮选择的模型和推理档位', async (context) => {
  const app = fixture(context)

  await app.adapter.initialize()
  const session = app.sessions.create('project', app.root, '')
  const selections = [
    { model: 'deepseek-flash', effort: 'low' },
    { model: 'deepseek-v4-pro', effort: 'max' },
    { model: 'deepseek-flash', effort: 'high' },
  ]
  let nativeId = ''

  for (const { model, effort } of selections) {
    const pending = completed(app.adapter)

    app.adapter.start(session, 'check model', [], model, effort)

    assert.equal((await pending).status, 'completed')

    nativeId ||= session.acpSessionId

    assert.equal(session.acpSessionId, nativeId)
  }
  const home = join(app.configuration.cliDirectory, 'conversations', session.id)
  const calls = readFileSync(
    join(home, '.deepcode/fixture-invocations.jsonl'),
    'utf8',
  )
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))

  assert.deepEqual(
    calls,
    selections.map((selection, index) => ({
      ...selection,
      thinking: 'true',
      resume: index === 0 ? null : nativeId,
    })),
  )
  const usage = nativeSessions(home)[0].entry.usagePerModel as Record<
    string,
    { total_reqs: number }
  >

  assert.equal(usage['deepseek-flash'].total_reqs, 2)

  assert.equal(usage['deepseek-v4-pro'].total_reqs, 1)
})

test('Deep Code 终端交互失败不伪装成功，保留原生会话供下一次恢复', async (context) => {
  const app = fixture(context)

  await app.adapter.initialize()
  const session = app.sessions.create('project', app.root, '')
  const pending = completed(app.adapter)

  app.adapter.start(session, 'FAIL', [])
  const turn = await pending

  assert.equal(turn.status, 'failed')

  assert.match(turn.error || '', new RegExp('终端交互'))

  assert.ok(session.acpSessionId)

  assert.throws(() => app.adapter.steer(), new RegExp('不支持'))

  assert.throws(
    () => app.adapter.validateSettings('deepseek-flash', '', true),
    new RegExp('Fast'),
  )
})

test('Deep Code 停止精确匹配的任务且不丢失原生会话', async (context) => {
  const app = fixture(context)

  await app.adapter.initialize()
  const session = app.sessions.create('project', app.root, '')
  const pending = completed(app.adapter)
  const turn = app.adapter.start(session, 'WAIT', [])

  assert.throws(() => app.adapter.interrupt(session.id, 'other-turn'), new RegExp('变化'))

  for (
    let attempt = 0;
    attempt < 50 &&
    !nativeSessions(
      join(app.configuration.cliDirectory, 'conversations', session.id),
    ).length;
    attempt++
  ) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 20))
  }

  app.adapter.interrupt(session.id, turn.id)

  assert.equal((await pending).status, 'interrupted')

  assert.ok(session.acpSessionId)
})

test('余额保留币种及精度；无接口或自定义服务不伪造额度、不泄露 key', async (context) => {
  const app = fixture(context)
  const usage = new DeepCodeUsage(app.configuration, fakeFetch)
  const snapshot = await usage.read()

  assert.equal(snapshot.balances?.[0].total, '1.2345')

  assert.equal(snapshot.balances?.[0].currency, 'CNY')

  assert.equal(JSON.stringify(snapshot).includes('sk-fixture'), false)
  let called = false
  const custom = new DeepCodeUsage(
    {
      ...app.configuration,
      environment: {
        ...app.configuration.environment,
        DEEPCODE_BASE_URL: 'https://provider.invalid/v1',
      },
    },
    async () => {
      called = true
      throw new Error('must not send key')
    },
  )
  const unsupported = await custom.read()

  assert.equal(called, false)

  assert.ok(unsupported.unavailableReason)

  assert.equal(unsupported.billing?.pricing, null)
  const failed = new DeepCodeUsage(
    app.configuration,
    async () => new Response('{}', { status: 401 }),
  )

  await assert.rejects(failed.read(), new RegExp('API Key'))
})

test('API Key 验证成功才原子保存，失败保留原设置且不返回凭据', async (context) => {
  const app = fixture(context, { DEEPCODE_API_KEY: '' })
  const directory = join(app.configuration.cliDirectory, '.deepcode')

  mkdirSync(directory, { recursive: true })
  const file = join(directory, 'settings.json')

  writeFileSync(file, '{"thinkingEnabled":true}')
  const failed = new DeepCodeUsage(
    app.configuration,
    async () => new Response('{}', { status: 401 }),
  )

  await assert.rejects(
    failed.configure({ apiKey: 'sk-invalid-key' }),
    new RegExp('验证失败'),
  )

  assert.equal(readFileSync(file, 'utf8'), '{"thinkingEnabled":true}')
  const usage = new DeepCodeUsage(app.configuration, fakeFetch)

  assert.deepEqual(await usage.configure({ apiKey: 'sk-valid-fixture-key' }), {
    state: 'authenticated',
  })

  assert.equal(JSON.parse(readFileSync(file, 'utf8')).thinkingEnabled, true)

  assert.equal((await usage.readAuthentication()).state, 'authenticated')

  assert.equal(
    JSON.stringify(await usage.readAuthentication()).includes('sk-'),
    false,
  )

  assert.deepEqual(await usage.logout(), { state: 'required' })

  const settings = JSON.parse(readFileSync(file, 'utf8'))

  assert.equal(settings.thinkingEnabled, true)

  assert.equal(settings.env.BASE_URL, 'https://api.deepseek.com')

  assert.equal(settings.env.API_KEY, undefined)

  assert.equal(
    (await new DeepCodeUsage(app.configuration, fakeFetch).readAuthentication())
      .state,
    'required',
  )

  assert.deepEqual(await usage.configure({ apiKey: 'sk-next-fixture-key' }), {
    state: 'authenticated',
  })
})

test('Deep Code 环境变量账号退出明确报错且不覆盖配置', async (context) => {
  const app = fixture(context)
  const usage = new DeepCodeUsage(app.configuration, fakeFetch)

  await assert.rejects(usage.logout(), new RegExp('环境变量'))

  assert.equal((await usage.readAuthentication()).state, 'authenticated')
})

test('缺失 CLI 和无效隔离目录明确失败，npm Windows 安装直接使用 JS 入口', (context) => {
  const app = fixture(context)

  assert.equal(deepcodeBinary({ DEEPCODE_BIN: cli }).binary, process.execPath)

  assert.throws(
    () => deepcodeBinary({ DEEPCODE_BIN: join(app.root, 'missing.js') }),
    new RegExp('未安装.*设置'),
  )

  assert.throws(
    () =>
      deepcodeConfiguration(
        {
          CODER_CONFIG_DIR: app.root,
          DEEPCODE_AGENT_HOME: app.root,
          DEEPCODE_AGENT_CLI_HOME: join(app.root, 'nested'),
        },
        '',
        false,
      ),
    new RegExp('独立'),
  )
})

test('真实 WebSocket 同连接切换 Deep Code，运行队列、恢复历史并隐藏不支持的能力', async (context) => {
  const previousBinary = process.env.DEEPCODE_BIN

  process.env.DEEPCODE_BIN = cli

  context.after(() => {
    if (previousBinary === undefined) {
      delete process.env.DEEPCODE_BIN
    } else {
      process.env.DEEPCODE_BIN = previousBinary
    }
  })
  const app = fixture(context)
  const registry = new ProjectRegistry(
    [{ id: 'project', name: 'project', path: app.root }],
    join(app.root, 'projects.json'),
  )
  const gateway = new ProviderGateway(0, 'test-token', 'deepseek', {})
  const runtime = new AcpRuntime(
    app.adapter,
    registry,
    gateway,
    new AttachmentStore(join(app.root, 'attachments')),
    {
      usage: new DeepCodeUsage(app.configuration, fakeFetch),
      queuePath: join(app.root, 'queue.json'),
    },
  )

  gateway.listen((message, client) =>
    gateway.handle(message, client, (request, phone) =>
      runtime.handle(request, phone),
    ),
  )

  await gateway.ready()

  await runtime.initialize()
  const front = new ProviderGateway(0, 'test-token', 'codex', {
    deepseek: 'ws://127.0.0.1:' + gateway.port,
  })

  front.listen((message, client) =>
    front.handle(message, client, async () => ({ online: true })),
  )

  await front.ready()
  const socket = new WebSocket('ws://127.0.0.1:' + front.port)

  context.after(() => {
    socket.terminate()

    front.close()

    runtime.close()

    gateway.close()
  })

  await once(socket, 'open')

  /** Send one real authenticated phone request and keep broadcasts separate.
   * @param action Existing remote action.
   * @param payload Business request fields.
   */
  async function request(action: string, payload: unknown = {}) {
    const requestId = randomUUID()

    return new Promise<unknown>((resolveRequest, reject) => {
      const timer = setTimeout(() => {
        socket.off('message', receive)

        reject(new Error('WebSocket timeout'))
      }, 5000)
      const receive = (raw: Buffer) => {
        const response = JSON.parse(raw.toString()) as RemoteMessage

        if (response.requestId === requestId) {
          clearTimeout(timer)

          socket.off('message', receive)

          if (response.error) {
            reject(new Error(response.error.message))
          } else {
            resolveRequest(response.payload)
          }
        }
      }

      socket.on('message', receive)

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'request',
          action,
          payload,
          requestId,
        }),
      )
    })
  }

  await request('device.auth', { token: 'test-token' })
  const status = (await request('device.switchCli', {
    cliProvider: 'deepseek',
  })) as { capabilities: string[]; cliProvider: string }

  assert.equal(status.cliProvider, 'deepseek')

  for (const action of [
    'turn.steer',
    'input.response',
    'thread.compact',
    'skill.list',
    'promptQueue.steer',
  ]) {
    assert.equal(status.capabilities.includes(action), false)
  }
  const session = (await request('thread.start', { projectId: 'project' })) as {
    id: string
  }
  const payload = {
    projectId: 'project',
    threadId: session.id,
    text: 'first',
    attachmentIds: [],
  }
  const pending = completed(app.adapter)

  await request('turn.start', payload)

  await pending
  const queued = completed(app.adapter)

  await request('promptQueue.enqueue', {
    ...payload,
    id: randomUUID(),
    text: 'queued second',
  })

  assert.equal((await queued).status, 'completed')
  const history = (await request('thread.read', {
    projectId: 'project',
    threadId: session.id,
    historyLimit: 'all',
  })) as { thread: { turns: RemoteTurn[] } }

  assert.equal(history.thread.turns.length, 2)
  const usage = (await request('usage.read')) as RemoteUsage

  assert.equal(usage.billing?.models[0].requests, 2)
})
