import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AcpAdapter } from '../src/acp/AcpAdapter'
import { AcpSessions } from '../src/acp/AcpSessions'
import { AcpRuntime } from '../src/acp/AcpRuntime'
import type { AcpFrame } from '../src/acp/AcpProcess'
import { grokConfiguration } from '../src/grok/config'
import { grokDriver } from '../src/grok/driver'
import { GrokUsage } from '../src/grok/GrokUsage'
import { grokQuestion } from '../src/grok/questions'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import { AttachmentStore } from '../src/services/AttachmentStore'
import { AgentGateway, type AgentClient } from '../src/websocket/AgentGateway'
import type {
  RemoteConversation,
  RemoteContextUsage,
  RemoteInputRequest,
  RemoteModel,
  RemoteTurn,
} from '@coder/protocol/remote'

/** 建立独立 Grok 进程与持久化上下文，不访问真实账号。
 * @param context 测试生命周期。
 * @param environment 官方协议的兼容性开关。
 */
async function fixture(
  context: TestContext,
  environment: NodeJS.ProcessEnv = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'grok-sessions-'))
  const configuration = {
    ...grokConfiguration({ CODER_CONFIG_DIR: root }, 'test', false),
    binary: process.execPath,
    binaryArgs: [
      fileURLToPath(new URL('./fixtures/grok-cli.mjs', import.meta.url)),
    ],
  }

  mkdirSync(configuration.cliDirectory, { recursive: true })

  Object.assign(configuration.environment, {
    GROK_TEST_LOG: join(root, 'frames.jsonl'),
    GROK_TEST_STORE: join(root, 'native'),
    ...environment,
  })
  const adapters: AcpAdapter[] = []
  const sessions = new AcpSessions(join(root, 'sessions'), 'Grok')

  /** 重启适配器时从磁盘重新加载代理历史。
   * @param reload 是否模拟整个代理重启。
   * @param driver 当前测试的提供商协议约定。
   */
  function adapter(reload = false, driver = grokDriver) {
    const instance = new AcpAdapter(
      configuration,
      reload ? new AcpSessions(join(root, 'sessions'), 'Grok') : sessions,
      driver,
    )

    adapters.push(instance)

    return instance
  }

  context.after(async () => {
    for (const instance of adapters) {
      instance.close()
    }

    await Promise.all(adapters.map((instance) => instance.waitForExit()))

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 50,
    })
  })

  return {
    root,
    sessions,
    adapter,
    configuration,
    frames: () =>
      readFileSync(join(root, 'frames.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as AcpFrame),
  }
}

test('Grok 官方账单 RPC 先完成授权、不创建会话，并合并并发读取', async (context) => {
  const app = await fixture(context)
  const adapter = app.adapter()
  const usage = new GrokUsage(() =>
    adapter.readAccountExtension('_x.ai/billing'),
  )
  const [first, second] = await Promise.all([usage.read(), usage.read()])

  assert.equal(first, second)

  assert.equal(first.windows?.[0].usedPercent, 23.5)

  assert.equal(first.planName, 'SuperGrok')
  const methods = app
    .frames()
    .map((frame) => frame.method)
    .filter(Boolean)

  assert.deepEqual(methods, ['initialize', 'authenticate', '_x.ai/billing'])

  assert.equal(app.sessions.list().threads.length, 0)

  usage.close()

  await assert.rejects(usage.read(), new RegExp('已关闭'))
})

test('旧 Grok 不支持账单扩展时明确提示升级，失败后可重试', async (context) => {
  const app = await fixture(context, { GROK_TEST_NO_BILLING: '1' })
  const adapter = app.adapter()
  const usage = new GrokUsage(() =>
    adapter.readAccountExtension('_x.ai/billing'),
  )

  for (let index = 0; index < 2; index++) {
    await assert.rejects(usage.read(), new RegExp('请更新 Grok'))
  }

  assert.equal(
    app.frames().filter((frame) => frame.method === '_x.ai/billing').length,
    2,
  )
})

/** 在触发操作前订阅事件，保留超时并避免其他会话串流。
 * @param adapter 当前 Grok 适配器。
 * @param action 等待的事件。
 * @param threadId 目标会话标识。
 * @param matches 可选的事件内容筛选。
 */
function event(
  adapter: AcpAdapter,
  action: string,
  threadId: string,
  matches: (payload: AcpFrame) => boolean = () => true,
): Promise<AcpFrame> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      adapter.off('event', receive)

      reject(new Error('Grok 事件超时：' + action))
    }, 5000)

    /** 按事件与会话归属接收一次结果。
     * @param name 事件名称。
     * @param payload 远程事件内容。
     */
    function receive(name: string, payload: AcpFrame) {
      if (
        name === action &&
        payload.threadId === threadId &&
        matches(payload)
      ) {
        clearTimeout(timer)

        adapter.off('event', receive)

        resolve(payload)
      }
    }

    adapter.on('event', receive)
  })
}

/** 执行一轮并取得完整持久化结果。
 * @param adapter 当前进程适配器。
 * @param session 已验证的代理会话。
 * @param text 测试输入。
 */
async function turn(
  adapter: AcpAdapter,
  session: ReturnType<AcpSessions['create']>,
  text: string,
) {
  const completed = event(adapter, 'turn.completed', session.id)

  adapter.start(session, text, [])

  return (await completed).turn as RemoteTurn
}

for (const api of [false, true]) {
  test(`Grok ${api ? 'API Key' : '缓存令牌'} 必须完成无浏览器认证，返回真实模型和各自推理档位`, async (context) => {
    const f = await fixture(context, api ? { GROK_TEST_API: '1' } : {})
    const adapter = f.adapter()

    await adapter.initialize()

    assert.deepEqual(
      adapter.listModels().map((model) => [model.id, model.efforts]),
      [
        ['grok-main', ['low', 'high', 'xhigh']],
        ['grok-fast', ['low', 'high']],
      ],
    )
    const authenticate = f
      .frames()
      .find((frame) => frame.method === 'authenticate')!

    assert.deepEqual(authenticate.params, {
      methodId: api ? 'xai.api_key' : 'cached_token',
      _meta: { headless: true },
    })

    assert.equal('canCompact' in adapter, false)

    assert.throws(
      () => adapter.validateSettings('grok-fast', 'xhigh', false),
      new RegExp('无效'),
    )
  })
}

test('Grok 模型接口过期后重新查询，合并并发读取，失败保留完整目录且可以重试', async (context) => {
  const f = await fixture(context)
  const file = join(f.root, 'models.json')

  f.configuration.environment.GROK_TEST_MODELS = file

  writeFileSync(file, JSON.stringify({ models: ['grok-main', 'grok-fast'] }))
  let now = 100000

  context.mock.method(Date, 'now', () => now)
  const adapter = f.adapter()
  const gateway = new AgentGateway(0, 'test')

  await gateway.ready()
  const runtime = new AcpRuntime(
    adapter,
    new ProjectRegistry([], join(f.root, 'projects.json')),
    gateway,
    new AttachmentStore(join(f.root, 'attachments')),
  )

  context.after(() => {
    runtime.close()

    gateway.close()
  })

  await runtime.initialize()
  const client = { threads: new Set<string>() } as AgentClient
  const read = () =>
    runtime.handle(
      { version: 1, type: 'request', action: 'model.list', payload: {} },
      client,
    ) as Promise<RemoteModel[]>

  await read()

  assert.equal(
    f.frames().filter((frame) => frame.method === 'session/new').length,
    1,
  )
  const models = ['grok-main', 'grok-fast', 'grok-new']

  writeFileSync(file, JSON.stringify({ models, fail: 'grok-new' }))

  now += 30000

  await assert.rejects(read(), new RegExp('temporarily unavailable'))

  assert.deepEqual(
    adapter.listModels().map((model) => model.id),
    models.slice(0, 2),
  )

  writeFileSync(file, JSON.stringify({ models }))
  const [first, second] = await Promise.all([read(), read()])

  assert.deepEqual(first, second)

  assert.deepEqual(
    first.map((model) => model.id),
    models,
  )

  assert.equal(
    first.find((model) => model.id === 'grok-new')?.efforts.includes('high'),
    true,
  )

  assert.equal(first.find((model) => model.isDefault)?.id, 'grok-main')

  assert.equal(
    f.frames().filter((frame) => frame.method === 'session/new').length,
    3,
  )

  assert.equal(
    f.frames().some((frame) => frame.method === 'session/prompt'),
    false,
  )

  assert.equal(f.sessions.list().threads.length, 0)

  first[0].name = 'changed by caller'

  assert.equal((await read())[0].name, 'grok-main')
})

test('Grok 恢复旧会话不会覆盖新目录，目录刷新仍能移除已下线模型', async (context) => {
  const f = await fixture(context)
  const file = join(f.root, 'models.json')

  f.configuration.environment.GROK_TEST_MODELS = file

  writeFileSync(file, JSON.stringify({ models: ['grok-main', 'grok-fast'] }))
  const adapter = f.adapter()

  await adapter.initialize()
  const session = f.sessions.create('project', f.root, '')

  await turn(adapter, session, 'remember-old-catalog')

  await adapter.resetAuthentication()
  const models = ['grok-main', 'grok-fast', 'grok-new']

  writeFileSync(file, JSON.stringify({ models }))

  await adapter.initialize()

  await turn(adapter, session, 'recall')

  assert.deepEqual(
    adapter.listModels().map((model) => model.id),
    models,
  )

  assert.doesNotThrow(() => adapter.validateSettings('grok-new', 'high', false))

  writeFileSync(file, JSON.stringify({ models: ['grok-main'] }))

  await adapter.initialize()

  await turn(adapter, session, 'recall')

  assert.deepEqual(
    adapter.listModels().map((model) => model.id),
    ['grok-main'],
  )
})

test('Grok 未提供非交互认证方式时明确失败，不启动浏览器或创建会话', async (context) => {
  const f = await fixture(context, { GROK_TEST_NO_AUTH: '1' })

  await assert.rejects(f.adapter().initialize(), new RegExp('请登录 Grok'))

  assert.equal(
    f.frames().some((frame) => frame.method === 'session/new'),
    false,
  )
})

test('Grok 登录状态核对只进行认证握手，不重复创建原生会话', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()

  await adapter.authenticate()

  await adapter.authenticate()
  const frames = f.frames()

  assert.equal(
    frames.filter((frame) => frame.method === 'authenticate').length,
    2,
  )

  assert.equal(
    frames.some((frame) => frame.method === 'session/new'),
    false,
  )

  assert.equal(
    frames.some((frame) => frame.method === 'session/set_config_option'),
    false,
  )
})

test('Grok 连续对话及完整重启恢复原生上下文，回放不重复写入代理历史', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const session = f.sessions.create('project', f.root, '')

  assert.equal(
    (await turn(adapter, session, 'remember-alpha')).status,
    'completed',
  )

  assert.match(
    JSON.stringify(await turn(adapter, session, 'recall')),
    new RegExp('remember-alpha'),
  )
  const nativeId = session.acpSessionId

  adapter.close()

  await adapter.waitForExit()
  const restarted = f.adapter(true)
  const restored = restarted.sessions.get(session.id)

  assert.equal(restored.turns.length, 2)
  const result = await turn(restarted, restored, 'recall')

  assert.match(JSON.stringify(result), new RegExp('remember-alpha'))

  assert.equal(restored.acpSessionId, nativeId)

  assert.equal(restored.turns.length, 3)

  assert.equal(restored.context?.usedTokens, 300)

  assert.equal(restored.context?.contextWindow, 256000)

  assert.doesNotMatch(
    JSON.stringify(restored.turns),
    new RegExp('replayed old history'),
  )
  const loads = f.frames().filter((frame) => frame.method === 'session/load')

  assert.equal(loads.length, 1)

  assert.equal((loads[0].params as AcpFrame).sessionId, nativeId)
})

test('Grok 任务未结束时实时推送上下文，重复数值不重复写入且停止后保留统计', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const session = f.sessions.create('project', f.root, '')
  const updates: RemoteContextUsage[] = []

  adapter.on('event', (action, payload) => {
    if (action === 'thread.context' && payload.threadId === session.id) {
      updates.push(payload.context)
    }
  })
  const streamed = event(
    adapter,
    'turn.delta',
    session.id,
    (payload) => payload.delta === 'same usage',
  )

  adapter.start(session, 'stream-context', [])

  await streamed

  assert.equal(session.running, true)

  assert.equal(adapter.active(session.id)?.turn.status, 'inProgress')

  assert.deepEqual(
    updates.map((usage) => usage.usedTokens),
    [0, 12500, 30000],
  )

  assert.ok(updates.every((usage) => usage.contextWindow === 256000))

  assert.deepEqual(
    new AcpSessions(join(f.root, 'sessions'), 'Grok').get(session.id).context,
    session.context,
  )
  const completed = event(adapter, 'turn.completed', session.id)

  adapter.interrupt(session.id, adapter.active(session.id)!.turn.id)

  await completed

  assert.equal(session.context?.usedTokens, 30000)

  assert.equal(session.context?.contextWindow, 256000)
})

test('Grok 接收官方自动压缩通知时允许用量下降，并保留官方窗口容量', async (context) => {
  const f = await fixture(context, { GROK_TEST_NO_STATUS: '1' })
  const adapter = f.adapter()
  const session = f.sessions.create('project', f.root, '')
  const updates: RemoteContextUsage[] = []

  adapter.on('event', (action, payload) => {
    if (action === 'thread.context' && payload.threadId === session.id) {
      updates.push(payload.context)
    }
  })
  const compacted = event(
    adapter,
    'thread.context',
    session.id,
    (payload) => (payload.context as RemoteContextUsage).usedTokens === 19257,
  )

  adapter.start(session, 'compact-context', [])

  await compacted

  assert.equal(session.running, true)

  assert.deepEqual(
    updates.map(({ usedTokens, contextWindow }) => ({
      usedTokens,
      contextWindow,
    })),
    [
      { usedTokens: 206508, contextWindow: 256000 },
      { usedTokens: 19257, contextWindow: 256000 },
    ],
  )
  const completed = event(adapter, 'turn.completed', session.id)

  adapter.interrupt(session.id, adapter.active(session.id)!.turn.id)

  await completed

  assert.equal(session.context?.usedTokens, 19257)
})

test('Grok 不支持窗口状态时仍更新真实 token 数，不猜测模型容量', async (context) => {
  const f = await fixture(context, { GROK_TEST_NO_STATUS: '1' })
  const adapter = f.adapter()
  const session = f.sessions.create('project', f.root, '')

  await turn(adapter, session, 'hello')

  assert.equal(session.context?.usedTokens, 100)

  assert.equal(session.context?.contextWindow, null)
})

test('Grok 上下文解析忽略缺失及非法数值，状态栏不混用累计账单和子代理用量', () => {
  const usage = grokDriver.contextUsage!

  for (const value of [undefined, null, '30000', -1, NaN, Infinity]) {
    assert.deepEqual(usage({ _meta: { totalTokens: value } }), {})
  }

  assert.deepEqual(usage({ _meta: { totalTokens: 0 } }), { usedTokens: 0 })

  assert.deepEqual(
    usage({
      update: {
        sessionUpdate: 'session_status',
        context_window: {
          context_tokens: 30000,
          context_window_size: 256000,
          session_input_tokens: 2000000,
          session_output_tokens: 500000,
        },
      },
    }),
    { usedTokens: 30000, contextWindow: 256000 },
  )

  assert.deepEqual(
    usage({
      update: {
        sessionUpdate: 'session_status',
        context_window: { context_window_size: 128000 },
      },
    }),
    { contextWindow: 128000 },
  )

  for (const size of [0, -1, Infinity, NaN, '256000']) {
    assert.deepEqual(
      usage({
        update: {
          sessionUpdate: 'session_status',
          context_window: { context_tokens: 30000, context_window_size: size },
        },
      }),
      { usedTokens: 30000 },
    )
  }

  assert.deepEqual(
    usage({
      update: {
        sessionUpdate: 'subagent_progress',
        tokens_used: 50000,
        context_window_tokens: 128000,
      },
    }),
    {},
  )
})

for (const scenario of ['missing', 'unsupported', 'crash'] as const) {
  test('Grok 恢复场景 ' + scenario + ' 不替换或清空原会话', async (context) => {
    const f = await fixture(context)
    const adapter = f.adapter()
    const session = f.sessions.create('project', f.root, '')

    await turn(adapter, session, 'keep-history')
    const nativeId = session.acpSessionId

    if (scenario === 'crash') {
      assert.equal((await turn(adapter, session, 'crash')).status, 'failed')
    }

    adapter.close()

    await adapter.waitForExit()

    if (scenario === 'missing') {
      unlinkSync(join(f.root, 'native', nativeId + '.json'))
    } else if (scenario === 'unsupported') {
      f.configuration.environment.GROK_TEST_NO_LOAD = '1'
    }
    const restarted = f.adapter(true)
    const restored = restarted.sessions.get(session.id)
    const result = await turn(restarted, restored, 'recall')

    assert.equal(result.status, scenario === 'crash' ? 'completed' : 'failed')

    assert.equal(restored.acpSessionId, nativeId)

    assert.match(JSON.stringify(restored.turns), new RegExp('keep-history'))
    const creations = f
      .frames()
      .filter((frame) => frame.method === 'session/new')

    assert.equal(creations.length, 1)
  })
}

test('Grok 多会话并行、停止和追加引导互不影响，并沿用原生会话', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const first = f.sessions.create('project', f.root, '')
  const second = f.sessions.create('project', f.root, '')
  const started = event(adapter, 'turn.delta', first.id)
  const completed = event(adapter, 'turn.completed', first.id)

  adapter.start(first, 'permission', [])

  await started

  await completed
  const question = event(adapter, 'input.request', first.id)

  adapter.start(first, 'question', [])

  await question
  const stopped = event(adapter, 'turn.completed', first.id)
  const active = adapter.active(first.id)!

  assert.throws(
    () => adapter.start(first, 'duplicate', []),
    new RegExp('仍在执行'),
  )

  assert.equal((await turn(adapter, second, 'second-only')).status, 'completed')

  adapter.interrupt(first.id, active.turn.id)

  assert.equal(((await stopped).turn as RemoteTurn).status, 'interrupted')

  assert.equal(adapter.inputs(first.id).length, 0)
  const nativeId = first.acpSessionId
  const answered = event(adapter, 'input.request', first.id)
  const steered = event(adapter, 'turn.completed', first.id)

  adapter.start(first, 'question', [])

  await answered

  adapter.steer(first.id, adapter.active(first.id)!.turn.id, 'recall', [])
  const result = (await steered).turn as RemoteTurn

  assert.equal(result.status, 'completed')

  assert.equal(first.acpSessionId, nativeId)

  assert.doesNotMatch(JSON.stringify(result), new RegExp('second-only'))
})

test('Grok 原生提问可恢复、提交并防止跨会话回答；权限切换不使用计划模式', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const session = f.sessions.create('project', f.root, '')
  const requested = event(adapter, 'input.request', session.id)
  const completed = event(adapter, 'turn.completed', session.id)

  adapter.start(session, 'question', [])
  const question = (await requested) as unknown as RemoteInputRequest

  assert.equal(adapter.inputs(session.id)[0].id, question.id)

  assert.throws(
    () => adapter.respondInput('foreign', question.id, {}),
    new RegExp('失效'),
  )

  adapter.respondInput(session.id, question.id, {
    '0': { answers: ['SQLite'] },
  })

  assert.match(JSON.stringify((await completed).turn), new RegExp('accepted'))

  assert.equal(adapter.inputs(session.id).length, 0)

  assert.throws(
    () => adapter.respondInput(session.id, question.id, {}),
    new RegExp('失效'),
  )

  session.permissionMode = 'ask'
  const approval = event(adapter, 'approval.request', session.id)
  const done = event(adapter, 'turn.completed', session.id)

  adapter.start(session, 'permission', [])
  const request = await approval

  adapter.respond(session.id, String(request.id), 'decline')

  assert.equal(((await done).turn as RemoteTurn).status, 'completed')

  assert.equal(
    f.frames().some((frame) => frame.method === 'session/set_mode'),
    false,
  )
})

test('Grok 问题支持多选、自由文本、预览和取消', () => {
  const question = grokQuestion(
    'id',
    {
      toolCallId: 'tool',
      questions: [
        {
          question: 'Q',
          multiSelect: true,
          options: [
            { label: 'A', description: '', preview: 'preview' },
            { label: 'B', description: '' },
          ],
        },
      ],
    },
    'thread',
    'turn',
  )

  assert.equal(question.request.questions[0].multiSelect, true)

  assert.deepEqual(
    JSON.parse(
      JSON.stringify(question.answer({ '0': { answers: ['A', 'B'] } })),
    ),
    { outcome: 'accepted', answers: { Q: ['A', 'B'] }, annotations: {} },
  )

  assert.deepEqual(
    JSON.parse(
      JSON.stringify(question.answer({ '0': { answers: ['custom'] } })),
    ),
    {
      outcome: 'accepted',
      answers: { Q: ['Other'] },
      annotations: { Q: { notes: 'custom' } },
    },
  )

  assert.deepEqual(question.answer({ '0': { answers: [] } }), {
    outcome: 'cancelled',
  })

  assert.throws(
    () => question.answer({ '0': { answers: ['A', 'A'] } }),
    new RegExp('完成所有问题'),
  )
})

test('Grok 原生会话创建后配置失败，重试仍使用已持久化的原会话 ID', async (context) => {
  const f = await fixture(context)
  const rejected = f.adapter(false, {
    ...grokDriver,
    clientPermissions: false,
    defaultMode: 'invalid',
  })
  const session = f.sessions.create('project', f.root, '')

  assert.equal((await turn(rejected, session, 'first')).status, 'failed')
  const nativeId = session.acpSessionId

  assert.ok(nativeId)

  assert.equal(
    new AcpSessions(join(f.root, 'sessions'), 'Grok').get(session.id)
      .acpSessionId,
    nativeId,
  )

  rejected.close()

  await rejected.waitForExit()

  assert.equal((await turn(f.adapter(), session, 'retry')).status, 'completed')

  assert.equal(session.acpSessionId, nativeId)

  assert.equal(
    f.frames().filter((frame) => frame.method === 'session/new').length,
    1,
  )
})

test('Grok 切换模型与推理档位、图片及文件输入保留原生会话', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const session = f.sessions.create('project', f.root, '')

  await turn(adapter, session, 'first')

  assert.equal(session.context?.contextWindow, 256000)
  const nativeId = session.acpSessionId
  const imagePath = join(f.root, 'image.png')

  writeFileSync(imagePath, Buffer.from('test-image'))
  const completed = event(adapter, 'turn.completed', session.id)

  adapter.start(
    session,
    'attachments',
    [
      {
        id: 'image',
        projectId: 'project',
        path: imagePath,
        name: 'image.png',
        kind: 'image',
        mime: 'image/png',
        size: 10,
      },
      {
        id: 'file',
        projectId: 'project',
        path: imagePath,
        name: 'data.txt',
        kind: 'file',
        mime: 'text/plain',
        size: 10,
      },
    ],
    'grok-fast',
    'low',
  )

  assert.equal(((await completed).turn as RemoteTurn).status, 'completed')

  assert.equal(session.context?.contextWindow, 128000)

  assert.equal(session.acpSessionId, nativeId)
  const frames = f.frames()
  const prompt = frames
    .filter((frame) => frame.method === 'session/prompt')
    .at(-1)!.params as { prompt: AcpFrame[] }

  assert.deepEqual(
    prompt.prompt.find((part) => part.type === 'image'),
    {
      type: 'image',
      mimeType: 'image/png',
      data: Buffer.from('test-image').toString('base64'),
    },
  )

  assert.match(JSON.stringify(prompt.prompt), new RegExp('data.txt'))
  const config = frames
    .filter((frame) => frame.method === 'session/set_config_option')
    .map((frame) => frame.params as AcpFrame)

  assert.deepEqual(
    config.slice(-2).map((entry) => [entry.configId, entry.value]),
    [
      ['model', 'grok-fast'],
      ['reasoning_effort', 'low'],
    ],
  )
})

test('Grok 超过八个空闲会话后按需恢复被回收进程，释放登录连接后仍保留上下文', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const sessions = Array.from({ length: 9 }, () =>
    f.sessions.create('project', f.root, ''),
  )

  for (const [index, session] of sessions.entries()) {
    assert.equal(
      (await turn(adapter, session, 'marker-' + index)).status,
      'completed',
    )
  }
  const first = sessions[0]
  const nativeId = first.acpSessionId

  assert.match(
    JSON.stringify(await turn(adapter, first, 'recall')),
    new RegExp('marker-0'),
  )

  assert.equal(first.acpSessionId, nativeId)

  await adapter.resetAuthentication()

  assert.match(
    JSON.stringify(await turn(adapter, first, 'recall')),
    new RegExp('marker-0'),
  )

  assert.equal(first.acpSessionId, nativeId)

  assert.equal(
    f.frames().filter((frame) => frame.method === 'session/new').length,
    9,
  )

  assert.equal(
    f.frames().filter((frame) => frame.method === 'session/load').length,
    2,
  )
})

test('ACP 运行中从其他会话改名，完成任务后名称与历史保持一致', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const registry = new ProjectRegistry([], join(f.root, 'projects.json'))
  const project = registry.add(f.root, '项目')
  const gateway = new AgentGateway(0, 'test')
  const runtime = new AcpRuntime(
    adapter,
    registry,
    gateway,
    new AttachmentStore(join(f.root, 'attachments')),
  )

  context.after(() => {
    runtime.close()

    gateway.close()
  })

  await runtime.initialize()
  const client = { threads: new Set<string>() } as AgentClient
  const call = (action: string, payload: AcpFrame = {}) =>
    runtime.handle({ version: 1, type: 'request', action, payload }, client)
  const target = (await call('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const payload = { projectId: project.id, threadId: target.id }

  await call('turn.start', { ...payload, text: 'wait' })

  const task = adapter.active(target.id)!
  const current = (await call('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  await call('thread.rename', { ...payload, name: '执行中修改名称' })

  assert.equal(adapter.active(target.id), task)

  assert.equal(task.session.name, '执行中修改名称')

  await assert.rejects(call('thread.archive', payload), new RegExp('先停止'))

  const completed = event(adapter, 'turn.completed', target.id)

  await adapter.interrupt(target.id, task.turn.id)

  await completed

  assert.equal(adapter.sessions.get(target.id).name, '执行中修改名称')

  assert.equal(
    new AcpSessions(join(f.root, 'sessions'), 'Grok').get(target.id).name,
    '执行中修改名称',
  )

  assert.deepEqual([...client.threads], [current.id])
})

test('Grok 会话创建、重命名、归档、历史导出、权限和项目隔离闭环', async (context) => {
  const f = await fixture(context)
  const adapter = f.adapter()
  const registry = new ProjectRegistry([], join(f.root, 'projects.json'))
  const project = registry.add(f.root, 'Grok Project')
  const gateway = new AgentGateway(0, 'test')

  await gateway.ready()
  const runtime = new AcpRuntime(
    adapter,
    registry,
    gateway,
    new AttachmentStore(join(f.root, 'attachments')),
    {
      usage: new GrokUsage(() => adapter.readAccountExtension('_x.ai/billing')),
    },
  )

  context.after(() => {
    runtime.close()

    gateway.close()
  })

  await runtime.initialize()
  const client = { threads: new Set<string>() } as AgentClient
  const call = (action: string, payload: AcpFrame = {}) =>
    runtime.handle({ version: 1, type: 'request', action, payload }, client)
  const thread = (await call('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const payload = { projectId: project.id, threadId: thread.id }
  const completed = event(adapter, 'turn.completed', thread.id)

  await call('promptQueue.enqueue', {
    ...payload,
    id: 'queued-once',
    text: 'queued text',
    attachmentIds: [],
  })

  assert.equal(((await completed).turn as RemoteTurn).status, 'completed')

  await call('promptQueue.enqueue', {
    ...payload,
    id: 'queued-once',
    text: 'queued text',
    attachmentIds: [],
  })

  assert.equal(adapter.sessions.get(thread.id).turns.length, 1)

  await call('thread.rename', { ...payload, name: 'Grok Session' })

  await call('thread.permission', { ...payload, permissionMode: 'ask' })

  assert.equal(
    ((await call('thread.read', payload)) as { thread: RemoteConversation })
      .thread.permissionMode,
    'ask',
  )

  await assert.rejects(
    call('thread.read', { ...payload, projectId: 'foreign' }),
  )

  await call('thread.archive', payload)

  await assert.rejects(call('thread.resume', payload), new RegExp('归档'))

  assert.equal(
    (
      (await call('thread.archiveRead', payload)) as {
        thread: RemoteConversation
      }
    ).thread.name,
    'Grok Session',
  )

  assert.equal(
    ((await call('thread.export', payload)) as { thread: RemoteConversation })
      .thread.id,
    thread.id,
  )
  const status = (await call('device.status')) as { capabilities: string[] }

  assert.equal(status.capabilities.includes('thread.compact'), false)

  assert.equal(status.capabilities.includes('usage.read'), true)
  const usage = (await call('usage.read')) as {
    windows: { usedPercent: number }[]
  }

  assert.equal(usage.windows[0].usedPercent, 23.5)
  const skills = (await call('skill.list', { projectId: project.id })) as {
    skills: { name: string }[]
  }

  assert.deepEqual(
    skills.skills.map((skill) => skill.name),
    ['review'],
  )
})
