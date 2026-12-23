import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'
import { WebSocket } from 'ws'
import type {
  RemoteConversation,
  RemoteMessage,
  RemotePromptQueue,
  RemoteTurn,
} from '@coder/protocol/remote'
import { mixedAnswerVersion } from '@coder/protocol/mixedAnswer'
import { presentConversationTurn } from '@coder/protocol/conversationMixedAnswer'
import { ClaudeAdapter } from '../src/claude/ClaudeAdapter'
import { ClaudeProcess } from '../src/claude/ClaudeProcess'
import {
  computerUseInstructions,
  computerUseServers,
} from '../src/config/computerUse'
import { ClaudeEvents } from '../src/claude/ClaudeEvents'
import { ClaudeSessions } from '../src/claude/ClaudeSessions'
import {
  claudeConfiguration,
  type ClaudeConfiguration,
} from '../src/claude/config'
import { ClaudeRuntime } from '../src/claude/ClaudeRuntime'
import { acquireClaudeLock } from '../src/claude/ClaudeAgentLock'
import { AgentGateway, type AgentClient } from '../src/websocket/AgentGateway'
import { AttachmentStore } from '../src/services/AttachmentStore'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import {
  prepareSoulTurn,
  soulAgentSettings,
  closeSoulMemoryIndexes,
} from '../src/services/SoulMemory'
import { SoulMemoryIndex } from '../src/services/SoulMemoryIndex'
import { turnKnowledgeContext } from '../src/services/MixedAnswers'

/** Create a real Claude proxy connected to a deterministic child-process CLI.
 * @param context Test cleanup owner.
 * @param environment Optional fixture controls.
 */
async function fixture(
  context: TestContext,
  environment: NodeJS.ProcessEnv = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'claude-agent-test-'))
  const configuration: ClaudeConfiguration = {
    port: 0,
    token: 'fixture-token',
    dataDirectory: directory,
    cliDirectory: join(directory, 'cli'),
    binary: process.execPath,
    binaryArgs: [
      fileURLToPath(new URL('./fixtures/claude-cli.mjs', import.meta.url)),
    ],
    environment: {
      ...process.env,
      ...environment,
      CLAUDE_CONFIG_DIR: join(directory, 'cli'),
      CLAUDE_FIXTURE_LOG: join(directory, 'launches.jsonl'),
    },
  }
  const sessions = new ClaudeSessions(join(directory, 'sessions'))
  const adapter = new ClaudeAdapter(configuration, sessions)
  const gateway = new AgentGateway(0, configuration.token)
  const runtime = new ClaudeRuntime(
    adapter,
    new ProjectRegistry(
      [
        { id: 'project', name: '测试项目', path: directory },
        { id: 'other', name: '其他项目', path: tmpdir() },
      ],
      join(directory, 'projects.json'),
    ),
    gateway,
    new AttachmentStore(join(directory, 'attachments')),
    {
      queuePath: join(directory, 'queue.json'),
      cliDirectory: configuration.cliDirectory,
    },
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await gateway.ready()

  await adapter.initialize(directory)

  runtime.setOnline(true)
  const socket = new WebSocket('ws://127.0.0.1:' + gateway.port)
  const events: RemoteMessage[] = []
  const waiters = new Map<
    string,
    { resolve: (payload: unknown) => void; reject: (cause: Error) => void }
  >()
  let sequence = 0

  socket.on('message', (data) => {
    const message = JSON.parse(data.toString()) as RemoteMessage

    if (message.type === 'event') {
      events.push(message)
    } else {
      const pending = waiters.get(message.requestId || '')

      waiters.delete(message.requestId || '')

      if (message.error) {
        pending?.reject(new Error(message.error.message))
      } else {
        pending?.resolve(message.payload)
      }
    }
  })

  await once(socket, 'open')

  /** Send a request through the actual existing gateway.
   * @param action Existing action name.
   * @param payload Existing request payload.
   */
  function request<T>(action: string, payload: unknown = {}): Promise<T> {
    const requestId = String(++sequence)

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(requestId)

        reject(new Error('WebSocket fixture request timed out: ' + action))
      }, 3000)

      waiters.set(requestId, {
        resolve: (value) => {
          clearTimeout(timer)

          resolve(value as T)
        },
        reject: (cause) => {
          clearTimeout(timer)

          reject(cause)
        },
      })

      socket.send(
        JSON.stringify({
          version: 1,
          type: 'request',
          action,
          requestId,
          payload,
        }),
      )
    })
  }

  context.after(async () => {
    socket.terminate()

    runtime.close()

    gateway.close()

    await new Promise<void>((resolve) => setTimeout(resolve, 80))

    if (
      !resolve(directory).startsWith(resolve(tmpdir()) + sep) ||
      !directory.includes('claude-agent-test-')
    ) {
      throw new Error(
        'Refusing to clean a directory outside the test workspace',
      )
    }

    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    })
  })

  await request('device.auth', { token: configuration.token })

  return {
    directory,
    configuration,
    sessions,
    adapter,
    gateway,
    runtime,
    socket,
    events,
    request,
  }
}

/** Wait for an expected asynchronous event with a small bounded deadline.
 * @param condition Predicate that becomes true when the event is observed.
 */
async function eventually(condition: () => boolean) {
  const deadline = Date.now() + 4000

  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail('Expected asynchronous fixture condition was not reached')
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
}

test('Claude 登录会话按每轮设置处理简要答复和混排，并保留原提问', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const prompt = '分析项目并用组件列出模块'
  const workspaceContext = turnKnowledgeContext(
    {
      presentationVersion: mixedAnswerVersion,
      conciseAnswer: true,
      knowledgeContext: '工作区参考资料',
    },
    [],
  )

  for (const [request, mixed, concise] of [
    [{ knowledgeContext: workspaceContext }, true, true],
    [{ presentationVersion: mixedAnswerVersion }, true, false],
    [{ conciseAnswer: true }, false, true],
    [{ conciseAnswer: false }, false, false],
  ] as const) {
    const turn = await f.request<RemoteTurn>('turn.start', {
      projectId: 'project',
      threadId: thread.id,
      text: prompt,
      ...request,
    })
    const completed = () =>
      f.events
        .filter(({ action }) => action === 'turn.completed')
        .map(({ payload }) => (payload as { turn: RemoteTurn }).turn)
        .find(({ id }) => id === turn.id)

    await eventually(() => Boolean(completed()))

    const result = completed()!

    assert.equal(result.status, 'completed')
    const items = presentConversationTurn(result).items

    assert.equal(items.find(({ type }) => type === 'userMessage')?.text, prompt)
    const lastPrompt = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
      .trimEnd()
      .split('\n')
      .reverse()
      .map((line) => JSON.parse(line))
      .find((frame) => Array.isArray(frame.promptContent))

    assert.ok(lastPrompt)

    assert.equal(
      JSON.stringify(lastPrompt.promptContent).includes('讲得更简单、更简洁'),
      concise,
    )
    const blocks = items
      .find(({ type }) => type === 'agentMessage')
      ?.presentation?.sections.flatMap(({ blocks }) =>
        blocks.map(({ type }) => type),
      )

    assert.deepEqual(blocks, mixed ? ['markdown', 'list'] : undefined)
  }
})

test('memory retrieval reaches the Claude prompt while duplicate submissions are rejected during inference', async (context) => {
  const f = await fixture(context)
  const agentId = 'prompt-claude-vector'
  const settings = { agentId }

  soulAgentSettings(agentId, { enabled: true })

  prepareSoulTurn(f.directory, 'billing', { agentId })!.record('billing', 0)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
    settings,
  })
  const scope = { projectId: 'project', threadId: thread.id, settings }
  let release!: () => void
  let entered!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })

  context.mock.method(SoulMemoryIndex.prototype, 'recall', async () => {
    entered()

    await waiting

    return [
      { date: '2026-12-10', title: 'billing', text: 'INVOICE-MEMORY-SENTINEL' },
    ]
  })

  context.after(async () => {
    release()

    soulAgentSettings(agentId, { enabled: false })

    await closeSoulMemoryIndexes()
  })

  const first = f.request<RemoteTurn>('turn.start', {
    ...scope,
    text: 'billing',
  })

  await started

  await assert.rejects(
    f.request('turn.start', { ...scope, text: 'duplicate' }),
    new RegExp('尚未结束'),
  )

  release()

  await first

  await eventually(() =>
    f.events.some((event) => event.action === 'turn.completed'),
  )
  const launch = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args?: string[] })
    .find((entry) => entry.args?.includes('--session-id'))!
  const args = launch.args!
  const instructions = args[args.indexOf('--append-system-prompt') + 1]

  assert.match(instructions, new RegExp('INVOICE-MEMORY-SENTINEL'))

  assert.equal(f.sessions.get(thread.id).turns.length, 1)
})

test('Claude 初始化完成前等待元数据子进程退出，清理不会与旧进程占用目录竞争', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-initialize-exit-'))
  let finish!: () => void
  let stopped!: () => void
  const exited = new Promise<void>((resolve) => {
    finish = resolve
  })
  const stop = new Promise<void>((resolve) => {
    stopped = resolve
  })
  const adapter = new ClaudeAdapter(
    {
      port: 0,
      token: 'fixture',
      dataDirectory: directory,
      cliDirectory: directory,
      binary: process.execPath,
      binaryArgs: [],
      environment: {},
    },
    new ClaudeSessions(join(directory, 'sessions')),
  )

  context.after(() => {
    assert.equal(resolve(directory, '..'), resolve(tmpdir()))

    rmSync(directory, { recursive: true, force: true })
  })

  context.mock.method(
    ClaudeProcess.prototype,
    'start',
    async function (this: ClaudeProcess) {
      this.exited = exited

      return {}
    },
  )

  context.mock.method(ClaudeProcess.prototype, 'stop', () => {
    stopped()
  })
  let ready = false
  const initialization = adapter.initialize(directory).then(() => {
    ready = true
  })

  await stop

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(ready, false)

  finish()

  await initialization

  assert.equal(ready, true)
})

test('Claude 设备状态区分首次初始化、初始化失败与已就绪', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'claude-status-test-'))
  const configuration: ClaudeConfiguration = {
    port: 0,
    token: 'test',
    dataDirectory: directory,
    cliDirectory: join(directory, 'cli'),
    binary: process.execPath,
    binaryArgs: [],
    environment: {},
  }
  const adapter = new ClaudeAdapter(
    configuration,
    new ClaudeSessions(join(directory, 'sessions')),
  )
  const gateway = new AgentGateway(0, 'test')
  const runtime = new ClaudeRuntime(
    adapter,
    new ProjectRegistry([], join(directory, 'projects.json')),
    gateway,
    new AttachmentStore(join(directory, 'attachments')),
    {
      queuePath: join(directory, 'queue.json'),
      cliDirectory: configuration.cliDirectory,
    },
  )

  context.after(() => {
    runtime.close()

    gateway.close()

    rmSync(directory, { recursive: true, force: true })
  })

  await gateway.ready()
  const client = { threads: new Set<string>() } as AgentClient
  const read = async () =>
    (await runtime.handle(
      { version: 1, type: 'request', action: 'device.status', payload: {} },
      client,
    )) as { online: boolean; initializing: boolean; message: string }
  const starting = await read()

  assert.equal(starting.online, false)

  assert.equal(starting.initializing, true)

  runtime.setOnline(false, 'Claude 初始化失败')
  const failed = await read()

  assert.equal(failed.initializing, false)

  assert.equal(failed.message, 'Claude 初始化失败')

  runtime.setOnline(true)
  const ready = await read()

  assert.equal(ready.online, true)

  assert.equal(ready.initializing, false)
})

test('Claude configuration ignores Codex listener settings and rejects overlapping storage', () => {
  const environment = {
    ...process.env,
    AGENT_PORT: '8787',
    CLAUDE_BIN: process.execPath,
    CLAUDE_AGENT_HOME: join(tmpdir(), 'claude-config-test', 'agent'),
    CLAUDE_AGENT_CONFIG_DIR: join(tmpdir(), 'claude-config-test', 'cli'),
  }
  const config = claudeConfiguration(environment, 'private-token')

  assert.equal(config.port, 8789)

  assert.equal(config.token, 'private-token')

  assert.equal(config.environment.CLAUDE_CONFIG_DIR, config.cliDirectory)

  assert.throws(
    () => claudeConfiguration({ ...environment, CLAUDE_AGENT_PORT: 'NaN' }, ''),
    new RegExp('有效端口'),
  )

  assert.throws(
    () =>
      claudeConfiguration(
        {
          ...environment,
          CLAUDE_AGENT_HOME: environment.CLAUDE_AGENT_CONFIG_DIR,
        },
        '',
      ),
    new RegExp('相互独立'),
  )

  assert.throws(
    () =>
      claudeConfiguration(
        { ...environment, CODEX_HOME: environment.CLAUDE_AGENT_HOME },
        '',
      ),
    new RegExp('相互独立'),
  )
})

test('Claude 独立聊天首次创建和后续实际 CLI 参数均不默认绑定代码项目', async (context) => {
  const f = await fixture(context)
  const chat = await f.request<{ id: string; path: string }>('project.chat')
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: chat.id,
  })

  assert.equal(f.sessions.get(thread.id).cwd, chat.path)

  assert.match(
    f.sessions.get(thread.id).instructions,
    new RegExp('独立聊天，没有绑定任何代码项目'),
  )

  await f.request('turn.start', {
    projectId: chat.id,
    threadId: thread.id,
    text: '修改功能',
    settings: { customInstructions: '新的通用偏好' },
  })

  await eventually(() => !f.sessions.get(thread.id).running)
  const launches = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args: string[] })
  const launch = launches.find((entry) => entry.args.includes('--session-id'))!
  const instructions =
    launch.args[launch.args.indexOf('--append-system-prompt') + 1]

  assert.match(instructions, new RegExp('新的通用偏好'))

  assert.match(instructions, new RegExp('独立聊天，没有绑定任何代码项目'))

  assert.match(instructions, new RegExp('先询问要操作的项目或目录'))
})

test('Claude 每轮及电脑队列实际启动参数包含完整通用提示词，恢复原生会话后使用新设置', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }
  const instructions = [
    '首轮通用规则\n' + '完整规则'.repeat(1800),
    '修改后的通用规则',
    '电脑队列提交时的通用规则',
  ]

  for (const [index, customInstructions] of instructions.entries()) {
    await f.request(index === 2 ? 'promptQueue.enqueue' : 'turn.start', {
      ...scope,
      ...(index === 2 ? { id: 'instructions-queue' } : {}),
      text: 'hello',
      settings: { customInstructions },
    })

    await eventually(
      () =>
        f.sessions.get(thread.id).turns.length === index + 1 &&
        !f.sessions.get(thread.id).running,
    )
  }

  const launches = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args?: string[] })
    .filter((entry) =>
      entry.args?.some((arg) => ['--session-id', '--resume'].includes(arg)),
    )

  assert.deepEqual(
    launches.map(
      (entry) => entry.args![entry.args!.indexOf('--append-system-prompt') + 1],
    ),
    instructions.map((value) => computerUseInstructions(value)),
  )

  for (const { args } of launches) {
    if (process.platform === 'win32') {
      assert.deepEqual(JSON.parse(args![args!.indexOf('--mcp-config') + 1]), {
        mcpServers: computerUseServers(),
      })
    } else {
      assert.equal(args!.includes('--mcp-config'), false)
    }
  }

  assert.ok(launches[1].args!.includes('--resume'))

  assert.ok(launches[2].args!.includes('--resume'))
})

test('MiniMax M4 会话提供五档并向 Claude 兼容入口传递极高档', async (context) => {
  const model = 'MiniMax-M4'
  const f = await fixture(context, { CODER_API_MODEL: model })
  const models = await f.request<{ efforts: string[] }[]>('model.list')

  assert.deepEqual(models[0].efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })

  await f.request('turn.start', {
    projectId: 'project',
    threadId: thread.id,
    text: '你好',
    model,
    effort: 'xhigh',
  })

  await eventually(() =>
    f.events.some((event) => event.action === 'turn.completed'),
  )
  const launches = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')

  assert.match(launches, new RegExp('"--effort","xhigh"'))
})

test('Existing WebSocket actions stream one reply, persist UTF-8 history, and resume the CLI session', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }
  const turn = await f.request<RemoteTurn>('turn.start', {
    ...scope,
    text: '你好',
    model: 'default',
    effort: 'high',
    settings: { customInstructions: '保留中文' },
  })

  await eventually(() =>
    f.events.some((event) => event.action === 'turn.completed'),
  )
  const read = await f.request<{ thread: RemoteConversation }>(
    'thread.read',
    scope,
  )

  assert.equal(read.thread.turns.length, 1)

  assert.equal(read.thread.turns[0].id, turn.id)

  assert.equal(read.thread.turns[0].status, 'completed')

  assert.deepEqual(
    read.thread.turns[0].items
      .filter((item) => item.type === 'agentMessage')
      .map((item) => item.text),
    ['回复：你好 😀'],
  )

  assert.ok(read.thread.updatedAt < 100000000000)

  assert.equal(read.thread.context?.usedTokens, 20)

  await f.request('turn.start', { ...scope, text: '继续' })

  await eventually(
    () =>
      f.sessions.get(thread.id).turns.length === 2 &&
      !f.sessions.get(thread.id).running,
  )
  const launches = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(
      (line) => JSON.parse(line) as { args: string[]; configDirectory: string },
    )
    .filter((line) => Array.isArray(line.args))

  assert.equal(launches.length, 3)

  assert.ok(launches[1].args.includes('--session-id'))

  assert.ok(launches[2].args.includes('--resume'))

  assert.ok(
    launches.every(
      (launch) => launch.configDirectory === f.configuration.cliDirectory,
    ),
  )
  const restored = new ClaudeSessions(join(f.directory, 'sessions'))

  assert.equal(
    restored.get(thread.id).turns[0].items.at(-1)?.text,
    '回复：你好 😀',
  )
})

test(
  'Windows Claude 可接收上限长度的智能体提示词和长接力资料',
  { skip: process.platform !== 'win32' },
  async (context) => {
    const f = await fixture(context)
    const thread = await f.request<RemoteConversation>('thread.start', {
      projectId: 'project',
    })
    const customInstructions = '练'.repeat(16000)
    const workspaceContext = '既有进展'.repeat(5000)

    await f.request('turn.start', {
      projectId: 'project',
      threadId: thread.id,
      text: 'hello',
      settings: { customInstructions, workspaceContext },
    })

    await eventually(() => !f.sessions.get(thread.id).running)
    const launch = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.args?.includes('--session-id'))
      .at(-1)

    assert.ok(launch)

    assert.ok(launch.args.includes('--append-system-prompt-file'))

    assert.equal(
      launch.filePrompt,
      computerUseInstructions(customInstructions + '\n\n' + workspaceContext),
    )
  },
)

test('Cross-project access, archived submissions, stale steering, and invalid model settings are rejected', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  await assert.rejects(
    f.request('thread.read', { ...scope, projectId: 'other' }),
    new RegExp('不属于'),
  )

  await assert.rejects(
    f.request('turn.steer', { ...scope, expectedTurnId: 'old', text: '追加' }),
    new RegExp('已变化'),
  )

  await assert.rejects(
    f.request('turn.start', { ...scope, text: '任务', model: 'gpt-codex' }),
    new RegExp('实际提供'),
  )

  await assert.rejects(
    f.request('turn.start', { ...scope, text: '任务', effort: 'max' }),
    new RegExp('思考强度'),
  )

  await f.request('thread.rename', { ...scope, name: '独立 Claude 历史' })

  await f.request('thread.archive', scope)

  await assert.rejects(
    f.request('turn.start', { ...scope, text: '不能发送' }),
    new RegExp('未归档'),
  )
  const archive = await f.request<{ thread: RemoteConversation }>(
    'thread.archiveRead',
    scope,
  )

  assert.equal(archive.thread.readOnly, true)

  assert.equal(archive.thread.name, '独立 Claude 历史')
})

test('The private PC queue keeps executing after the phone disconnects and accepts IDs once', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  await f.request('turn.start', { ...scope, text: 'SLOW' })
  const queued = { ...scope, id: 'queue-id', text: '排队消息' }

  await f.request('promptQueue.enqueue', queued)

  await f.request('promptQueue.enqueue', queued)

  assert.equal(f.runtime.prompts.snapshot(thread.id).entries.length, 1)

  f.socket.terminate()

  await eventually(
    () =>
      f.sessions.get(thread.id).turns.length === 2 &&
      f.sessions.get(thread.id).turns[1].status === 'completed',
  )

  assert.equal(f.runtime.prompts.snapshot(thread.id).entries.length, 0)

  assert.equal(
    f.sessions
      .get(thread.id)
      .turns[1].items.find((item) => item.type === 'userMessage')?.text,
    '排队消息',
  )
})

test('Steering interrupts a model step and continues the same remote turn without duplicate completion', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }
  const turn = await f.request<RemoteTurn>('turn.start', {
    ...scope,
    text: 'HOLD',
  })
  const steer = await f.request<{ turnId: string }>('turn.steer', {
    ...scope,
    expectedTurnId: turn.id,
    text: '改用新方案',
  })

  assert.equal(steer.turnId, turn.id)

  await eventually(() => !f.sessions.get(thread.id).running)
  const stored = f.sessions.get(thread.id)

  assert.equal(stored.turns.length, 1)

  assert.deepEqual(
    stored.turns[0].items
      .filter((item) => item.type === 'userMessage')
      .map((item) => item.text),
    ['HOLD', '改用新方案'],
  )

  assert.equal(stored.turns[0].status, 'completed')

  await eventually(() =>
    f.events.some((event) => event.action === 'turn.completed'),
  )

  assert.equal(
    f.events.filter((event) => event.action === 'turn.completed').length,
    1,
  )
})

test('Interrupting a turn records its terminal state and pauses pending work', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }
  const turn = await f.request<RemoteTurn>('turn.start', {
    ...scope,
    text: 'HOLD',
  })

  const active = await f.request<{ pid: number; shared: boolean }>(
    'thread.resourceProcess',
    scope,
  )

  assert.ok(active.pid > 0 && active.pid !== process.pid)

  assert.equal(active.shared, false)

  await f.request('promptQueue.enqueue', {
    ...scope,
    id: 'queued-after-stop',
    text: '不可自动继续',
  })

  await f.request('turn.interrupt', { ...scope, turnId: turn.id })

  assert.equal(await f.request('thread.resourceProcess', scope), null)

  assert.equal(f.sessions.get(thread.id).turns[0].status, 'interrupted')

  assert.equal(f.sessions.get(thread.id).turns.length, 1)

  assert.equal(f.runtime.prompts.snapshot(thread.id).entries[0].status, 'error')
})

test('Claude full access allows tool callbacks without approval cards, including resumed turns', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  for (let index = 0; index < 2; index++) {
    if (index) {
      await f.request('thread.resume', scope)
    }

    await f.request('turn.start', { ...scope, text: 'PERMISSION' })

    await eventually(() => !f.sessions.get(thread.id).running)

    assert.equal(f.sessions.get(thread.id).turns[index].status, 'completed')
  }

  const permissions = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((line) => line.permission)

  assert.equal(permissions.length, 2)

  for (const { permission } of permissions) {
    assert.deepEqual(permission, {
      behavior: 'allow',
      updatedInput: {
        file_path: 'test.txt',
        old_string: 'before',
        new_string: 'after',
      },
    })
  }

  assert.equal(
    f.events.some((event) => event.action === 'approval.request'),
    false,
  )
})

test('Claude 仅当前会话切换询问，真正移除跳过权限参数并等待用户审批', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  await assert.rejects(
    f.request('thread.permission', { ...scope, permissionMode: 'invalid' }),
    new RegExp('无效'),
  )

  await f.request('thread.permission', { ...scope, permissionMode: 'ask' })

  const resumed = await f.request<{ thread: RemoteConversation }>(
    'thread.resume',
    scope,
  )

  assert.equal(resumed.thread.permissionMode, 'ask')

  await f.request('turn.start', { ...scope, text: 'PERMISSION' })

  await eventually(() =>
    f.events.some((event) => event.action === 'approval.request'),
  )

  assert.equal(f.sessions.get(thread.id).running, true)

  await assert.rejects(
    f.request('thread.permission', { ...scope, permissionMode: 'full' }),
    new RegExp('任务结束'),
  )
  const approval = f.events.find(
    (event) => event.action === 'approval.request',
  )!.payload as { id: string }

  await f.request('approval.response', {
    ...scope,
    id: approval.id,
    decision: 'accept',
  })

  await eventually(() => !f.sessions.get(thread.id).running)

  const logs = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((line) => line.args)
  const args = logs.at(-1).args as string[]

  assert.equal(args.includes('--dangerously-skip-permissions'), false)

  assert.equal(args[args.indexOf('--permission-mode') + 1], 'default')
  const other = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })

  assert.equal(other.permissionMode, 'full')
})

test('Actual AskUserQuestion callbacks use existing input cards and return answers to the CLI', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  await f.request('turn.start', { ...scope, text: 'ASK' })

  await eventually(() =>
    f.events.some((event) => event.action === 'input.request'),
  )
  const question = f.events.find((event) => event.action === 'input.request')
    ?.payload as { id: string }

  await assert.rejects(
    f.request('input.response', { ...scope, id: question.id, answers: {} }),
    new RegExp('所有问题'),
  )

  await f.request('input.response', {
    ...scope,
    id: question.id,
    answers: { '0': { answers: ['A'] } },
  })

  await eventually(() => !f.sessions.get(thread.id).running)
  const log = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')

  assert.ok(log.includes('使用哪个方案？'))

  assert.ok(log.includes('"answers":{"使用哪个方案？":"A"}'))
})

test('Compaction succeeds only after a real compact boundary and usage remains explicitly unavailable', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  await f.request('turn.start', { ...scope, text: '建立上下文' })

  await eventually(() => !f.sessions.get(thread.id).running)

  await f.request('thread.compact', scope)

  const queued = await f.request<RemotePromptQueue>('promptQueue.enqueue', {
    ...scope,
    id: 'after-compact',
    text: '压缩后继续',
  })

  assert.equal(queued.acceptedId, 'after-compact')

  await eventually(
    () =>
      f.sessions.get(thread.id).turns.length === 3 &&
      !f.sessions.get(thread.id).running,
  )

  assert.equal(f.sessions.get(thread.id).turns[1].status, 'completed')

  assert.equal(f.sessions.get(thread.id).turns[2].status, 'completed')

  assert.equal(f.runtime.prompts.snapshot(thread.id).entries.length, 0)

  assert.ok(f.events.some((event) => event.action === 'thread.compacted'))
  const usage = await f.request<{
    buckets: unknown[]
    unavailableReason: string
  }>('usage.read')

  assert.deepEqual(usage.buckets, [])

  assert.ok(usage.unavailableReason)

  await assert.rejects(
    f.request('usage.reset', { idempotencyKey: 'reset' }),
    new RegExp('不提供'),
  )
})

test('Queued Claude compaction waits for the active turn and runs before the following prompt', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  await f.request('turn.start', { ...scope, text: 'ASK' })

  await eventually(() =>
    f.events.some((event) => event.action === 'input.request'),
  )

  const queued = await f.request<RemotePromptQueue>('promptQueue.compact', {
    ...scope,
    id: 'queued-compact',
  })

  assert.equal(queued.acceptedId, 'queued-compact')

  assert.equal(queued.entries[0].kind, 'compact')

  assert.equal(queued.entries[0].status, 'pending')

  assert.equal(f.sessions.get(thread.id).turns.length, 1)

  await f.request('promptQueue.enqueue', {
    ...scope,
    id: 'after-compact',
    text: '压缩后继续',
  })

  const question = f.events.find((event) => event.action === 'input.request')
    ?.payload as { id: string }

  await f.request('input.response', {
    ...scope,
    id: question.id,
    answers: { '0': { answers: ['A'] } },
  })

  await eventually(
    () =>
      f.sessions.get(thread.id).turns.length === 3 &&
      !f.sessions.get(thread.id).running,
  )

  const [, compact, next] = f.sessions.get(thread.id).turns

  assert.equal(compact.status, 'completed')

  assert.ok(compact.items.some((item) => item.type === 'contextCompaction'))

  assert.equal(next.status, 'completed')

  assert.deepEqual(
    (await f.request<RemotePromptQueue>('promptQueue.read', scope)).entries,
    [],
  )
})

test('An ordinary reply to /compact never becomes a false compaction success', async (context) => {
  const f = await fixture(context, { CLAUDE_FIXTURE_NO_COMPACT: '1' })
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const scope = { projectId: 'project', threadId: thread.id }

  await f.request('turn.start', { ...scope, text: '建立上下文' })

  await eventually(() => !f.sessions.get(thread.id).running)

  await f.request('thread.compact', scope)

  await eventually(() => !f.sessions.get(thread.id).running)

  assert.equal(f.sessions.get(thread.id).turns[1].status, 'failed')

  assert.match(
    f.sessions.get(thread.id).turns[1].error || '',
    new RegExp('未确认上下文压缩'),
  )
})

for (const prompt of ['AUTH_ERROR', 'BAD_JSON', 'EXIT']) {
  test('CLI failure is a terminal failed turn: ' + prompt, async (context) => {
    const f = await fixture(context)
    const thread = await f.request<RemoteConversation>('thread.start', {
      projectId: 'project',
    })

    await f.request('turn.start', {
      projectId: 'project',
      threadId: thread.id,
      text: prompt,
    })

    await eventually(() => !f.sessions.get(thread.id).running)

    assert.equal(f.sessions.get(thread.id).turns[0].status, 'failed')

    assert.ok(f.sessions.get(thread.id).turns[0].error)
  })
}

test('A restart preserves interrupted history and does not report unfinished work as completed', async (context) => {
  const f = await fixture(context)
  const session = f.sessions.create('project', f.directory, '')

  session.running = true

  session.turns.push({ id: 'unfinished', status: 'inProgress', items: [] })

  f.sessions.save(session)
  const restored = new ClaudeSessions(join(f.directory, 'sessions'))

  assert.equal(restored.get(session.id).running, false)

  assert.equal(restored.get(session.id).turns[0].status, 'interrupted')
})

test('Only successfully executed real file tools produce file changes and a diff', async (context) => {
  const f = await fixture(context)

  writeFileSync(join(f.directory, 'source.txt'), '旧内容', 'utf8')
  const events: { action: string; payload: unknown }[] = []
  const turn: RemoteTurn = { id: 'turn', status: 'inProgress', items: [] }
  const translator = new ClaudeEvents(
    'thread',
    turn,
    f.directory,
    (action, payload) => events.push({ action, payload }),
    () => {},
  )

  translator.receive({
    type: 'assistant',
    message: {
      id: 'message',
      content: [
        {
          type: 'tool_use',
          id: 'failed-edit',
          name: 'Edit',
          input: {
            file_path: join(f.directory, 'source.txt'),
            old_string: '旧内容',
            new_string: '未成功的内容',
          },
        },
      ],
    },
  })

  translator.receive({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'failed-edit',
          is_error: true,
          content: 'failed',
        },
      ],
    },
  })

  assert.equal(events.filter((event) => event.action === 'turn.diff').length, 0)

  translator.receive({
    type: 'assistant',
    message: {
      id: 'message2',
      content: [
        {
          type: 'tool_use',
          id: 'successful-edit',
          name: 'Edit',
          input: {
            file_path: join(f.directory, 'source.txt'),
            old_string: '旧内容',
            new_string: '新内容',
          },
        },
      ],
    },
  })

  translator.receive({
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: 'successful-edit',
          content: 'done',
        },
      ],
    },
  })

  assert.equal(events.filter((event) => event.action === 'turn.diff').length, 1)

  assert.match(
    turn.items.find((item) => item.id === 'successful-edit')?.changes?.[0]
      .diff || '',
    new RegExp('\\+新内容'),
  )
})

test('UTF-8 code points split across stdout chunks produce one intact assistant item', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })

  await f.request('turn.start', {
    projectId: 'project',
    threadId: thread.id,
    text: 'UTF8_SPLIT',
  })

  await eventually(() => !f.sessions.get(thread.id).running)

  assert.deepEqual(
    f.sessions
      .get(thread.id)
      .turns[0].items.filter((item) => item.type === 'agentMessage')
      .map((item) => item.text),
    ['中文 😀'],
  )
})

test('Fast is opt-in for one CLI launch and requires explicit CLI confirmation', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })

  await f.request('turn.start', {
    projectId: 'project',
    threadId: thread.id,
    text: '快速任务',
    fast: true,
  })

  await eventually(() => !f.sessions.get(thread.id).running)
  const launches = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { args?: string[] })
    .filter((entry) => entry.args)
  const args = launches.at(-1)?.args || []

  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]), {
    fastMode: true,
  })

  assert.equal(f.sessions.get(thread.id).turns[0].status, 'completed')
})

test('Claude child-session messages never complete or overwrite the main conversation', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })

  await f.request('turn.start', {
    projectId: 'project',
    threadId: thread.id,
    text: 'SUBAGENT',
  })

  await eventually(() => !f.sessions.get(thread.id).running)
  const turn = f.sessions.get(thread.id).turns[0]

  assert.equal(turn.status, 'completed')

  assert.deepEqual(
    turn.items
      .filter((item) => item.type === 'agentMessage')
      .map((item) => item.text),
    ['回复：SUBAGENT 😀'],
  )
})

test('A second Claude writer cannot recover or overwrite active history', async (context) => {
  const f = await fixture(context)
  const release = acquireClaudeLock(f.directory)

  assert.throws(
    () => acquireClaudeLock(f.directory),
    new RegExp('已有代理运行'),
  )

  release()
  const releaseAgain = acquireClaudeLock(f.directory)

  releaseAgain()
})

test('Existing attachment upload actions pass a real image to the CLI and preserve history metadata', async (context) => {
  const f = await fixture(context)
  const thread = await f.request<RemoteConversation>('thread.start', {
    projectId: 'project',
  })
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=',
    'base64',
  )
  const scope = { projectId: 'project', threadId: thread.id }
  const upload = await f.request<{ id: string }>('attachment.begin', {
    projectId: 'project',
    name: '测试.png',
    size: bytes.length,
    mime: 'image/png',
    kind: 'image',
  })

  await f.request('attachment.chunk', {
    projectId: 'project',
    id: upload.id,
    offset: 0,
    data: bytes.toString('base64'),
  })

  await f.request('attachment.finish', { projectId: 'project', id: upload.id })

  await f.request('turn.start', {
    ...scope,
    text: '查看图片',
    attachmentIds: [upload.id],
  })

  await eventually(() => !f.sessions.get(thread.id).running)
  const user = f.sessions
    .get(thread.id)
    .turns[0].items.find((item) => item.type === 'userMessage')

  assert.equal(user?.attachments?.[0].name, '测试.png')

  assert.equal(user?.attachments?.[0].id, upload.id)
  const logs = readFileSync(join(f.directory, 'launches.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as {
          promptContent?: {
            type: string
            source?: { data: string; media_type: string }
          }[]
        },
    )
  const image = logs
    .flatMap((entry) => entry.promptContent || [])
    .find((block) => block.type === 'image')

  assert.equal(image?.source?.media_type, 'image/png')

  assert.equal(image?.source?.data, bytes.toString('base64'))
})

test('逐块下发的完整消息与流式消息按类型对账，思考后的正文不会重复显示', (context) => {
  const events: { action: string; payload: unknown }[] = []
  const turn: RemoteTurn = { id: 'turn', status: 'inProgress', items: [] }
  const directory = mkdtempSync(join(tmpdir(), 'coder-claude-events-'))

  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const translator = new ClaudeEvents(
    'thread',
    turn,
    directory,
    (action, payload) => events.push({ action, payload }),
    () => {},
  )
  const stream = (event: Record<string, unknown>) =>
    translator.receive({ type: 'stream_event', event })

  stream({ type: 'message_start', message: { id: 'message' } })

  for (const [index, type, field, text] of [
    [0, 'thinking', 'thinking', '先分析'],
    [1, 'text', 'text', '切换 CLI 会经过 resetCliState'],
  ] as const) {
    stream({
      type: 'content_block_start',
      index,
      content_block: { type, [field]: '' },
    })

    stream({
      type: 'content_block_delta',
      index,
      delta: { type: type + '_delta', [field]: text },
    })

    stream({ type: 'content_block_stop', index })

    translator.receive({
      type: 'assistant',
      message: { id: 'message', content: [{ type, [field]: text }] },
    })
  }

  assert.deepEqual(
    turn.items.map((item) => [item.id, item.type, item.text, item.status]),
    [
      ['message:0', 'reasoning', '先分析', 'completed'],
      [
        'message:1',
        'agentMessage',
        '切换 CLI 会经过 resetCliState',
        'completed',
      ],
    ],
  )
})

for (const chunked of [false, true]) {
  test(`加密思考块不占用正文匹配位置，完整消息不会重复正文：逐块=${chunked}`, () => {
    const turn: RemoteTurn = { id: 'turn', status: 'inProgress', items: [] }
    const translator = new ClaudeEvents(
      'thread',
      turn,
      process.cwd(),
      () => {},
      () => {},
    )
    const blocks = [
      { type: 'redacted_thinking', data: 'encrypted' },
      { type: 'text', text: '唯一正文' },
    ]
    const stream = (event: Record<string, unknown>) =>
      translator.receive({ type: 'stream_event', event })

    stream({ type: 'message_start', message: { id: 'message' } })

    blocks.forEach((block, index) => {
      stream({
        type: 'content_block_start',
        index,
        content_block:
          block.type === 'text' ? { type: 'text', text: '' } : block,
      })

      if (block.type === 'text') {
        stream({
          type: 'content_block_delta',
          index,
          delta: { type: 'text_delta', text: block.text },
        })
      }

      stream({ type: 'content_block_stop', index })

      if (chunked) {
        translator.receive({
          type: 'assistant',
          message: { id: 'message', content: [block] },
        })
      }
    })

    if (!chunked) {
      translator.receive({
        type: 'assistant',
        message: { id: 'message', content: blocks },
      })
    }

    assert.deepEqual(turn.items, [
      {
        id: 'message:1',
        type: 'agentMessage',
        text: '唯一正文',
        status: 'completed',
      },
    ])
  })
}
