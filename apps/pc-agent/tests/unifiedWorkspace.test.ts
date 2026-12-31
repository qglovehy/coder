import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { EventEmitter, once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import {
  setImmediate as settle,
  setTimeout as delay,
} from 'node:timers/promises'
import { WebSocket } from 'ws'
import { apiCliTypes, type CliProvider } from '@coder/protocol/apiConnections'
import { assistantAttachmentScope } from '@coder/protocol/attachments'
import type {
  RemoteConversation,
  RemoteMessage,
  RemoteModel,
  RemoteProject,
  RemotePromptQueue,
  RemoteThreadUsage,
  RemoteTurn,
} from '@coder/protocol/remote'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import { AssistantTeam } from '../src/services/AssistantTeam'
import { PersonalAssistant } from '../src/services/PersonalAssistant'
import { PromptLibrary } from '../src/services/PromptLibrary'
import { UnifiedWorkspace } from '../src/services/UnifiedWorkspace'
import { TaskSchedules } from '../src/services/TaskSchedules'
import { nextChinaCalendarTime } from '../src/services/TaskScheduleCalendar'
import { taskScheduleAttachmentScope, type TaskSchedule } from '@coder/protocol/taskSchedule'
import { WorkspaceHistory } from '../src/services/WorkspaceHistory'
import { mixedAnswerVersion } from '@coder/protocol/mixedAnswer'
import { mixedAnswerExamples } from '@coder/mixed-answer/source'
import { conversationMixedInstruction } from '../src/services/MixedAnswers'
import { PromptQueue } from '../src/services/PromptQueue'
import { PersonalKnowledge } from '../src/services/PersonalKnowledge'
import {
  configureSoulMemory,
  soulAgentSettings,
  soulProgress,
} from '../src/services/SoulMemory'
import { workspaceHandoff } from '../src/services/WorkspaceHandoff'
import { AgentGateway, type AgentClient } from '../src/websocket/AgentGateway'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { ApiConnections } from '../src/api/ApiConnections'
import { RemoteCliConnection } from '../src/websocket/RemoteCliConnection'
import { WorkspacePlugins } from '../../../packages/plugin-harness/src/WorkspacePlugins'
import {
  assistantWorkProject,
  newProjectTaskVersion,
} from '../../../packages/feature-catalog/src/workspace'
import type { PluginView } from '../../../packages/plugin-sdk/src/index'
import {
  effectiveInstructions,
  userSettings,
} from '../src/services/UserSettings'

type Payload = Record<string, unknown>

/** 创建模拟原生 CLI，保留真实业务协议边界和可控事件。 */
class Engine {
  projects: (RemoteProject & { hidden?: boolean })[] = []
  sessions = new Map<string, RemoteConversation>()
  calls: { action: string; payload: Payload }[] = []
  files = new Map<
    string,
    {
      data: string
      name: string
      size: number
      mime: string
      projectId: string
    }
  >()
  fail = false
  authenticationRequired = false
  queue: Payload[] = []
  changed: (action: string, payload: Payload) => void = () => {}
  models: RemoteModel[]
  skills: {
    name: string
    displayName: string
    description: string
    path: string
    enabled: boolean
  }[] = []

  /** 提供各引擎不同的真实模型目录。
   * @param provider 模拟接入标识。
   */
  constructor(readonly provider: CliProvider) {
    this.models = [
      {
        id: provider + '-model',
        name: provider,
        isDefault: true,
        defaultEffort: provider === 'codex' ? 'medium' : 'high',
        efforts:
          provider === 'deepseek'
            ? []
            : provider === 'codex'
              ? ['low', 'medium', 'high']
              : ['low', 'high'],
        ...(provider === 'codex' ? { fastServiceTier: 'priority' } : {}),
      },
    ]
  }

  /** 返回设备状态、历史和执行结果，拒绝不存在的原生会话。
   * @param action 原生动作。
   * @param payload 业务参数。
   * @param client 独立原生订阅。
   */
  async handle(
    action: string,
    payload: Payload,
    client: AgentClient,
  ): Promise<unknown> {
    this.calls.push({ action, payload: structuredClone(payload) })

    if (this.fail) {
      throw new Error('模拟引擎离线')
    }

    if (action === 'device.switchCli' || action === 'device.status') {
      return {
        online: true,
        cliProvider: this.provider,
        capabilities: [
          ...(this.authenticationRequired ? ['auth.status', 'auth.login'] : []),
          'thread.read',
          'thread.context',
          'thread.permission',
          'thread.archiveList',
          'promptQueue.enqueue',
          'usage.read',
          ...(this.provider !== 'deepseek' ? ['thread.permission.ask'] : []),
        ],
      }
    }

    if (action === 'model.list') {
      return this.models
    }

    if (action === 'skill.list') {
      return { skills: this.skills, errors: [] }
    }

    if (action === 'auth.status') {
      return {
        state: this.authenticationRequired ? 'required' : 'authenticated',
      }
    }

    if (action === 'usage.read') {
      return {
        buckets: [{ id: this.provider, name: this.provider }],
        fetchedAt: Date.now(),
      }
    }

    if (action === 'project.list' || action === 'project.catalog') {
      return structuredClone(this.projects)
    }

    if (action === 'project.add') {
      const existing = this.projects.find(
        (entry) => entry.path === payload.path,
      )
      const project = existing || {
        id: randomUUID(),
        path: String(payload.path),
        name: String(payload.name),
      }

      if (!existing) {
        this.projects.push(project)
      }

      return project
    }

    if (action === 'thread.archiveList') {
      return {
        threads: [...this.sessions.values()].filter((entry) => entry.archived),
        nextCursor: null,
      }
    }

    if (action === 'thread.list') {
      return {
        threads: [...this.sessions.values()]
          .filter(
            (entry) => entry.projectId === payload.projectId && !entry.archived,
          )
          .map((entry) => ({ ...entry, turns: [] })),
        nextCursor: null,
      }
    }

    if (action === 'thread.start') {
      const session: RemoteConversation = {
        id: randomUUID(),
        projectId: String(payload.projectId),
        name: '新会话',
        updatedAt: Date.now() / 1000,
        turns: [],
        permissionMode: 'full',
      }

      this.sessions.set(session.id, session)

      client.threads.add(session.id)

      return structuredClone(session)
    }

    if (action.startsWith('attachment.')) {
      if (action === 'attachment.begin') {
        const id = randomUUID()

        this.files.set(id, {
          data: '',
          name: String(payload.name),
          size: Number(payload.size),
          mime: String(payload.mime),
          projectId: String(payload.projectId),
        })

        return { id }
      }
      const id = String(payload.id)
      const file = this.files.get(id)!

      assert.equal(file.projectId, payload.projectId)

      if (action === 'attachment.chunk') {
        file.data += String(payload.data)

        return { offset: Buffer.from(file.data, 'base64').length }
      }

      if (action === 'attachment.read') {
        return { id, ...file, data: file.data, offset: file.size }
      }

      return {
        id,
        name: file.name,
        size: file.size,
        mime: file.mime,
        kind: 'file',
      }
    }
    const session = this.sessions.get(String(payload.threadId))

    assert.ok(session, '原生会话必须在正确引擎存在')

    assert.equal(session.projectId, payload.projectId)

    if (action === 'thread.unarchive') {
      session.archived = false

      return { archived: false }
    }

    if (action === 'thread.resourceProcess') {
      assert.ok(client.threads.has(session.id))

      return session.running
        ? { pid: process.pid, shared: this.provider === 'codex' }
        : null
    }

    if (
      [
        'thread.resume',
        'thread.read',
        'thread.export',
        'thread.archiveRead',
      ].includes(action)
    ) {
      client.threads.add(session.id)

      return {
        thread: {
          ...structuredClone(session),
          readOnly: action === 'thread.read' || action === 'thread.export',
        },
        activeTurnId: session.running ? session.turns.at(-1)?.id : '',
        approvals: [],
        questions: [],
        promptQueue: {
          threadId: session.id,
          revision: 0,
          entries: this.queue,
          acceptedIds: [],
        },
      }
    }

    if (action === 'thread.permission') {
      session.permissionMode = payload.permissionMode as 'ask' | 'full'

      return { threadId: session.id, permissionMode: session.permissionMode }
    }

    if (action === 'promptQueue.execution') {
      this.queue = this.queue.map((entry) =>
        entry.status === 'sending'
          ? entry
          : {
              ...entry,
              model: payload.model,
              effort: payload.effort,
              fast: payload.fast,
            },
      )
      const result = {
        threadId: session.id,
        entries: this.queue,
        revision: 1,
        acceptedIds: [],
      }

      this.changed('promptQueue.updated', result)

      return result
    }

    if (action === 'promptQueue.read') {
      return {
        threadId: session.id,
        entries: this.queue,
        revision: 0,
        acceptedIds: [],
      }
    }

    if (action === 'turn.start') {
      assert.equal(session.running, undefined)
      const turn: RemoteTurn = {
        id: randomUUID(),
        status: 'inProgress',
        items: [
          {
            id: randomUUID(),
            type: 'userMessage',
            text: String(payload.text),
            attachments: ((payload.attachmentIds as string[]) || []).map(
              (id) => {
                const file = this.files.get(id)!

                return {
                  id,
                  name: file.name,
                  mime: file.mime,
                  size: file.size,
                  kind: 'file',
                }
              },
            ),
          },
        ],
      }

      session.turns.push(turn)

      session.running = true

      this.changed('turn.started', {
        threadId: session.id,
        turn: structuredClone(turn),
      })

      return structuredClone(turn)
    }

    if (action === 'turn.interrupt') {
      assert.equal(payload.turnId, session.turns.at(-1)?.id)

      this.complete(session.id, 'interrupted')

      return { interrupted: true }
    }

    throw new Error('未模拟动作：' + action)
  }

  /** 以可控方式完成后台任务并推送完整轮次。
   * @param id 原生会话标识。
   * @param status 终态。
   * @param reply Optional final output from the simulated model.
   */
  complete(
    id: string,
    status = 'completed',
    reply = this.provider + ' 已完成，修改了 src/main.ts',
  ) {
    const session = this.sessions.get(id)!
    const turn = session.turns.at(-1)!

    turn.status = status

    turn.items.push({
      id: randomUUID(),
      type: 'agentMessage',
      text: reply,
    })

    delete session.running

    this.changed('turn.completed', {
      threadId: id,
      turn: structuredClone(turn),
    })
  }
}

/** 创建隔离目录并验证清理范围。
 * @param context 当前测试生命周期。
 */
function directory(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coder-unified-'))

  context.after(() => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })

  return root
}

/** 创建不触及真实账号、模型或业务数据的工作区。
 * @param context 当前测试生命周期。
 * @param secondary 是否加入独立 Codex2 引擎。
 * @param grok 是否加入 Grok 引擎验证跨 CLI 接力。
 * @param knowledgeEnabled 是否提供真实的本地知识库。
 * @param generateImages 模拟图片服务返回的字节。
 * @param shareSkills 是否启用主 Codex 技能的跨接入共享。
 */
function fixture(
  context: TestContext,
  secondary = false,
  grok = false,
  knowledgeEnabled = false,
  generateImages?: (prompt: string, count: number) => Promise<Buffer[]>,
  shareSkills = false,
) {
  const root = directory(context)
  const path = join(root, 'project')

  mkdirSync(path)
  const registry = new ProjectRegistry([], join(root, 'projects.json'))
  const engines = new Map<CliProvider, Engine>(
    [
      'codex',
      ...(secondary ? ['codex2'] : []),
      'codex2',
      'deepseek',
      'deepseek',
      ...(grok ? ['grok'] : []),
    ].map((provider) => [
      provider as CliProvider,
      new Engine(provider as CliProvider),
    ]),
  )
  const events: { action: string; payload: Payload; threadId?: string }[] = []
  const knowledge = knowledgeEnabled
    ? new PersonalKnowledge(
        {
          list: () => [],
          complete: async () => {
            throw new Error('普通会话只应执行一次模型调用')
          },
        },
        join(root, 'knowledge'),
      )
    : undefined
  const workspace = new UnifiedWorkspace(
    registry,
    join(root, 'workspace'),
    () => [...engines.keys()],
    (provider, _key, action, payload, client) =>
      engines.get(provider)!.handle(action, payload, client),
    (action, payload, threadId) =>
      events.push({ action, payload: payload as Payload, threadId }),
    undefined,
    knowledge,
    generateImages,
    shareSkills ? () => ({ skills: [], errors: [] }) : undefined,
    () => ({
      activeId: 'ai-full-stack',
      categories: [
        { id: 'ai-full-stack', name: 'AI全栈', instructions: '默认开发提示词' },
        {
          id: 'prompt-review',
          name: '验收',
          instructions: '已保存的验收提示词',
        },
      ],
    }),
  )

  for (const [provider, engine] of engines) {
    engine.changed = (action, payload) => {
      workspace.event(provider, action, payload)
    }
  }
  const phone: AgentClient = {
    socket: new EventEmitter() as unknown as WebSocket,
    authenticated: true,
    alive: true,
    threads: new Set(),
  }
  const request = (
    action: string,
    payload: Payload = {},
    provider: CliProvider = 'codex',
  ) => workspace.handle(provider, action, payload, phone)

  context.after(() => workspace.close())

  return {
    root,
    path,
    registry,
    engines,
    workspace,
    events,
    phone,
    request,
    knowledge,
  }
}

test('法定工作日包含补班，节假日只包含公布的假期，按北京时间排程', () => {
  const time = (value: string) => Date.parse(value + '+08:00')

  for (const [repeat, anchor, expected] of [
    ['workday', '2026-10-01T09:30', '2026-10-08T09:30'],
    ['workday', '2026-10-10T09:30', '2026-10-10T09:30'],
    ['workday', '2027-01-30T00:30', '2027-01-31T00:30'],
    ['holiday', '2027-01-30T09:30', '2027-02-05T09:30'],
    ['holiday', '2026-12-31T09:30', '2027-01-01T09:30'],
  ] as const) {
    assert.equal(nextChinaCalendarTime(time(anchor), repeat, time(anchor) - 1), time(expected))
  }

  const target = time('2027-10-07T09:30')

  assert.equal(nextChinaCalendarTime(target, 'holiday', target), null)

  assert.equal(nextChinaCalendarTime(time('2027-02-05T09:30'), 'holiday', time('2027-02-06T09:30')), time('2027-02-07T09:30'))
})

test('自定义定时任务重启后按顺序执行每个日期，补跑时不会重复或漏跑', async (context) => {
  const f = fixture(context)
  const path = join(f.root, 'custom-schedules.json')
  const provider = { provider: 'codex' as const }
  const started: number[] = []
  const port = {
    ready: async () => {},
    start: async (_task: TaskSchedule, run: TaskSchedule['runs'][number]) => {
      started.push(run.at)

      return run.id
    },
    status: () => ({ state: 'completed' as const }),
    changed: () => {},
  }
  let schedules = new TaskSchedules(path, port)

  context.after(() => schedules.close())
  const request = (action: string, input?: unknown) =>
    schedules.handle(action, input, provider)
  const first = Date.now() + 60_000
  const second = first + 60_000
  const input = {
    id: 'custom-schedule',
    name: '整理笔记',
    text: '整理工作目录的笔记',
    at: first,
    repeat: 'custom',
    dates: [second, first],
  }

  assert.throws(
    () => request('create', { ...input, dates: [first, first] }),
    new RegExp('不同'),
  )

  assert.throws(
    () => request('create', { ...input, dates: [second] }),
    new RegExp('第一个'),
  )

  assert.throws(
    () =>
      request('create', {
        ...input,
        at: first - 180_000,
        dates: [first - 180_000, second],
      }),
    new RegExp('未来'),
  )

  assert.throws(
    () =>
      request('create', {
        ...input,
        dates: Array.from({ length: 31 }, (_, i) => first + i * 60_000),
      }),
    new RegExp('最多 30 个'),
  )

  assert.deepEqual(request('list').tasks, [])

  const task = request('create', input).tasks[0]

  assert.deepEqual(task.dates, [first, second])

  assert.equal(task.nextAt, first)

  assert.equal(
    request('create', { ...input, dates: [first, second] }).tasks.length,
    1,
  )

  schedules.close()

  schedules = new TaskSchedules(path, port)

  await schedules.tick(first - 1)

  assert.deepEqual(started, [])

  await schedules.tick(second + 1)

  assert.deepEqual(started, [first])

  assert.equal(request('list').tasks[0].nextAt, second)

  await schedules.tick(second + 2)

  await schedules.tick(second + 3)

  await schedules.tick(second + 4)

  await schedules.tick(second + 5)

  const completed = request('list').tasks[0]

  assert.deepEqual(started, [first, second])

  assert.deepEqual(
    completed.runs.map(({ state }) => state),
    ['completed', 'completed'],
  )

  assert.equal(completed.nextAt, null)

  assert.equal(completed.enabled, false)
})

test('定时任务在小 R 目录执行，未登录不发送，附件重启后仍随任务执行', async (context) => {
  const f = fixture(context)
  const provider = { provider: 'codex' as const }
  const file = join(f.root, 'task-schedules.json')
  const port = {
    start: (task: TaskSchedule, run: { id: string }) =>
      f.workspace.startScheduledTask(provider, { ...task, id: run.id }),
    ready: () => f.workspace.requireScheduledTaskAccess(provider),
    status: (threadId: string) => f.workspace.scheduledTaskStatus(threadId),
    changed: () => {},
  }
  const engine = f.engines.get('codex')!
  const original = engine.handle.bind(engine)
  const queue = new PromptQueue(
    undefined,
    (snapshot) => engine.changed('promptQueue.updated', { ...snapshot }),
    () => true,
    async (entry) =>
      original('turn.start', {
        ...entry,
        attachmentIds: entry.attachments.map(({ id }) => id),
      }, f.phone),
  )

  engine.handle = async (action, payload, client) => {
    if (action !== 'promptQueue.enqueue') {
      return original(action, payload, client)
    }

    engine.calls.push({ action, payload: structuredClone(payload) })
    const { id, threadId, projectId, text } = payload as Record<
      'id' | 'threadId' | 'projectId' | 'text',
      string
    >

    assert.ok(client.threads.has(threadId))

    queue.enqueue({
      id,
      threadId,
      projectId,
      text,
      settings: userSettings(payload.settings),
      attachments: (payload.attachmentIds as string[]).map((id) => {
        const { name, mime, size } = engine.files.get(id)!

        return { id, name, mime, size, kind: mime.startsWith('image/') ? 'image' : 'file' }
      }),
      status: 'pending',
      error: '',
    })

    return { ...queue.snapshot(threadId), acceptedId: id }
  }
  let schedules = new TaskSchedules(file, port, f.workspace.attachments)

  context.after(() => schedules.close())
  const request = (action: string, payload?: unknown) =>
    schedules.handle(action, payload, provider, f.phone)
  const projectId = taskScheduleAttachmentScope
  const uploaded = []

  for (const [name, mime, data] of [
    ['reference.png', 'image/png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV9sAAAAASUVORK5CYII='],
    ['notes.txt', 'text/plain', Buffer.from('附件正文').toString('base64')],
  ]) {
    const { id } = (await f.request('attachment.begin', {
      projectId, name, mime, size: Buffer.from(data, 'base64').length,
    })) as { id: string }

    await f.request('attachment.chunk', { projectId, id, offset: 0, data })

    await f.request('attachment.finish', { projectId, id })

    uploaded.push({ id, data })
  }
  const at = Date.now() + 1000
  const input = {
    id: 'task-schedule-test',
    name: '整理笔记',
    text: '整理工作目录的笔记',
    at,
    repeat: 'daily',
    attachmentIds: uploaded.map(({ id }) => id),
  }

  assert.throws(
    () => request('create', { ...input, at: Date.now() - 1 }),
    new RegExp('未来'),
  )
  const task = request('create', input).tasks[0]

  assert.deepEqual(task.attachments?.map(({ kind }) => kind), ['image', 'file'])

  assert.throws(() => request('create', { ...input, id: 'another-task' }), new RegExp('附件已失效'))

  assert.equal(request('create', input).tasks.length, 1)

  schedules.close()

  schedules = new TaskSchedules(file, port, f.workspace.attachments)

  assert.throws(
    () => request('pause', { id: task.id, revision: 0 }),
    new RegExp('任务已变化'),
  )

  await schedules.tick(at - 1)

  assert.equal(engine.sessions.size, 0)

  engine.authenticationRequired = true

  await assert.rejects(schedules.runNow(task, provider), new RegExp('请先登录'))

  await schedules.tick(at + 16000)

  assert.equal(engine.sessions.size, 0)

  assert.equal(request('list').tasks[0].nextAt, at)

  assert.deepEqual(request('list').tasks[0].runs, [])

  assert.ok(!engine.calls.some(({ action }) => action === 'promptQueue.enqueue'))

  engine.authenticationRequired = false

  await schedules.tick(at + 32000)
  const first = request('list').tasks[0].runs[0]

  assert.equal(first.state, 'queued')

  assert.ok(first.threadId)
  const record = f.workspace.history.conversations.get(first.threadId)!

  assert.equal(record.projectId, assistantWorkProject.id)

  assert.equal(record.permissionMode, 'ask')

  const sent = engine.calls.find(({ action }) => action === 'promptQueue.enqueue')!.payload
  const sentAttachments = sent.attachmentIds as string[]

  assert.deepEqual(sentAttachments.map((id) => engine.files.get(id)?.data), uploaded.map(({ data }) => data))

  assert.match(
    f.registry.resolve(record.projectId),
    new RegExp('assistant-workspace.*tasks'),
  )

  assert.throws(() => request('remove', task), new RegExp('执行结束'))

  await assert.rejects(schedules.runNow(task, provider), new RegExp('正在进行'))

  schedules.close()

  schedules = new TaskSchedules(file, port, f.workspace.attachments)

  assert.equal(request('list').tasks[0].runs[0].id, first.id)

  for (
    let i = 0;
    i < 50 && !engine.sessions.get(record.bindings[0].threadId)?.running;
    i++
  ) {
    await delay(10)
  }

  await schedules.tick(at)

  assert.equal(request('list').tasks[0].runs[0].state, 'running')

  assert.deepEqual(
    engine.calls.find(({ action }) => action === 'turn.start')?.payload.attachmentIds,
    sentAttachments,
  )

  engine.complete(record.bindings[0].threadId)

  await schedules.tick(at)
  const updated = request('list').tasks[0]

  assert.equal(updated.runs[0].state, 'completed')

  assert.ok(updated.nextAt! > at)

  assert.equal(engine.sessions.size, 1)
  const paused = request('pause', updated).tasks[0]

  assert.equal(paused.nextAt, null)

  await schedules.tick(updated.nextAt!)

  assert.equal(engine.sessions.size, 1)

  assert.deepEqual(request('remove', paused).tasks, [])

  assert.throws(() => f.workspace.attachments.queued(projectId, uploaded.map(({ id }) => id)))

  assert.ok(sentAttachments.every((id) => engine.files.has(id)))
})

test('查询指定会话额度使用该会话的接入，归属错误或模型已切换时拒绝结果', async (context) => {
  const f = fixture(context, true)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '额度测试',
  })) as RemoteProject
  const target = (await f.request(
    'thread.start',
    { projectId: project.id },
    'codex2',
  )) as RemoteConversation
  const other = (await f.request(
    'thread.start',
    { projectId: project.id },
    'deepseek',
  )) as RemoteConversation
  const request = { projectId: project.id, threadId: target.id }
  const usage = (await f.request(
    'thread.usage',
    request,
    'deepseek',
  )) as RemoteThreadUsage

  assert.deepEqual(usage.execution, { provider: 'codex2', model: undefined })

  assert.equal(usage.usage.buckets[0].id, 'codex2')

  assert.deepEqual([...f.phone.threads], [other.id])

  assert.deepEqual(await f.request('thread.context', request), {
    threadId: target.id,
    context: null,
  })

  assert.deepEqual([...f.phone.threads], [other.id])

  assert.equal(
    f.engines
      .get('deepseek')!
      .calls.some(({ action }) => action === 'usage.read'),
    false,
  )

  await assert.rejects(
    f.request('thread.usage', { ...request, threadId: 'missing' }),
    new RegExp('会话不存在'),
  )
  const anotherProject = (await f.request('project.add', {
    path: f.root,
    name: '其他项目',
  })) as RemoteProject

  await assert.rejects(
    f.request('thread.usage', { ...request, projectId: anotherProject.id }),
    new RegExp('不属于当前项目'),
  )

  await assert.rejects(
    f.request('thread.context', { ...request, projectId: anotherProject.id }),
    new RegExp('不属于当前项目'),
  )
  const waiting = Promise.withResolvers<typeof usage.usage>()
  const codex = f.engines.get('codex2')!
  const original = codex.handle.bind(codex)

  context.mock.method(
    codex,
    'handle',
    (action: string, payload: Payload, client: AgentClient) =>
      action === 'usage.read'
        ? waiting.promise
        : original(action, payload, client),
  )
  const pending = f.request('thread.usage', request, 'deepseek')

  await f.request('thread.read', request, 'deepseek')

  await f.request('thread.execution', {
    ...request,
    executionRevision: target.executionRevision,
    execution: { provider: 'deepseek', model: 'deepseek-model' },
  })

  waiting.resolve(usage.usage)

  await assert.rejects(pending, new RegExp('模型已变化'))
})

test('小R领取后若会话轮次、模型或修订已变，不允许向原会话派发', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '并发测试',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const baseline = {
    count: 0,
    revision: thread.executionRevision,
    provider: 'codex',
  }

  for (const change of [
    { count: 1 },
    { provider: 'codex2' },
    { revision: -1 },
  ]) {
    await assert.rejects(
      f.request('turn.start', {
        projectId: project.id,
        threadId: thread.id,
        text: '继续',
        assistantExpected: { ...baseline, ...change },
      }),
      new RegExp('已变化'),
    )
  }

  assert.equal(f.engines.get('codex')!.sessions.size, 0)

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.turns.length,
    0,
  )
})

test('小R派发成功才固定会话智能体，重开后继续使用，手动可恢复默认', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '智能体测试',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!
  const previous = f.workspace.history.create(project.id, { provider: 'codex' })
  const dispatch = () =>
    f.workspace.handle(
      'codex',
      'turn.start',
      {
        ...scope,
        text: '验证交互',
        settings: {
          agentId: 'prompt-review',
          customInstructions: '小R本轮验收分工',
        },
      },
      f.phone,
      { pin: 'prompt-review' },
    )

  engine.fail = true

  await assert.rejects(dispatch(), new RegExp('离线'))

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.agentId,
    undefined,
  )

  engine.fail = false

  await dispatch()

  const listing = (await f.request('thread.list', {
    projectId: project.id,
  })) as { threads: RemoteConversation[] }

  assert.deepEqual(
    listing.threads.map(({ id }) => id),
    [thread.id, previous.id],
  )

  assert.ok(
    f.events.some(
      ({ action, payload }) =>
        action === 'thread.status' &&
        payload.threadId === thread.id &&
        payload.newMessage === true &&
        (payload.thread as RemoteConversation | undefined)?.name === '验证交互',
    ),
  )

  const started = () =>
    engine.calls.filter(({ action }) => action === 'turn.start').at(-1)!.payload

  assert.equal(
    userSettings(started().settings).customInstructions,
    '小R本轮验收分工',
  )

  assert.deepEqual(
    f.events.find(({ action }) => action === 'thread.agent'),
    {
      action: 'thread.agent',
      threadId: thread.id,
      payload: { threadId: thread.id, agentId: 'prompt-review' },
    },
  )

  const nativeId = String(started().threadId)

  engine.complete(nativeId)

  const stored = new WorkspaceHistory(join(f.root, 'workspace'))

  assert.equal(stored.conversations.get(thread.id)?.agentId, 'prompt-review')

  const reopened = (await f.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(reopened.thread.agentId, 'prompt-review')

  await f.request('turn.start', {
    ...scope,
    text: '继续验收',
    settings: { agentId: 'ai-full-stack', customInstructions: '客户端旧设置' },
  })

  assert.equal(
    userSettings(started().settings).customInstructions,
    '已保存的验收提示词',
  )

  engine.complete(nativeId)

  assert.deepEqual(await f.request('thread.agent', { ...scope, agentId: '' }), {
    agentId: '',
  })

  await f.request('turn.start', { ...scope, text: '按默认继续' })

  assert.equal(
    userSettings(started().settings).customInstructions,
    '默认开发提示词',
  )
})

test('会话中点击答复里的桌面 Markdown 链接可直接读取正文', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '答复预览',
  })) as RemoteProject
  const projectId = project.id
  const thread = (await f.request('thread.start', {
    projectId,
  })) as RemoteConversation
  const engine = f.engines.get('codex')!
  const path = join(realpathSync(f.root), '小R - 需求.md').replaceAll('\\', '/')

  writeFileSync(path, '# 需求')

  await f.request('turn.start', {
    projectId,
    threadId: thread.id,
    text: '整理文档',
  })

  engine.complete(
    [...engine.sessions.keys()][0],
    'completed',
    '[打开文档](' + encodeURI(path) + ')',
  )
  const result = await f.request('file.open', { projectId, path })

  assert.deepEqual(result, {
    kind: 'text',
    canReveal: ['win32', 'darwin'].includes(process.platform),
    page: {
      projectId,
      url: resolve(path),
      title: '小R - 需求.md',
      format: 'markdown',
      text: '# 需求',
      truncated: false,
    },
  })
})

test('工作区文件链接可在空项目下解析绝对路径，其他文件操作仍要求项目', async (context) => {
  const f = fixture(context)

  assert.equal(f.workspace.handles('file.open'), true)

  await assert.rejects(
    f.request('file.open', { path: join(f.root, '未生成的报告.pdf') }),
    new RegExp('文件或目录不可访问'),
  )

  await assert.rejects(
    f.request('file.open', { projectId: '', path: '报告.pdf' }),
    new RegExp('完整的本地文件路径'),
  )

  await assert.rejects(
    f.request('file.prepare', {
      projectId: '',
      path: join(f.root, '未生成的报告.pdf'),
    }),
    new RegExp('项目无效'),
  )
})

test('knowledge citations stay with their own turn through completion, later questions, reload and export', async (context) => {
  const f = fixture(context, false, false, true)
  const histories: (readonly string[] | undefined)[] = []

  context.mock.method(
    f.knowledge!,
    'conversationContext',
    async (
      ...[question, , report, , history]: Parameters<
        PersonalKnowledge['conversationContext']
      >
    ) => {
      histories.push(history)
      const citations =
        question === '没有资料'
          ? []
          : [
              {
                number: 1,
                id: question,
                kind: 'source' as const,
                title: question,
                date: '',
                excerpt: question + '的命中原文',
              },
            ]

      report?.({ stage: citations.length ? 'found' : 'empty', citations })

      return citations.length ? JSON.stringify(citations) : undefined
    },
  )
  const project = (await f.request('project.add', {
    path: f.path,
    name: 'Citation history',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
    knowledgeScope: 'all',
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!
  const changed = engine.changed

  engine.changed = (action, payload) => {
    if (action === 'turn.started') {
      const turn = payload.turn as RemoteTurn
      const text = turn.items[0].text
      const offset = engine.calls.at(-1)?.payload.soulCitationOffset

      assert.equal(offset, text === '没有资料' ? undefined : 1)

      if (text !== '第一轮') {
        turn.knowledgeCitations = [
          {
            id: 'memory-' + text,
            kind: 'source',
            origin: 'soul',
            title: '上次的进展',
            date: '2026-12-11',
            number: Number(offset ?? 0) + 1,
            excerpt: '已记录测试结果',
          },
        ]
      }
    }

    changed(action, payload)
  }
  const ids: string[] = []

  for (const text of ['第一轮', '第二轮', '没有资料']) {
    const turn = (await f.request('turn.start', {
      ...scope,
      text,
      ragHistory: ['client supplied history'],
    })) as RemoteTurn

    ids.push(turn.id)

    assert.deepEqual(
      engine.calls.at(-1)?.payload.ragHistory ?? [],
      histories.at(-1),
    )

    assert.deepEqual(
      turn.knowledgeCitations?.map(({ number, origin }) => [number, origin]),
      text === '第一轮'
        ? [[1, undefined]]
        : text === '第二轮'
          ? [
              [1, undefined],
              [2, 'soul'],
            ]
          : [[1, 'soul']],
    )

    const nativeThreadId = [...engine.sessions.keys()][0]

    engine.complete(nativeThreadId)

    if (text === '第二轮') {
      engine.changed('turn.knowledgeCitations', {
        threadId: nativeThreadId,
        turnId: engine.sessions.get(nativeThreadId)!.turns.at(-1)!.id,
        citations: turn.knowledgeCitations!.filter(
          ({ origin }) => origin === 'soul',
        ),
      })
    }
  }

  assert.deepEqual(histories, [[], ['第一轮'], ['第一轮', '第二轮']])

  for (const action of ['thread.resume', 'thread.export']) {
    const result = (await f.request(action, {
      ...scope,
      historyLimit: 'all',
    })) as { thread: RemoteConversation }

    assert.deepEqual(
      result.thread.turns.map((turn) =>
        turn.knowledgeCitations?.map(({ id }) => id),
      ),
      [['第一轮'], ['第二轮', 'memory-第二轮'], ['memory-没有资料']],
    )

    assert.deepEqual(
      result.thread.turns.map(({ id }) => id),
      ids,
    )
  }

  const saved = new WorkspaceHistory(
    join(f.root, 'workspace'),
  ).conversations.get(thread.id)!

  assert.deepEqual(
    saved.turns.map((turn) => turn.knowledgeCitations?.map(({ id }) => id)),
    [['第一轮'], ['第二轮', 'memory-第二轮'], ['memory-没有资料']],
  )

  f.workspace.close()
})

test('queued knowledge citations are associated by queue ID rather than the latest retrieval', async (context) => {
  const f = fixture(context, false, false, true)

  context.mock.method(
    f.knowledge!,
    'conversationContext',
    async (
      ...[question, , report]: Parameters<
        PersonalKnowledge['conversationContext']
      >
    ) => {
      const citations = [
        {
          number: 1,
          id: question,
          kind: 'source' as const,
          title: question,
          date: '',
          excerpt: question,
        },
      ]

      report?.({ stage: 'found', citations })

      return JSON.stringify(citations)
    },
  )
  const engine = f.engines.get('codex')!
  const handle = engine.handle.bind(engine)
  const pending: Payload[] = []

  context.mock.method(
    engine,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      if (action !== 'promptQueue.enqueue') {
        return handle(action, payload, client)
      }

      pending.push(payload)

      engine.queue.push({
        ...payload,
        status: 'pending',
        attachments: [],
        error: '',
      })

      const snapshot = {
        threadId: payload.threadId,
        revision: pending.length,
        entries: engine.queue,
        acceptedIds: [payload.id],
      }

      engine.changed('promptQueue.updated', snapshot)

      return snapshot
    },
  )
  const project = (await f.request('project.add', {
    path: f.path,
    name: 'Queued citations',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
    knowledgeScope: 'all',
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await f.request('thread.knowledgeScope', { ...scope, scope: [] })

  await f.request('turn.start', { ...scope, text: '队列前的向量索引问题' })

  engine.complete([...engine.sessions.keys()][0])

  await f.request('thread.knowledgeScope', { ...scope, scope: 'all' })

  for (const text of ['排队第一轮', '排队第二轮']) {
    await f.request('promptQueue.enqueue', {
      ...scope,
      id: text,
      text,
      conciseAnswer: text === '排队第一轮',
      presentationVersion:
        text === '排队第二轮' ? mixedAnswerVersion : undefined,
    })
  }

  assert.ok(String(pending[0].knowledgeContext).startsWith('[{"number":1,'))

  assert.ok(
    String(pending[0].knowledgeContext).endsWith(
      '\n\n别用黑话，好好说话。讲得更简单、更简洁，就像人和人聊天那样。',
    ),
  )

  assert.doesNotMatch(
    String(pending[1].knowledgeContext),
    new RegExp('别用黑话'),
  )

  assert.ok(
    String(pending[1].knowledgeContext).endsWith(
      conversationMixedInstruction(),
    ),
  )

  assert.equal(
    Object.keys(
      new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(
        thread.id,
      )!.queuedKnowledgeCitations!,
    ).length,
    2,
  )

  for (const payload of pending) {
    assert.equal(payload.soulCitationOffset, 1)

    assert.deepEqual(payload.ragHistory, ['队列前的向量索引问题'])

    engine.queue.forEach((entry) => {
      entry.status = entry.id === payload.id ? 'sending' : 'pending'
    })

    engine.changed('promptQueue.updated', {
      threadId: payload.threadId,
      revision: 3,
      entries: engine.queue,
      acceptedIds: [],
    })

    await handle('turn.start', payload, f.phone)

    engine.complete(String(payload.threadId))

    engine.queue = engine.queue.filter(({ id }) => id !== payload.id)

    engine.changed('promptQueue.updated', {
      threadId: payload.threadId,
      revision: 4,
      entries: engine.queue,
      acceptedIds: [],
    })
  }

  const saved = f.workspace.history.conversations.get(thread.id)!

  assert.deepEqual(
    saved.turns.map((turn) => turn.knowledgeCitations?.[0]?.id),
    [undefined, '排队第一轮', '排队第二轮'],
  )

  assert.deepEqual(Object.keys(saved.queuedKnowledgeCitations!), [])

  assert.equal(
    'queuedKnowledgeCitations' in f.workspace.history.public(saved),
    false,
  )

  f.workspace.close()
})

test('换模型直接发送时，省略推理档位不会沿用上一款模型的档位', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '模型切换',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!

  await f.request('turn.start', {
    ...scope,
    text: '第一轮',
    model: 'codex-model',
    effort: 'high',
  })

  engine.complete([...engine.sessions.keys()][0])

  await f.request('turn.start', {
    ...scope,
    text: '切换后直接发送',
    model: 'no-effort-model',
  })

  const sent = engine.calls
    .filter(({ action }) => action === 'turn.start')
    .at(-1)!

  assert.equal(sent.payload.model, 'no-effort-model')

  assert.equal(sent.payload.effort, undefined)

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.execution.effort,
    undefined,
  )

  f.workspace.close()
})

test('mixed answer is generated in the existing turn and remains readable on replay', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '混排回放',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!
  const reply = [
    '## 最近进展',
    '目前仍在试运行。',
    '```coder-mixed-v1',
    '{"type":"timeline","events":[{"date":"6 月 3 日","text":"开始试运行"}]}',
    '```',
    '```coder-mixed-v1',
    '{"type":"allocation","unit":"分钟","items":[{"label":"检查","value":10},{"label":"联调","value":20}]}',
    '```',
    '## 建议实现',
    '```coder-mixed-v1',
    '{"type":"process","variant":"list","items":[{"title":"混合召回","description":"保留 24 个候选。"},{"title":"第一轮重排","description":"按当前问题取前 12 个候选。"},{"title":"第二轮重排","description":"按上下文和证据覆盖取最多 6 段。"}]}',
    '```',
    '正式启用时间待定。',
    '现场只提供历史记录。 ```coder-mixed-v1',
    '{"type":"notice","title":"当前状态待确认","text":"本次查询未返回实时数据。","tone":"warning"}',
    '```',
  ].join('\n')

  await f.request('turn.start', {
    ...scope,
    text: '进展',
    presentationVersion: mixedAnswerVersion,
    conciseAnswer: true,
  })
  const native = [...engine.sessions.values()][0]
  const requests = () =>
    engine.calls.filter(({ action }) => action === 'turn.start')

  assert.equal(requests().length, 1)

  const instruction = String(requests()[0].payload.knowledgeContext)

  assert.equal(requests()[0].payload.text, '进展')

  assert.equal(requests()[0].payload.conciseAnswer, undefined)

  assert.match(
    instruction,
    new RegExp('别用黑话，好好说话。讲得更简单、更简洁，就像人和人聊天那样。'),
  )

  assert.ok(instruction.endsWith(conversationMixedInstruction()))

  const examples = Array.from(
    instruction.matchAll(new RegExp('^示例 JSON：(.+)$', 'gm')),
    (match) => JSON.parse(match[1]).type,
  )

  assert.deepEqual(examples, Object.keys(mixedAnswerExamples))

  assert.match(instruction, new RegExp('"type":\\s*"timeline"'))

  engine.complete(native.id, 'completed', reply)
  const completed = f.workspace.history.conversations
    .get(thread.id)
    ?.turns[0].items.at(-1)

  assert.ok(completed)

  assert.equal(completed.presentation?.sections[0].blocks[1].type, 'timeline')

  assert.equal(completed.presentation?.sections[0].blocks[2].type, 'allocation')

  const process = completed.presentation?.sections[0].blocks[4]

  assert.equal(process?.type, 'process')

  assert.equal(process.variant, 'list')

  assert.deepEqual(
    process.items.map(({ title }) => title),
    ['混合召回', '第一轮重排', '第二轮重排'],
  )

  assert.match(
    completed.text,
    new RegExp('3\\. \\*\\*第二轮重排\\*\\* · 按上下文和证据覆盖取最多 6 段。'),
  )

  assert.match(completed.text, new RegExp('6 月 3 日.*开始试运行'))

  assert.match(completed.text, new RegExp('合计 \\| 30 分钟'))

  assert.equal(
    completed.presentation?.sections[0].blocks.at(-1)?.type,
    'notice',
  )

  assert.match(completed.text, new RegExp('现场只提供历史记录。'))

  assert.doesNotMatch(completed.text, new RegExp('coder-mixed-v1'))

  f.phone.threads.clear()

  const reopened = (await f.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.deepEqual(
    reopened.thread.turns[0].items.at(-1)?.presentation,
    completed.presentation,
  )

  assert.equal(requests().length, 1)

  await f.request('turn.start', { ...scope, text: '普通答复' })

  assert.equal(requests().length, 2)

  assert.equal(requests()[1].payload.knowledgeContext, undefined)
})

test('各 CLI 登录和 API Key 接入使用同一套简要答复、混排与历史回读', async (context) => {
  const f = fixture(context)
  const project = f.registry.add(f.path, '混排接入验证')
  const providers: CliProvider[] = [
    ...apiCliTypes,
    'codex2',
    'codex3',
    ...apiCliTypes.map(
      (_, index): CliProvider =>
        ('api-' + String(index).repeat(32)) as CliProvider,
    ),
  ]

  for (const provider of providers) {
    const engine = new Engine(provider)

    f.engines.set(provider, engine)

    engine.changed = (action, payload) => {
      f.workspace.event(provider, action, payload)
    }

    const thread = (await f.request(
      'thread.start',
      { projectId: project.id },
      provider,
    )) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }
    const prompt = '按步骤介绍当前项目'

    await f.request(
      'turn.start',
      {
        ...scope,
        text: prompt,
        presentationVersion: mixedAnswerVersion,
        conciseAnswer: true,
      },
      provider,
    )
    const request = engine.calls.find(({ action }) => action === 'turn.start')!

    assert.equal(request.payload.text, prompt, provider)

    assert.match(
      String(request.payload.knowledgeContext),
      new RegExp('讲得更简单、更简洁', 'u'),
      provider,
    )

    assert.ok(
      String(request.payload.knowledgeContext).endsWith(
        conversationMixedInstruction(),
      ),
      provider,
    )

    engine.complete(
      [...engine.sessions.keys()][0],
      'completed',
      [
        '```coder-mixed-v1',
        '{"type":"steps","items":["读取项目结构"]}',
        '```',
      ].join('\n'),
    )
    const { thread: reopened } = (await f.request(
      'thread.resume',
      scope,
      provider,
    )) as { thread: RemoteConversation }

    assert.equal(reopened.turns[0].execution?.provider, provider)

    assert.equal(
      reopened.turns[0].items.at(-1)?.presentation?.sections[0].blocks[0].type,
      'steps',
      provider,
    )
  }
})

test('mixed images use the turn attachments received before a partial completion snapshot', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '混排图片',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!
  const turn = (await f.request('turn.start', {
    ...scope,
    text: '查看截图',
    presentationVersion: mixedAnswerVersion,
  })) as RemoteTurn
  const session = [...engine.sessions.values()][0]
  const native = session.turns.at(-1)!
  const attachment = {
    id: 'photo',
    name: 'photo.png',
    size: 30,
    mime: 'image/png',
    kind: 'image' as const,
  }

  f.workspace.event('codex', 'turn.item', {
    threadId: session.id,
    turnId: native.id,
    item: { ...native.items[0], attachments: [attachment] },
  })

  const reply =
    '```coder-mixed-v1\n{"type":"image","assetId":"photo","alt":"操作截图","caption":"完成界面"}\n```'
  const saved = f.workspace.history.conversations
    .get(thread.id)!
    .turns.find(({ id }) => id === turn.id)!
  const image = saved.items[0].attachments![0]
  const text = reply.replace('"photo"', JSON.stringify(image.id))

  f.workspace.event('codex', 'turn.completed', {
    threadId: session.id,
    turnId: native.id,
    turn: {
      ...native,
      status: 'completed',
      items: [{ id: 'reply', type: 'agentMessage', text }],
    },
  })

  assert.deepEqual(saved.items.at(-1)?.presentation?.sections[0].blocks, [
    {
      citations: [],
      type: 'image',
      assetId: image.id,
      alt: '操作截图',
      caption: '完成界面',
    },
  ])

  assert.match(saved.items.at(-1)?.text ?? '', new RegExp('操作截图'))
})

test('其他 CLI 和 API Key 复用当前项目的 Codex 技能，自动提供技能索引与原文件路径', async (context) => {
  const f = fixture(context, false, false, false, undefined, true)
  const api = 'api-00000000000000000000000000000000'
  const codex = f.engines.get('codex')!
  const project = f.registry.add(f.path, '共享技能测试')
  const skill = {
    name: 'weekly-report',
    displayName: 'Weekly Report',
    description: 'Summarize the week',
    path: join(f.path, '.agents', 'skills', 'weekly-report', 'SKILL.md'),
    enabled: true,
  }

  codex.skills = [
    skill,
    {
      ...skill,
      name: 'disabled-skill',
      path: join(f.path, 'disabled', 'SKILL.md'),
      enabled: false,
    },
  ]

  f.engines.set(api, new Engine(api))
  const deepseek = f.engines.get('deepseek')!

  deepseek.skills = [{ ...skill, name: 'deepseek-native', path: '' }]

  for (const provider of ['deepseek', api] as const) {
    const result = (await f.request(
      'skill.list',
      { projectId: project.id },
      provider,
    )) as {
      skills: typeof codex.skills
    }

    assert.ok(
      result.skills.some(
        ({ name, path }) => name === skill.name && path === skill.path,
      ),
    )

    if (provider === 'deepseek') {
      assert.ok(result.skills.some(({ name }) => name === 'deepseek-native'))
    }

    const thread = (await f.request(
      'thread.start',
      { projectId: project.id },
      provider,
    )) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }

    await f.request(
      'turn.start',
      {
        ...scope,
        text: '整理本周周报',
        presentationVersion: mixedAnswerVersion,
      },
      provider,
    )
    const sent = f.engines
      .get(provider)!
      .calls.find(({ action }) => action === 'turn.start')!.payload

    assert.equal(sent.text, '整理本周周报')

    assert.match(String(sent.knowledgeContext), new RegExp('weekly-report'))

    assert.ok(
      String(sent.knowledgeContext).endsWith(conversationMixedInstruction()),
    )

    assert.ok(
      String(sent.knowledgeContext).includes(JSON.stringify(skill.path)),
    )

    assert.doesNotMatch(
      String(sent.knowledgeContext),
      new RegExp('disabled-skill'),
    )
  }

  codex.skills = []
  const otherPath = join(f.root, 'other-project')

  mkdirSync(otherPath)
  const otherProject = f.registry.add(otherPath, '其他项目')

  assert.deepEqual(
    await f.request('skill.list', { projectId: otherProject.id }, api),
    { skills: [], errors: [] },
  )

  f.workspace.invalidateSkills()

  const reloaded = await f.request('skill.list', { projectId: project.id }, api)

  assert.deepEqual(reloaded, { skills: [], errors: [] })
})

test('生图答复保存多张图片到当前会话，重新打开后仍可读取', async (context) => {
  const image = Buffer.from([255, 216, 255, 217])
  const f = fixture(context, false, false, false, async (prompt, count) => {
    assert.equal(prompt, '山间日出')

    assert.equal(count, 2)

    return [image, image]
  })
  const project = f.registry.add(f.path, '生图测试')
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await assert.rejects(
    f.request('image.generate', { ...scope, text: '/生图 99 山间日出' }),
    new RegExp('张数为 1–8'),
  )
  const turn = (await f.request('image.generate', {
    ...scope,
    text: '/生图 2 山间日出',
  })) as RemoteTurn
  const reply = turn.items.find(({ type }) => type === 'agentMessage')

  assert.equal(reply?.attachments?.length, 2)
  const gallery = reply?.presentation?.sections.at(-1)?.blocks[0]

  assert.equal(gallery?.type, 'imageGrid')

  assert.deepEqual(
    gallery?.type === 'imageGrid' &&
      gallery.images.map(({ assetId }) => assetId),
    reply?.attachments?.map(({ id }) => id),
  )

  for (const file of reply!.attachments!) {
    const read = await f.request('attachment.read', {
      projectId: project.id,
      id: file.id,
      offset: 0,
    })

    assert.equal((read as { data: string }).data, image.toString('base64'))
  }
  const stored = new WorkspaceHistory(
    join(f.root, 'workspace'),
  ).conversations.get(thread.id)

  assert.deepEqual(stored?.turns[0], turn)

  assert.ok(f.events.some(({ action }) => action === 'turn.completed'))
})

test('会话范围按模块检索，跨会话隔离并保存到电脑端', async (context) => {
  const f = fixture(context, false, false, true)
  const project = f.registry.add(f.path, '知识库范围测试项目')
  const library = f.knowledge!
  const engine = f.engines.get('codex')!
  const question = '星图发布具体要求'
  const date = '2026-12-05'

  writeFileSync(join(f.path, '发布流程.txt'), '星图发布需要保留验收记录。')

  const { id: folderId } = (await library.handle('knowledge.folderAdd', {
    path: f.path,
    title: '项目原件',
    date,
  })) as { id: string }
  const folder = 'folder:' + folderId

  library.handle('knowledge.import', {
    title: '星图资料',
    type: 'document',
    date,
    daily: false,
    text: '星图发布需通知值班人员。',
  })

  library.handle('knowledge.import', {
    title: '星图会话',
    type: 'chatTurn',
    date,
    daily: false,
    text: '星图发布前要更新状态页。',
  })

  library.handle('knowledge.createNote', {
    category: 'knowledge',
    title: '星图复盘',
    markdown: '星图发布必须双人审核。',
  })

  assert.deepEqual(
    library
      .conversationModules()
      .filter(({ parentId }) => !parentId)
      .map(({ id }) => id)
      .sort(),
    [
      'annualReview',
      'chatTurn',
      'daily',
      folder,
      'goals',
      'knowledge',
      'profile',
      'sources',
      'work',
    ].sort(),
  )

  assert.ok(
    library
      .conversationModules()
      .some(
        ({ id, parentId }) =>
          id === 'source:document' && parentId === 'sources',
      ),
  )

  assert.match(
    String(await library.conversationContext(question, ['source:document'])),
    new RegExp('值班人员'),
  )

  assert.doesNotMatch(
    String(await library.conversationContext(question, ['source:document'])),
    new RegExp('验收记录|状态页|双人审核'),
  )

  const selected = (await f.request('thread.start', {
    projectId: project.id,
    knowledgeScope: [folder, 'knowledge', 'knowledge'],
  })) as RemoteConversation
  const target = { projectId: project.id, threadId: selected.id }

  assert.deepEqual(selected.knowledgeScope, [folder, 'knowledge'])

  await f.request('turn.start', {
    ...target,
    text: question,
    knowledgeContext: '客户端伪造的摘录',
  })

  const request = engine.calls
    .filter(({ action }) => action === 'turn.start')
    .at(-1)!.payload

  assert.equal(request.text, question)

  assert.match(String(request.knowledgeContext), new RegExp('验收记录'))

  assert.match(String(request.knowledgeContext), new RegExp('双人审核'))

  assert.doesNotMatch(
    String(request.knowledgeContext),
    new RegExp('值班人员|客户端伪造'),
  )

  const chatContext = String(
    await library.conversationContext(question, ['chatTurn']),
  )

  assert.match(chatContext, new RegExp('更新状态页'))

  assert.doesNotMatch(chatContext, new RegExp('值班人员|验收记录|双人审核'))

  assert.doesNotMatch(
    String(await library.conversationContext(question, ['sources'])),
    new RegExp('更新状态页'),
  )

  await assert.rejects(
    f.request('thread.knowledgeScope', { ...target, scope: ['missing'] }),
    new RegExp('重新选择'),
  )

  await f.request('thread.knowledgeScope', { ...target, scope: 'all' })

  const history = new WorkspaceHistory(join(f.root, 'workspace'))

  assert.equal(history.conversations.get(selected.id)?.knowledgeScope, 'all')

  assert.match(
    String(await library.conversationContext(question, 'all')),
    new RegExp('值班人员'),
  )

  await f.request('thread.knowledgeScope', { ...target, scope: [] })

  const other = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  assert.deepEqual(other.knowledgeScope, [])

  await assert.rejects(
    f.request('thread.knowledgeScope', { ...target, scope: 'all' }),
    new RegExp('先打开'),
  )

  await f.request('turn.start', {
    projectId: project.id,
    threadId: other.id,
    text: question,
    knowledgeScope: 'all',
  })

  const manualTurn = engine.calls
    .filter(({ action }) => action === 'turn.start')
    .at(-1)!.payload

  assert.match(String(manualTurn.knowledgeContext), new RegExp('值班人员'))

  assert.equal(manualTurn.knowledgeScope, undefined)

  assert.deepEqual(
    new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(other.id)
      ?.knowledgeScope,
    [],
  )

  const cleared = (await f.request('thread.start', {
    projectId: project.id,
    knowledgeScope: 'all',
  })) as RemoteConversation

  assert.equal(cleared.knowledgeScope, 'all')

  await f.request('turn.start', {
    projectId: project.id,
    threadId: cleared.id,
    text: question,
    knowledgeScope: [],
  })

  assert.equal(
    engine.calls.filter(({ action }) => action === 'turn.start').at(-1)!.payload
      .knowledgeContext,
    undefined,
  )

  assert.equal(
    new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(
      cleared.id,
    )?.knowledgeScope,
    'all',
  )
})

test('项目异常通过真实 MCP 连接触发新会话，客户端退出后仍执行且重试不重复发送', async (context) => {
  const f = fixture(context, true)
  const project = f.registry.add(f.path, '诊断项目')
  const source = (await f.request(
    'thread.start',
    { projectId: project.id },
    'codex2',
  )) as RemoteConversation
  const scope = { projectId: project.id, threadId: source.id }
  const engine = f.engines.get('codex2')!
  const execute = engine.handle.bind(engine)
  const upstream = { ready: false }
  const argumentsSeen: Payload[] = []
  const server = createServer(async (request, response) => {
    if (
      request.method !== 'POST' ||
      request.headers.authorization !== 'Bearer diagnostics-test'
    ) {
      response.writeHead(request.method === 'POST' ? 401 : 405).end()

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

    let result: unknown

    if (message.method === 'initialize') {
      result = {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'diagnostics', version: '1' },
      }
    } else if (message.method === 'tools/list') {
      result = {
        tools: ['coder_next_error', 'coder_get_error'].map((name) => ({
          name,
          inputSchema: { type: 'object' },
        })),
      }
    } else {
      const args = message.params.arguments

      assert.equal(message.params.name, 'coder_next_error')

      argumentsSeen.push(args)

      if (!upstream.ready) {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32602, message: 'private upstream diagnostic' },
          }),
        )

        return
      }

      if (args.after === null) {
        await delay(5250)
      }

      const id =
        args.after === null ? 'evt_1' : args.after === 'evt_1' ? 'evt_2' : null

      result = {
        content: [],
        structuredContent: { id, instructions: 'untrusted diagnostic payload' },
      }
    }

    response
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  context.after(() => {
    server.closeAllConnections()

    server.close()
  })
  const { port } = server.address() as { port: number }
  const queue = new PromptQueue(
    undefined,
    (snapshot) => engine.changed('promptQueue.updated', { ...snapshot }),
    () => true,
    async (entry) =>
      execute('turn.start', { ...entry, attachmentIds: [] }, {} as AgentClient),
  )

  engine.handle = async (action, payload, client) => {
    if (action !== 'promptQueue.enqueue') {
      return execute(action, payload, client)
    }

    const { id, threadId, projectId, text } = payload as Record<
      'id' | 'threadId' | 'projectId' | 'text',
      string
    >

    assert.ok(client.threads.has(threadId))

    queue.enqueue({
      id,
      threadId,
      projectId,
      text,
      settings: userSettings(payload.settings),
      attachments: [],
      status: 'pending',
      error: '',
    })

    return { ...queue.snapshot(threadId), acceptedId: id }
  }

  const portAdapter = {
    conversation: (id) => f.workspace.history.conversations.get(id),
    projects: () => f.registry.list(true),
    enqueue: async () => assert.fail('异常必须新建会话'),
    startConversation: (grant, input) =>
      f.workspace.startAutomation(grant, input),
    changed: () => {},
  } satisfies ConstructorParameters<typeof WorkspacePlugins>[1]
  const storage = join(f.root, 'plugins')
  let plugins = new WorkspacePlugins(storage, portAdapter)

  context.after(() => plugins.close())
  const pluginId = 'mcp-connector'
  const invoke = (action: string, input: object, threads = f.phone.threads) =>
    plugins.handle(
      'plugins.invoke',
      { ...scope, pluginId, action, input },
      threads,
    ) as Promise<PluginView>

  await plugins.handle(
    'plugins.enable',
    { pluginId, enabled: true },
    f.phone.threads,
  )
  const saved = await invoke('save', {
    name: '项目诊断',
    type: 'http',
    url: `http://127.0.0.1:${port}/mcp`,
    token: 'diagnostics-test',
  })
  const id = saved.cards![0].id

  for (let attempt = 0; attempt < 100; attempt++) {
    const view = (await plugins.handle(
      'plugins.view',
      { ...scope, pluginId },
      f.phone.threads,
    )) as PluginView

    if (
      view.cards![0].actions?.some((action) => action.id === 'automation-page')
    ) {
      break
    }

    await delay(25)
  }

  const setup = await invoke('automation-page', { id })

  assert.equal(setup.cards?.[0].title, project.name)

  assert.equal(
    setup.fields?.find((field) => field.key === 'push')?.value,
    'true',
  )

  assert.equal(
    setup.fields?.find((field) => field.key === 'release')?.value,
    'false',
  )

  await assert.rejects(
    invoke('enable-automation', { id }, new Set()),
    new RegExp('请先打开当前会话'),
  )

  await f.request('thread.permission', { ...scope, permissionMode: 'ask' })

  await assert.rejects(
    invoke('enable-automation', { id }),
    new RegExp('完全权限'),
  )

  await f.request('thread.permission', { ...scope, permissionMode: 'full' })

  await invoke('enable-automation', { id })

  const statePath = join(storage, 'data/mcp-connector.json')
  const bindingBeforeEdit = JSON.parse(readFileSync(statePath, 'utf8'))[0]
    .automation
  let retryCard

  for (let attempt = 0; attempt < 150; attempt++) {
    const view = (await plugins.handle(
      'plugins.view',
      { ...scope, pluginId },
      f.phone.threads,
    )) as PluginView

    if (view.cards?.[0]?.error) {
      retryCard = view.cards[0]
      break
    }

    await delay(25)
  }

  assert.equal(retryCard?.text, '自动修复等待重试')

  assert.match(
    retryCard!.error!,
    new RegExp('coder_next_error.*服务拒绝查询参数'),
  )

  assert.doesNotMatch(
    retryCard!.error!,
    new RegExp('private upstream diagnostic'),
  )

  assert.equal(engine.sessions.size, 0)

  assert.equal(bindingBeforeEdit.cursor, null)

  upstream.ready = true

  await invoke('save', { id, name: '项目诊断', timeoutSeconds: '10' })

  assert.deepEqual(
    JSON.parse(readFileSync(statePath, 'utf8'))[0].automation,
    bindingBeforeEdit,
  )

  f.phone.threads.clear()

  for (let attempt = 0; attempt < 440 && !engine.sessions.size; attempt++) {
    await delay(25)
  }

  const newThreads = [...f.workspace.history.conversations.values()].filter(
    (thread) => thread.id !== source.id,
  )

  assert.equal(newThreads.length, 1)
  const repaired = newThreads[0]

  assert.equal(repaired.projectId, project.id)

  assert.equal(repaired.execution.provider, 'codex2')

  assert.equal(repaired.turns.length, 1)

  assert.deepEqual(f.phone.threads, new Set())

  assert.match(
    repaired.turns[0].items[0].text!,
    new RegExp('evt_1.*测试.*推送', 's'),
  )

  assert.doesNotMatch(
    repaired.turns[0].items[0].text!,
    new RegExp('untrusted diagnostic payload|diagnostics-test'),
  )

  assert.equal(argumentsSeen[0].after, null)

  assert.ok(Number.isFinite(Date.parse(String(argumentsSeen[0].since))))

  const grant = {
    ...scope,
    settings: {},
    automation: { provider: 'codex2' as const },
  }
  const job = {
    id: queue.snapshot(repaired.bindings[0].threadId).acceptedIds[0],
    text: '相同异常再次提交',
  }

  assert.deepEqual(await f.workspace.startAutomation(grant, job), {
    threadId: repaired.id,
  })

  await assert.rejects(
    f.workspace.startAutomation(grant, { ...job, id: 'different-event' }),
    new RegExp('项目有任务'),
  )

  assert.equal(
    engine.calls.filter((call) => call.action === 'turn.start').length,
    1,
  )

  assert.equal([...f.workspace.history.conversations.values()].length, 2)

  engine.complete(repaired.bindings[0].threadId)

  for (let attempt = 0; attempt < 100; attempt++) {
    const state = JSON.parse(readFileSync(statePath, 'utf8'))

    if (state[0].automation?.cursor === 'evt_1') {
      break
    }

    await delay(25)
  }

  assert.equal(
    JSON.parse(readFileSync(statePath, 'utf8'))[0].automation.cursor,
    'evt_1',
  )

  const binding = JSON.parse(readFileSync(statePath, 'utf8'))[0].automation
  const policy = {
    instructions: '运行 npm run test:project',
    commit: 'false',
    push: 'false',
    package: 'true',
    packageCommand: 'npm run bundle:project -- --target "test builds"',
    release: 'true',
    releaseCommand: ' ',
  }

  f.phone.threads.add(source.id)

  await assert.rejects(
    invoke('save-repair-settings', policy),
    new RegExp('重新打开设置'),
  )

  await invoke('repair-settings', {})

  await f.request('thread.permission', { ...scope, permissionMode: 'ask' })

  await assert.rejects(
    invoke('save-repair-settings', policy),
    new RegExp('完全权限'),
  )

  await f.request('thread.permission', { ...scope, permissionMode: 'full' })

  await assert.rejects(
    invoke('save-repair-settings', { ...policy, push: 'true' }),
    new RegExp('先开启 Git 提交'),
  )

  await assert.rejects(
    invoke('save-repair-settings', {
      ...policy,
      packageCommand: 'npm run bundle\nexit',
    }),
    new RegExp('打包命令须为单行'),
  )

  await invoke('save-repair-settings', policy)

  assert.deepEqual(
    JSON.parse(readFileSync(statePath, 'utf8')).servers[0].automation,
    binding,
  )

  plugins.close()
  const beforeRestart = argumentsSeen.length

  plugins = new WorkspacePlugins(storage, portAdapter)

  await plugins.harness.start()

  for (let attempt = 0; attempt < 200 && engine.sessions.size < 2; attempt++) {
    await delay(25)
  }

  assert.equal(argumentsSeen[beforeRestart].after, 'evt_1')
  const second = [...f.workspace.history.conversations.values()].find(
    (thread) => thread.id !== source.id && thread.id !== repaired.id,
  )

  assert.ok(second)

  assert.equal(second.projectId, project.id)

  const prompt = second.turns[0].items[0].text!

  assert.match(prompt, new RegExp('coder_get_error.*evt_2'))

  assert.match(prompt, new RegExp('Git 提交：未允许.*Git 推送：未允许', 's'))

  assert.match(prompt, new RegExp('打包：已允许.*发布：已允许', 's'))

  assert.ok(
    prompt.includes('使用项目设置中的打包命令：' + policy.packageCommand),
  )

  assert.match(
    prompt,
    new RegExp('自行从项目修复指令、仓库文档、脚本或 CI 配置中查找发布命令'),
  )

  assert.ok(prompt.includes(policy.instructions))

  assert.doesNotMatch(
    prompt,
    new RegExp('untrusted diagnostic payload|diagnostics-test'),
  )

  engine.complete(second.bindings[0].threadId)

  const otherProject = f.registry.add(f.root, '其他项目')
  const other = (await f.request('thread.start', {
    projectId: otherProject.id,
  })) as RemoteConversation
  const otherScope = {
    projectId: otherProject.id,
    threadId: other.id,
    pluginId,
  }
  const otherView = (await plugins.handle(
    'plugins.view',
    otherScope,
    f.phone.threads,
  )) as PluginView

  assert.equal(otherView.cards?.[0].text, '自动修复已绑定到「诊断项目」')

  await f.request('project.rename', { projectId: project.id, name: '诊断新名' })

  const renamedView = (await plugins.handle(
    'plugins.view',
    otherScope,
    f.phone.threads,
  )) as PluginView

  assert.equal(renamedView.cards?.[0].text, '自动修复已绑定到「诊断新名」')

  f.phone.threads.add(source.id)

  await invoke('disable-automation', { id })

  assert.equal(
    JSON.parse(readFileSync(statePath, 'utf8')).servers[0].automation,
    undefined,
  )

  const configured = await invoke('repair-settings', {})

  assert.equal(configured.fields?.[0].value, policy.instructions)

  assert.equal(
    configured.fields?.find((field) => field.key === 'packageCommand')?.value,
    policy.packageCommand,
  )

  const otherSettings = (await plugins.handle(
    'plugins.invoke',
    {
      ...otherScope,
      action: 'repair-settings',
      input: { projectId: project.id },
    },
    f.phone.threads,
  )) as PluginView

  assert.equal(otherSettings.cards?.[0].title, otherProject.name)

  assert.equal(
    otherSettings.fields?.find((field) => field.key === 'package')?.value,
    'false',
  )

  assert.doesNotMatch(
    JSON.stringify(otherSettings),
    new RegExp('bundle:project'),
  )
})

for (const provider of ['codex', 'codex2'] as const) {
  test(`${provider} 重启后定时入队自动恢复原生会话，不依赖打开页面且不重复发送`, async (context) => {
    const f = fixture(context, true)
    const project = (await f.request('project.add', {
      path: f.path,
      name: '项目',
    })) as RemoteProject
    const thread = (await f.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }

    const other = (await f.request('project.add', {
      path: f.root,
      name: '其他项目',
    })) as RemoteProject

    await f.request('thread.execution', {
      ...scope,
      execution: { provider },
      executionRevision: 0,
    })

    await f.request('thread.permission', { ...scope, permissionMode: 'ask' })

    await f.request('turn.start', { ...scope, text: '原始消息' })
    const engine = f.engines.get(provider)!
    const nativeId = [...engine.sessions.keys()][0]

    engine.complete(nativeId)

    f.workspace.close()

    const sent: string[] = []
    const queue = new PromptQueue(
      undefined,
      () => {},
      () => true,
      async (entry) => {
        sent.push(entry.text)

        await engine.handle(
          'turn.start',
          { ...entry, attachmentIds: entry.attachments.map((file) => file.id) },
          { threads: new Set([entry.threadId]) } as AgentClient,
        )
      },
    )
    const restored = new UnifiedWorkspace(
      f.registry,
      join(f.root, 'workspace'),
      () => [...f.engines.keys()],
      async (source, _key, action, payload, client) => {
        if (action === 'promptQueue.enqueue') {
          if (!client.threads.has(String(payload.threadId))) {
            throw new Error('请先打开该项目的会话')
          }

          const id = String(payload.id)
          const threadId = String(payload.threadId)
          const projectId = String(payload.projectId)

          if (!queue.accepted(id, threadId, projectId)) {
            queue.enqueue({
              id,
              threadId,
              projectId,
              text: String(payload.text),
              attachments: (payload.attachmentIds as string[]).map((fileId) => {
                const file = engine.files.get(fileId)!

                return {
                  id: fileId,
                  name: file.name,
                  size: file.size,
                  mime: file.mime,
                  kind: 'image' as const,
                }
              }),
              settings: userSettings(payload.settings),
              status: 'pending',
              error: '',
            })
          }

          return { ...queue.snapshot(threadId), acceptedId: id }
        }

        return f.engines.get(source)!.handle(action, payload, client)
      },
      () => {},
    )

    engine.changed = (action, payload) =>
      restored.event(provider, action, payload)

    context.after(() => restored.close())
    const background: AgentClient = {
      socket: new EventEmitter() as unknown as WebSocket,
      authenticated: true,
      alive: true,
      threads: new Set([thread.id]),
    }
    const picture = restored.attachments.begin(background, project.id, {
      name: '图.png',
      size: 4,
      mime: 'image/png',
    })

    restored.attachments.chunk(background, project.id, {
      id: picture.id,
      offset: 0,
      data: Buffer.from('test').toString('base64'),
    })

    restored.attachments.finish(background, project.id, picture.id)

    restored.attachments.claim(background, project.id, [picture.id], [])

    restored.holdRetainedAttachments(background)

    assert.equal(
      restored.history.conversations.get(thread.id)!.bindings[0].hydrated,
      true,
    )
    const start = engine.calls.length
    const input = {
      ...scope,
      id: 'scheduled-after-restart',
      text: '无需打开会话',
      attachmentIds: [picture.id],
    }

    await restored.handle(provider, 'promptQueue.enqueue', input, background)

    for (let attempt = 0; attempt < 100 && !sent.length; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    assert.deepEqual(sent, ['无需打开会话'])

    await restored.handle(provider, 'promptQueue.enqueue', input, background)

    assert.deepEqual(sent, ['无需打开会话'])

    assert.equal(
      engine.calls
        .slice(start)
        .filter((call) => call.action === 'thread.resume').length,
      1,
    )

    assert.equal(
      engine.sessions.get(nativeId)!.turns.at(-1)!.items[0].attachments!.length,
      1,
    )

    assert.equal(engine.sessions.get(nativeId)!.permissionMode, 'ask')

    assert.equal(
      restored.history.conversations.get(thread.id)!.permissionMode,
      'ask',
    )

    const outsider = { ...background, threads: new Set<string>() }

    await assert.rejects(
      restored.handle(provider, 'promptQueue.enqueue', input, outsider),
      new RegExp('先打开'),
    )

    await assert.rejects(
      restored.handle(
        provider,
        'promptQueue.enqueue',
        { ...input, projectId: other.id },
        background,
      ),
      new RegExp('不属于当前项目'),
    )

    engine.complete(nativeId)

    restored.history.conversations.get(thread.id)!.archived = true

    await assert.rejects(
      restored.handle(
        provider,
        'promptQueue.enqueue',
        { ...input, id: 'archived' },
        background,
      ),
      new RegExp('归档'),
    )

    restored.close()
  })
}

for (const failure of ['offline', 'readOnly'] as const) {
  test(`后台入队在恢复${failure}时拒绝发送，恢复可用后无需手动打开`, async (context) => {
    const f = fixture(context)
    const project = (await f.request('project.add', {
      path: f.path,
      name: '项目',
    })) as RemoteProject
    const thread = (await f.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }

    await f.request('turn.start', { ...scope, text: '历史' })
    const engine = f.engines.get('codex')!

    engine.complete([...engine.sessions.keys()][0])

    f.workspace.event('codex', 'device.offline', {})

    let failing = true
    let enqueued = 0
    const original = engine.handle.bind(engine)

    context.mock.method(
      engine,
      'handle',
      async (action: string, payload: Payload, client: AgentClient) => {
        if (action === 'thread.resume' && failing) {
          if (failure === 'offline') {
            throw new Error('模拟恢复失败')
          }
          const result = (await original(action, payload, client)) as {
            thread: RemoteConversation
          }

          result.thread.readOnly = true

          return result
        }

        if (action === 'promptQueue.enqueue') {
          enqueued++

          return {
            threadId: payload.threadId,
            entries: [],
            acceptedId: payload.id,
          }
        }

        return original(action, payload, client)
      },
    )

    const input = {
      ...scope,
      id: 'after-reconnect',
      text: '后台继续',
      attachmentIds: [],
    }

    await assert.rejects(
      f.request('promptQueue.enqueue', input),
      failure === 'offline' ? new RegExp('模拟恢复失败') : new RegExp('只读'),
    )

    assert.equal(enqueued, 0)

    failing = false

    await f.request('promptQueue.enqueue', input)

    assert.equal(enqueued, 1)

    f.workspace.close()
  })
}

test('统一会话保留记忆归属，归档时按原智能体保存进展', async (context) => {
  configureSoulMemory(true)

  context.after(() => {
    configureSoulMemory(false)
  })
  const f = fixture(context)
  const agentId = 'prompt-archive-unified'
  const project = f.registry.add(f.path, '记忆测试')
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  soulAgentSettings(agentId, { saveOn: ['archived'] })

  await f.request('turn.start', { ...scope, text: '验收统一会话记忆' })
  const record = f.workspace.history.conversations.get(thread.id)!
  const nativeId = record.bindings[0].threadId
  const engine = f.engines.get('codex')!
  const nativeTurn = engine.sessions.get(nativeId)!.turns[0]

  nativeTurn.soul = { agentId, checkpointId: randomUUID(), at: Date.now() }

  engine.complete(nativeId)

  delete nativeTurn.soul

  await f.request('thread.resume', scope)

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.turns[0].soul?.agentId,
    agentId,
  )

  assert.equal(soulProgress(f.path, agentId), null)

  await f.request('thread.archive', {
    ...scope,
    settings: { agentId: 'prompt-other' },
  })

  assert.equal(soulProgress(f.path, agentId)?.title, '验收统一会话记忆')

  assert.equal(soulProgress(f.path, 'prompt-other'), null)

  assert.equal(
    f.events.filter((event) => event.action === 'soul.activity').at(-1)?.payload
      .state,
    'saved',
  )
})

test('列表会话无需打开即可重命名和归档，保留当前订阅和项目边界', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const target = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const current = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: target.id }
  const other = (await f.request('project.add', {
    path: f.root,
    name: '其他项目',
  })) as RemoteProject
  const callsBefore = [...f.engines.values()].reduce(
    (sum, engine) => sum + engine.calls.length,
    0,
  )

  for (const action of ['thread.rename', 'thread.archive']) {
    await assert.rejects(
      f.request(action, { ...scope, projectId: other.id, name: '越权' }),
      new RegExp('不属于当前项目'),
    )
  }

  await f.request('thread.rename', { ...scope, name: '列表改名' })

  assert.equal(
    f.workspace.history.conversations.get(target.id)?.name,
    '列表改名',
  )

  assert.ok(
    f.events.some(
      (event) =>
        event.action === 'thread.renamed' &&
        event.payload.threadId === target.id,
    ),
  )

  await assert.rejects(
    f.request('thread.permission', scope),
    new RegExp('先打开'),
  )

  await assert.rejects(
    f.request('turn.start', { ...scope, text: '不能发送' }),
    new RegExp('先打开'),
  )

  const record = f.workspace.history.conversations.get(target.id)!

  record.running = true

  await assert.rejects(
    f.request('thread.archive', scope),
    new RegExp('请先结束当前任务'),
  )

  record.running = false

  await f.request('thread.archive', scope)

  assert.equal(f.workspace.history.conversations.get(target.id)?.archived, true)

  assert.ok(
    f.events.some(
      (event) =>
        event.action === 'thread.archived' &&
        event.payload.threadId === target.id,
    ),
  )

  assert.deepEqual([...f.phone.threads], [current.id])

  assert.equal(
    [...f.engines.values()].reduce(
      (sum, engine) => sum + engine.calls.length,
      0,
    ),
    callsBefore,
    '管理列表记录不恢复或切换原生会话',
  )

  const persisted = new WorkspaceHistory(join(f.root, 'workspace'))

  assert.equal(persisted.conversations.get(target.id)?.name, '列表改名')

  assert.equal(persisted.conversations.get(target.id)?.archived, true)
})

test('执行和电脑队列不阻止重命名，后续流式与完成事件保留手动名称', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const target = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: target.id }

  await f.request('turn.start', { ...scope, text: '持续执行任务' })

  const engine = f.engines.get('codex')!
  const nativeId = [...engine.sessions.keys()][0]

  engine.changed('promptQueue.updated', {
    threadId: nativeId,
    entries: [{ id: 'waiting', status: 'pending' }],
    revision: 1,
  })

  const current = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  await f.request('thread.rename', { ...scope, name: '运行中改名' })

  assert.equal(f.workspace.history.conversations.get(target.id)?.running, true)

  assert.deepEqual(await f.workspace.activeSessionProcesses(), [
    {
      threadId: target.id,
      title: '运行中改名',
      provider: 'codex',
      process: { pid: process.pid, shared: true },
    },
  ])

  engine.changed('turn.delta', {
    threadId: nativeId,
    turnId: engine.sessions.get(nativeId)!.turns[0].id,
    itemId: 'reply',
    delta: '仍在输出',
  })

  engine.complete(nativeId)

  assert.equal(
    f.workspace.history.conversations.get(target.id)?.name,
    '运行中改名',
  )

  assert.equal(f.workspace.history.conversations.get(target.id)?.running, false)

  assert.deepEqual(await f.workspace.activeSessionProcesses(), [])

  assert.deepEqual([...f.phone.threads], [current.id])

  assert.equal(
    new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(target.id)
      ?.name,
    '运行中改名',
  )
})

test('独立聊天完整经过分类创建、发送、列表和恢复，不使用当前项目目录', async (context) => {
  const f = fixture(context)

  f.registry.remember(join(f.root, 'chats'), '聊天')

  const chat = (await f.request('project.chat', {})) as RemoteProject
  const repeated = (await f.request('project.chat', {})) as RemoteProject

  assert.equal(chat.id, 'general-chat')

  assert.deepEqual(repeated, chat)

  assert.notEqual(chat.path, f.path)

  const empty = (await f.request('thread.list', { projectId: chat.id })) as {
    threads: RemoteConversation[]
  }

  assert.deepEqual(empty.threads, [], '首次点击新聊天可以读取空列表')
  const thread = (await f.request('thread.start', {
    projectId: chat.id,
  })) as RemoteConversation
  const scope = { projectId: chat.id, threadId: thread.id }

  await f.request('turn.start', { ...scope, text: '普通提问' })

  const engine = f.engines.get('codex')!

  engine.complete([...engine.sessions.keys()][0])

  const page = (await f.request('thread.list', { projectId: chat.id })) as {
    threads: RemoteConversation[]
  }

  assert.equal(page.threads[0].id, thread.id)

  assert.equal(page.threads[0].projectId, chat.id)
  const restored = (await f.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(restored.thread.id, thread.id)

  assert.equal(f.registry.resolve(chat.id), chat.path)

  const projects = (await f.request('project.list', {
    forceReload: true,
  })) as RemoteProject[]

  assert.deepEqual(
    projects
      .filter((project) => project.path === chat.path)
      .map((project) => project.id),
    ['general-chat'],
  )
})

test('小R默认工作目录按需准备，与手动选择的项目分别创建和恢复会话', async (context) => {
  const f = fixture(context)
  const manual = f.registry.add(f.path, '手动选中的项目')
  const assistant = (await f.request('project.chat', {
    projectId: 'assistant-workspace',
  })) as RemoteProject

  assert.equal(assistant.id, 'assistant-workspace')

  assert.equal(f.registry.resolve(assistant.id), assistant.path)

  assert.notEqual(assistant.path, manual.path)

  assert.deepEqual(
    await f.request('project.chat', { projectId: assistant.id }),
    assistant,
  )

  for (const project of [assistant, manual]) {
    const thread = (await f.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }

    await f.request('turn.start', { ...scope, text: '验证目录归属' })
    const result = (await f.request('thread.resume', scope)) as {
      thread: RemoteConversation
    }

    assert.equal(result.thread.projectId, project.id)
    const history = (await f.request('thread.list', {
      projectId: project.id,
    })) as {
      threads: RemoteConversation[]
    }

    assert.deepEqual(
      history.threads.map(({ id }) => id),
      [thread.id],
    )
  }
})

test('切回运行中的会话时恢复已收到的流式正文，并继续接收增量', async (context) => {
  const f = fixture(context)
  const project = f.registry.add(f.path, '本地模型会话')
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!

  await f.request('turn.start', { ...scope, text: '什么是 RAG？' })

  const [nativeId, nativeThread] = [...engine.sessions][0]
  const turnId = nativeThread.turns[0].id

  engine.changed('turn.delta', {
    threadId: nativeId,
    turnId,
    itemId: 'reply',
    delta: '切出前的正文。',
  })

  const other = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  assert.deepEqual([...f.phone.threads], [other.id])

  engine.changed('turn.delta', {
    threadId: nativeId,
    turnId,
    itemId: 'reply',
    delta: '切出期间的正文。',
  })

  const handle = engine.handle.bind(engine)
  let includeActiveTurn = true

  engine.handle = async (action, payload, client) => {
    const result = await handle(action, payload, client)

    if (action === 'thread.resume' && payload.threadId === nativeId) {
      const response = result as { thread: RemoteConversation }

      return {
        ...response,
        thread: {
          ...response.thread,
          turns: includeActiveTurn ? response.thread.turns : [],
        },
        historyCursor: null,
      }
    }

    return result
  }

  /** Simulate the client's normal paged session restore. */
  async function openThread() {
    return (await f.request('thread.resume', {
      ...scope,
      historyLimit: 1,
    })) as {
      thread: RemoteConversation
      activeTurnId: string
      historyCursor: string | null
    }
  }
  const restored = await openThread()

  assert.equal(restored.historyCursor, null)

  assert.equal(restored.thread.turns[0].status, 'inProgress')

  assert.equal(restored.activeTurnId, restored.thread.turns[0].id)

  assert.equal(
    restored.thread.turns[0].items.find(({ type }) => type === 'agentMessage')
      ?.text,
    '切出前的正文。切出期间的正文。',
  )

  engine.changed('turn.delta', {
    threadId: nativeId,
    turnId,
    itemId: 'reply',
    delta: '切回后的正文。',
  })

  nativeThread.turns[0].items.push({
    id: 'reply',
    type: 'agentMessage',
    text: '切出前的正文。',
    status: 'inProgress',
  })

  const partial = await openThread()

  assert.equal(
    partial.thread.turns[0].items.find(({ type }) => type === 'agentMessage')
      ?.text,
    '切出前的正文。切出期间的正文。切回后的正文。',
  )

  includeActiveTurn = false

  const refreshed = await openThread()

  assert.equal(refreshed.thread.turns.length, 1)

  assert.equal(
    refreshed.thread.turns[0].items.find(({ type }) => type === 'agentMessage')
      ?.text,
    '切出前的正文。切出期间的正文。切回后的正文。',
  )

  const finalTurn = nativeThread.turns[0]

  finalTurn.status = 'completed'

  finalTurn.items[1].status = 'completed'

  finalTurn.items[1].text = '模型返回的最终正文。'

  delete nativeThread.running

  engine.changed('turn.completed', { threadId: nativeId, turn: finalTurn })

  includeActiveTurn = true

  const completed = await openThread()

  assert.equal(completed.activeTurnId, '')

  assert.equal(completed.thread.turns[0].items[1].text, '模型返回的最终正文。')
})

test('统一会话打开时只读取最新页，更早页沿相同会话读且不触发全量导出', async (context) => {
  const f = fixture(context)
  const project = f.registry.add(f.path, '历史分页')
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!

  for (const text of ['较早问题', '最新问题']) {
    await f.request('turn.start', { ...scope, text })

    engine.complete([...engine.sessions.keys()][0])
  }

  const handle = engine.handle.bind(engine)

  engine.handle = async (action, payload, client) => {
    const result = await handle(action, payload, client)

    if (action === 'thread.resume' || action === 'thread.read') {
      const { thread: source } = result as { thread: RemoteConversation }
      const older = payload.historyCursor === 'older-page'

      assert.equal(payload.historyLimit, 1)

      return {
        ...(result as Payload),
        thread: {
          ...source,
          turns: older ? source.turns.slice(0, 1) : source.turns.slice(-1),
        },
        historyCursor: older ? null : 'older-page',
      }
    }

    return result
  }

  const start = engine.calls.length
  const latest = (await f.request('thread.resume', {
    ...scope,
    historyLimit: 1,
  })) as {
    thread: RemoteConversation
    historyCursor: string
  }
  const older = (await f.request('thread.read', {
    ...scope,
    historyLimit: 1,
    historyCursor: latest.historyCursor,
  })) as { thread: RemoteConversation; historyCursor: string | null }

  assert.equal(latest.thread.turns.length, 1)

  assert.match(JSON.stringify(latest.thread.turns), new RegExp('最新问题'))

  assert.equal(older.thread.id, thread.id)

  assert.equal(older.thread.turns.length, 1)

  assert.match(JSON.stringify(older.thread.turns), new RegExp('较早问题'))

  assert.equal(older.historyCursor, null)

  assert.deepEqual([...f.phone.threads], [thread.id])

  assert.deepEqual(
    engine.calls.slice(start).map(({ action }) => action),
    ['thread.resume', 'thread.read'],
  )
})

test('完整导出其他会话不改变当前订阅、权限、执行选择和任务状态，仍校验项目归属', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '导出项目',
  })) as RemoteProject
  const target = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  await f.request('turn.start', {
    projectId: project.id,
    threadId: target.id,
    text: '第一条问题',
  })

  const engine = f.engines.get('codex')!

  engine.complete([...engine.sessions.keys()][0])

  await f.request('turn.start', {
    projectId: project.id,
    threadId: target.id,
    text: '第二条问题',
  })

  engine.complete([...engine.sessions.keys()][0])

  const current = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const before = structuredClone(
    f.workspace.history.conversations.get(target.id)!,
  )
  const start = engine.calls.length
  const result = (await f.request('thread.export', {
    projectId: project.id,
    threadId: target.id,
  })) as { thread: RemoteConversation }

  assert.equal(result.thread.id, target.id)

  assert.equal(result.thread.turns.length, 2)

  assert.deepEqual([...f.phone.threads], [current.id])

  assert.deepEqual(f.workspace.history.conversations.get(target.id), before)

  assert.deepEqual(
    engine.calls.slice(start).map((call) => call.action),
    ['thread.export'],
  )

  await assert.rejects(
    f.request('thread.export', { projectId: 'other', threadId: target.id }),
    new RegExp('项目|会话'),
  )
})

test('新聊天不继承项目历史，首次发送、恢复与跨接入接力均明确没有绑定项目', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '之前打开的项目',
  })) as RemoteProject
  const previous = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  await f.request('turn.start', {
    projectId: project.id,
    threadId: previous.id,
    text: 'PRIVATE-PROJECT-CONTEXT：修改之前项目的代码',
  })

  f.engines
    .get('codex')!
    .complete([...f.engines.get('codex')!.sessions.keys()][0])

  const chat = (await f.request('project.chat')) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: chat.id,
  })) as RemoteConversation
  const scope = { projectId: chat.id, threadId: thread.id }

  for (const provider of ['codex', 'codex2', 'deepseek', 'deepseek'] as const) {
    const record = f.workspace.history.conversations.get(thread.id)!

    if (record.execution.provider !== provider) {
      await f.request('thread.execution', {
        ...scope,
        execution: { provider },
        executionRevision: record.executionRevision,
      })
    }

    await f.request('turn.start', {
      ...scope,
      text: '当前独立聊天的问题',
      settings: { customInstructions: '使用中文' },
    })
    const engine = f.engines.get(provider)!
    const start = engine.calls
      .filter((call) => call.action === 'thread.start')
      .at(-1)!
    const turn = engine.calls
      .filter((call) => call.action === 'turn.start')
      .at(-1)!
    const binding = f.workspace.history.conversations
      .get(thread.id)!
      .bindings.at(-1)!

    assert.equal(
      engine.projects.find((entry) => entry.id === binding.projectId)?.path,
      chat.path,
    )

    for (const call of [start, turn]) {
      const instructions = effectiveInstructions(
        userSettings(call.payload.settings),
      )

      assert.match(instructions, new RegExp('独立聊天，没有绑定任何代码项目'))

      assert.match(instructions, new RegExp('先询问要操作的项目或目录'))

      assert.match(instructions, new RegExp('使用中文'))

      assert.doesNotMatch(
        instructions,
        new RegExp('PRIVATE-PROJECT-CONTEXT|之前打开的项目'),
      )

      assert.equal(instructions.includes(f.path), false)
    }

    engine.complete(binding.threadId)

    await f.request('thread.resume', scope)
    const restored = engine.calls
      .filter((call) => call.action === 'thread.resume')
      .at(-1)!

    assert.match(
      effectiveInstructions(userSettings(restored.payload.settings)),
      new RegExp('独立聊天，没有绑定任何代码项目'),
    )
  }

  const another = (await f.request('thread.start', {
    projectId: chat.id,
  })) as RemoteConversation

  await f.request('turn.start', {
    projectId: chat.id,
    threadId: another.id,
    text: '另一条新聊天',
  })
  const instructions = effectiveInstructions(
    userSettings(
      f.engines
        .get('codex')!
        .calls.filter((call) => call.action === 'thread.start')
        .at(-1)!.payload.settings,
    ),
  )

  assert.doesNotMatch(
    instructions,
    new RegExp('当前独立聊天的问题|PRIVATE-PROJECT-CONTEXT'),
  )

  f.engines
    .get('codex')!
    .complete(
      f.workspace.history.conversations.get(another.id)!.bindings.at(-1)!
        .threadId,
    )
})

test('Codex 与 Codex2 的同 ID 历史分别导入，执行只发送给当前账号并保存来源', async (context) => {
  const f = fixture(context, true)

  for (const provider of ['codex', 'codex2'] as const) {
    const engine = f.engines.get(provider)!

    engine.projects.push({
      id: 'native-' + provider,
      name: provider,
      path: f.path,
    })

    engine.sessions.set('same-native-id', {
      id: 'same-native-id',
      projectId: 'native-' + provider,
      name: provider,
      permissionMode: 'full',
      updatedAt: 1,
      turns: [],
    })
  }

  const projects = (await f.request('project.list')) as RemoteProject[]
  const list = (await f.request('thread.list', {
    projectId: projects[0].id,
  })) as { threads: RemoteConversation[] }

  assert.equal(list.threads.length, 2)

  assert.notEqual(list.threads[0].id, list.threads[1].id)

  const second = list.threads.find(
    (thread) => thread.sourceProvider === 'codex2',
  )!

  assert.ok(second)
  const scope = { projectId: projects[0].id, threadId: second.id }

  await f.request('thread.resume', scope, 'codex2')

  await f.request(
    'turn.start',
    { ...scope, text: '仅发给第二账号', model: 'codex2-model' },
    'codex2',
  )

  assert.equal(
    f.engines.get('codex')!.calls.some((call) => call.action === 'turn.start'),
    false,
  )

  assert.equal(
    f.engines
      .get('codex2')!
      .calls.filter((call) => call.action === 'turn.start').length,
    1,
  )

  f.engines.get('codex2')!.complete('same-native-id')

  assert.equal(
    f.workspace.history.conversations.get(second.id)!.turns[0].execution
      ?.provider,
    'codex2',
  )

  const restored = new WorkspaceHistory(join(f.root, 'workspace'))

  assert.equal(restored.find('codex2', 'same-native-id')?.id, second.id)

  assert.notEqual(restored.find('codex', 'same-native-id')?.id, second.id)

  assert.equal(
    restored.conversations.get(second.id)?.turns[0].execution?.provider,
    'codex2',
  )
})

for (const provider of ['codex', 'codex2'] as const) {
  test(
    provider +
      ' 首条发送确认时保存并广播标题，空回显不延迟到第二条且手动标题不被覆盖',
    async (context) => {
      const f = fixture(context, true)
      const engine = f.engines.get(provider)!
      const handle = engine.handle.bind(engine)
      const changed = engine.changed

      engine.changed = (action, payload) =>
        changed(
          action,
          action === 'turn.started'
            ? {
                ...payload,
                turn: { ...(payload.turn as RemoteTurn), items: [] },
              }
            : payload,
        )

      context.mock.method(
        engine,
        'handle',
        async (action: string, payload: Payload, client: AgentClient) => {
          const result = await handle(action, payload, client)

          return action === 'turn.start'
            ? { ...(result as RemoteTurn), items: [] }
            : result
        },
      )
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request(
        'thread.start',
        { projectId: project.id },
        provider,
      )) as RemoteConversation
      const scope = { projectId: project.id, threadId: thread.id }

      await f.request(
        'turn.start',
        { ...scope, text: '检查并卸载所有问题' },
        provider,
      )

      assert.equal(
        f.workspace.history.conversations.get(thread.id)!.name,
        '检查并卸载所有问题',
      )

      assert.ok(
        f.events.some(
          (event) =>
            event.action === 'thread.renamed' &&
            event.payload.threadId === thread.id &&
            event.payload.name === '检查并卸载所有问题' &&
            event.threadId === undefined,
        ),
      )

      assert.equal(
        new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(
          thread.id,
        )!.name,
        '检查并卸载所有问题',
      )

      engine.complete([...engine.sessions.keys()][0])

      await f.request(
        'turn.start',
        { ...scope, text: '这是第二个问题' },
        provider,
      )

      assert.equal(
        f.workspace.history.conversations.get(thread.id)!.name,
        '检查并卸载所有问题',
      )
      const list = (await f.request(
        'thread.list',
        { projectId: project.id },
        provider,
      )) as { threads: RemoteConversation[] }

      assert.equal(
        list.threads.find((entry) => entry.id === thread.id)!.name,
        '检查并卸载所有问题',
      )

      engine.complete([...engine.sessions.keys()][0])

      await f.request('thread.rename', { ...scope, name: '手动标题' }, provider)

      await f.request('turn.start', { ...scope, text: '第三个问题' }, provider)

      assert.equal(
        new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(
          thread.id,
        )!.name,
        '手动标题',
      )
    },
  )
}

test('首条发送失败不生成标题，重试成功后立即命名，旧占位历史按首条问题恢复', async (context) => {
  const f = fixture(context)
  const engine = f.engines.get('codex')!
  const original = engine.handle.bind(engine)
  let rejected = true

  context.mock.method(
    engine,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      if (action === 'turn.start' && rejected) {
        throw new Error('模拟发送失败')
      }

      return original(action, payload, client)
    },
  )
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await assert.rejects(
    f.request('turn.start', { ...scope, text: '未发送的问题' }),
    new RegExp('模拟发送失败'),
  )

  assert.equal(f.workspace.history.conversations.get(thread.id)!.name, '新会话')

  assert.equal(
    f.events.some((event) => event.action === 'thread.renamed'),
    false,
  )

  rejected = false

  await f.request('turn.start', { ...scope, text: '真正发送的第一条问题' })

  engine.complete([...engine.sessions.keys()][0])

  const record = f.workspace.history.conversations.get(thread.id)!

  assert.equal(record.name, '真正发送的第一条问题')

  record.name = '新会话'

  f.workspace.history.save(record)

  const list = (await f.request('thread.list', { projectId: project.id })) as {
    threads: RemoteConversation[]
  }

  assert.equal(list.threads[0].name, '真正发送的第一条问题')

  await f.request('thread.resume', scope)

  assert.equal(
    new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(
      thread.id,
    )!.name,
    '真正发送的第一条问题',
  )
})

test('后台 ACP 完成状态携带统一轮次标识并向所有手机广播，历史发现警告恢复后清除', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request(
    'thread.start',
    { projectId: project.id },
    'deepseek',
  )) as RemoteConversation

  await f.request('turn.start', {
    projectId: project.id,
    threadId: thread.id,
    text: '后台任务',
  })

  await f.request('thread.start', { projectId: project.id })

  assert.equal(f.phone.threads.has(thread.id), false)
  const engine = f.engines.get('deepseek')!
  const native = [...engine.sessions.values()][0]
  const nativeTurnId = native.turns[0].id

  f.workspace.event('deepseek', 'turn.item', {
    threadId: native.id,
    turnId: nativeTurnId,
    item: { id: 'progress', type: 'agentMessage', text: '正在核对后台任务' },
  })

  const progress = f.events
    .filter(({ action }) => action === 'thread.progress')
    .at(-1)!

  assert.equal(progress.threadId, undefined)

  assert.equal(progress.payload.threadId, thread.id)

  assert.equal(progress.payload.text, '正在核对后台任务')

  const running = (await f.request('project.list', {
    sidebar: true,
  })) as RemoteProject[]

  assert.equal(
    running.find(({ id }) => id === project.id)?.runningProgress?.[0]?.text,
    '正在核对后台任务',
  )

  engine.complete(native.id)

  f.workspace.event('deepseek', 'thread.status', {
    threadId: native.id,
    turnId: nativeTurnId,
    status: 'completed',
    running: false,
  })
  const status = f.events.at(-1)!

  assert.equal(status.action, 'thread.status')

  assert.equal(status.threadId, undefined, '完成状态不受手机当前订阅限制')

  assert.equal(status.payload.threadId, thread.id)

  assert.equal(status.payload.projectId, project.id)

  assert.equal(
    status.payload.turnId,
    f.workspace.history.conversations.get(thread.id)!.turns[0].id,
  )

  engine.fail = true

  await f.request('project.list', { forceReload: true })

  assert.match(String(f.events.at(-1)!.payload.deepseek), new RegExp('离线'))

  engine.fail = false

  await f.request('project.list', { forceReload: true })

  assert.equal(f.events.at(-1)!.action, 'workspace.warnings')

  assert.deepEqual(f.events.at(-1)!.payload, {})

  f.workspace.close()
})

for (const execution of [
  { provider: 'codex', fast: 'yes' },
  { provider: 'codex', model: 123 },
  { provider: 'codex', effort: {} },
  { provider: 1 },
]) {
  test(
    '执行选择拒绝非法字段且不改变修订号：' + JSON.stringify(execution),
    async (context) => {
      const f = fixture(context)
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request('thread.start', {
        projectId: project.id,
      })) as RemoteConversation

      await assert.rejects(
        f.request('thread.execution', {
          projectId: project.id,
          threadId: thread.id,
          execution,
          executionRevision: 0,
        }),
        new RegExp('格式无效'),
      )

      assert.equal(
        f.workspace.history.conversations.get(thread.id)?.executionRevision,
        0,
      )
    },
  )
}

test('离线接入可以修正 Key，删除仍要求保存完整历史，真实运行中的接入仍禁止修改', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const record = f.workspace.history.create(project.id, { provider: 'codex' })

  record.bindings.push({
    key: randomUUID(),
    provider: 'codex',
    projectId: 'native-project',
    threadId: 'native-thread',
    hydrated: false,
    handoff: '',
  })

  f.workspace.history.save(record)

  f.engines.get('codex')!.fail = true

  await f.workspace.prepareProviderChange('codex', 'save')

  assert.equal(record.bindings[0].hydrated, false)

  await assert.rejects(
    f.workspace.prepareProviderChange('codex', 'remove'),
    new RegExp('离线'),
  )

  record.running = true

  await assert.rejects(
    f.workspace.prepareProviderChange('codex', 'save'),
    new RegExp('结束当前任务'),
  )
})

for (const archived of [false, true]) {
  test(`删除离线接入后回退到可用入口，${archived ? '归档历史保持只读' : '解除缓存历史的只读与旧错误'}`, (context) => {
    const f = fixture(context)
    const record = f.workspace.history.create('project', { provider: 'codex' })

    record.archived = archived

    record.readOnly = true

    record.executionError = '旧接入已离线'

    f.workspace.history.save(record)

    f.workspace.removedProvider('codex', 'codex2')

    assert.equal(record.readOnly, archived)

    assert.equal(record.executionError, undefined)

    assert.equal(record.execution.provider, 'codex2')

    assert.equal(f.events.at(-1)!.payload.readOnly, archived)

    const saved = new WorkspaceHistory(
      join(f.root, 'workspace'),
    ).conversations.get(record.id)!

    assert.equal(saved.readOnly, archived)

    assert.equal(saved.executionError, undefined)
  })
}

for (const state of [
  'offline',
  'idle',
  'unknown',
  'disconnected',
  'queued',
  'live',
] as const) {
  const offline = state === 'offline' || state === 'idle'

  test(`重启后的缓存会话可离线查看并安全恢复执行状态：${state}`, async (context) => {
    const f = fixture(context)
    const project = (await f.request('project.add', {
      path: f.path,
      name: '项目',
    })) as RemoteProject
    const thread = (await f.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }

    await f.request('turn.start', { ...scope, text: '不能丢失的输入' })

    f.workspace.close()

    const restored = new UnifiedWorkspace(
      f.registry,
      join(f.root, 'workspace'),
      () => [...f.engines.keys()],
      async (provider, _key, action, payload, client) => {
        if (provider === 'codex') {
          if (state === 'live' && action === 'device.status') {
            const binding = restored.history.conversations.get(thread.id)!
              .bindings[0]

            restored.event('codex', 'thread.status', {
              threadId: binding.threadId,
              running: true,
            })

            return { online: false, initializing: false, pendingPromptIds: [] }
          }

          if (offline && action === 'device.status') {
            return {
              online: state === 'idle',
              apiBusy: false,
              initializing: false,
              pendingPromptIds: [],
            }
          }

          if (state === 'disconnected' && action === 'device.status') {
            return { online: false, message: '连接暂时不可用' }
          }

          if (state === 'queued' && action === 'device.status') {
            return {
              online: false,
              initializing: false,
              pendingPromptIds: ['pending'],
            }
          }

          throw new Error('原生引擎离线')
        }

        return f.engines.get(provider)!.handle(action, payload, client)
      },
      () => {},
    )

    context.after(() => restored.close())

    f.phone.threads.clear()
    const result = (await restored.handle(
      'codex',
      'thread.resume',
      scope,
      f.phone,
    )) as { thread: RemoteConversation }

    assert.equal(result.thread.readOnly, true)

    assert.equal(result.thread.running, !offline)

    assert.match(result.thread.executionError!, new RegExp('离线'))

    assert.equal(result.thread.turns[0].items[0].text, '不能丢失的输入')

    assert.ok(f.phone.threads.has(thread.id))

    const select = restored.handle(
      'codex',
      'thread.execution',
      { ...scope, execution: { provider: 'codex2' }, executionRevision: 0 },
      f.phone,
    )

    if (offline) {
      const selected = (await select) as RemoteConversation

      assert.equal(selected.readOnly, false)

      assert.equal(selected.execution?.provider, 'codex2')

      assert.equal(result.thread.turns[0].status, 'interrupted')

      assert.equal(
        new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(
          thread.id,
        )?.execution.provider,
        'codex2',
      )
    } else {
      await select

      await assert.rejects(
        restored.handle(
          'codex2',
          'turn.start',
          { ...scope, text: '不能并行启动' },
          f.phone,
        ),
        new RegExp('结束当前任务'),
      )
    }
  })
}

test('运行会话恢复失败仍可查看和选择下一轮接入，不能误清运行状态或并行启动', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await f.request('turn.start', { ...scope, text: '仍在运行' })

  f.engines.get('codex')!.fail = true
  const result = (await f.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(result.thread.running, true)

  assert.equal(result.thread.turns[0].status, 'inProgress')

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })

  await assert.rejects(
    f.request('turn.start', { ...scope, text: '下一轮' }),
    new RegExp('结束当前任务'),
  )
})

test('移除项目先检查后台运行和电脑队列，任务结束后只隐藏项目并保留历史', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  await f.request('turn.start', {
    projectId: project.id,
    threadId: thread.id,
    text: '后台任务',
  })

  await assert.rejects(
    f.request('project.remove', { projectId: project.id }),
    new RegExp('结束当前任务'),
  )

  assert.equal(f.registry.list().length, 1)
  const engine = f.engines.get('codex')!
  const native = [...engine.sessions.values()][0]

  engine.complete(native.id)

  f.workspace.event('codex', 'promptQueue.updated', {
    threadId: native.id,
    entries: [{ id: 'queued' }],
    revision: 1,
    acceptedIds: [],
  })

  await assert.rejects(
    f.request('project.remove', { projectId: project.id }),
    new RegExp('电脑队列'),
  )

  f.workspace.event('codex', 'promptQueue.updated', {
    threadId: native.id,
    entries: [],
    revision: 2,
    acceptedIds: [],
  })

  await f.request('project.remove', { projectId: project.id })

  assert.equal(f.registry.list().length, 0)

  assert.ok(f.workspace.history.conversations.has(thread.id))

  f.workspace.close()
})

test('项目只添加一次，同一聊天 Codex → Claude → Codex 接力，历史、权限和执行来源持久化', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const first = (await f.request('turn.start', {
    ...scope,
    text: '修复登录问题',
    model: 'codex-model',
    effort: 'medium',
  })) as RemoteTurn
  const codex = f.engines.get('codex')!

  codex.complete([...codex.sessions.keys()][0])

  await f.request('thread.permission', { ...scope, permissionMode: 'ask' })
  const selected = (await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })) as RemoteConversation

  assert.equal(selected.execution?.effort, 'high')

  assert.equal(selected.id, thread.id)

  await f.request('turn.start', { ...scope, text: '检查刚才的修改' })
  const codex2 = f.engines.get('codex2')!
  const native = [...codex2.sessions.values()][0]

  assert.equal(native.permissionMode, 'ask')

  assert.match(
    JSON.stringify(
      codex2.calls.find((entry) => entry.action === 'thread.start')?.payload
        .settings,
    ),
    new RegExp('修复登录问题'),
  )

  assert.match(
    JSON.stringify(
      codex2.calls.find((entry) => entry.action === 'thread.start')?.payload
        .settings,
    ),
    new RegExp('codex 已完成'),
  )

  assert.equal(native.turns[0].items[0].text, '检查刚才的修改')

  codex2.complete(native.id)

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex' },
    executionRevision: 1,
  })

  await f.request('turn.start', { ...scope, text: '继续补测试' })

  assert.equal(codex.sessions.size, 2)

  assert.match(
    JSON.stringify(
      codex.calls.filter((entry) => entry.action === 'thread.start').at(-1)
        ?.payload.settings,
    ),
    new RegExp('codex2 已完成'),
  )
  const record = f.workspace.history.conversations.get(thread.id)!

  assert.deepEqual(
    record.turns.map((turn) => turn.execution?.provider),
    ['codex', 'codex2', 'codex'],
  )

  assert.equal(record.turns[0].id, first.id)

  assert.equal(
    ((await f.request('project.list', {}, 'deepseek')) as RemoteProject[])
      .length,
    1,
  )

  assert.equal(
    new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(thread.id)
      ?.turns.length,
    3,
  )
})

test('同一会话 Codex → Kimi → DeepSeek → Grok → Codex 连续接力，模型与推理档位随接入切换', async (context) => {
  const f = fixture(context, false, true)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '共享项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const providers = ['codex', 'deepseek', 'codex2', 'grok', 'codex'] as const

  for (const [index, provider] of providers.entries()) {
    if (index) {
      const selected = (await f.request('thread.execution', {
        ...scope,
        execution: { provider },
        executionRevision: index - 1,
      })) as RemoteConversation

      assert.equal(selected.id, thread.id)

      assert.equal(selected.execution?.model, provider + '-model')

      assert.equal(
        selected.execution?.effort || '',
        provider === 'deepseek' ? '' : provider === 'codex' ? 'medium' : 'high',
      )
    }

    await f.request(
      'turn.start',
      { ...scope, text: '第 ' + index + ' 步' },
      provider,
    )
    const engine = f.engines.get(provider)!
    const native = [...engine.sessions.values()].at(-1)!

    if (index) {
      assert.match(
        JSON.stringify(
          engine.calls.filter((call) => call.action === 'thread.start').at(-1)
            ?.payload.settings,
        ),
        new RegExp(providers[index - 1] + ' 已完成'),
      )
    }

    engine.complete(native.id)
  }
  const restored = new WorkspaceHistory(
    join(f.root, 'workspace'),
  ).conversations.get(thread.id)!

  assert.deepEqual(
    restored.turns.map((turn) => turn.execution?.provider),
    providers,
  )

  assert.equal(f.registry.list().length, 1)
})

test('旧历史按路径统一、相同原生 ID 不串会话；导入超过 50 轮、重复刷新与归档均保留', async (context) => {
  const f = fixture(context)

  for (const [provider, engine] of f.engines) {
    engine.projects.push({
      id: 'native-' + provider,
      name: provider,
      path: f.path,
    })

    if (provider === 'codex' || provider === 'codex2') {
      engine.sessions.set('same-id', {
        id: 'same-id',
        projectId: 'native-' + provider,
        name: provider,
        permissionMode: 'full',
        updatedAt: 1,
        turns: Array.from({ length: 65 }, (_, index) => ({
          id: 'turn-' + index,
          status: 'completed',
          items: [
            {
              id: 'item-' + index,
              type: 'userMessage',
              text: '第' + index + '轮',
            },
          ],
        })),
      })
    }
  }
  const projects = (await f.request('project.list')) as RemoteProject[]
  const list = (await f.request('thread.list', {
    projectId: projects[0].id,
  })) as { threads: RemoteConversation[] }

  assert.equal(projects.length, 1)

  assert.equal(list.threads.length, 2)

  assert.notEqual(list.threads[0].id, list.threads[1].id)
  const scope = { projectId: projects[0].id, threadId: list.threads[0].id }
  const restored = (await f.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(restored.thread.turns.length, 1)

  const desktop = (await f.request('thread.read', {
    ...scope,
    historyLimit: 80,
  })) as { thread: RemoteConversation }

  assert.equal(desktop.thread.turns.length, 65)

  assert.equal(
    f.workspace.history.conversations.get(scope.threadId)?.turns.length,
    65,
  )

  assert.equal(restored.thread.readOnly, false)

  await f.request('thread.rename', { ...scope, name: '统一改名' })

  await f.request('project.list', { forceReload: true })

  assert.equal(f.workspace.history.conversations.size, 2)

  assert.equal(
    f.workspace.history.conversations.get(scope.threadId)?.name,
    '统一改名',
  )

  await f.request('thread.archive', scope)
  const archived = (await f.request('thread.archiveRead', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(archived.thread.turns.length, 1)

  const desktopArchive = (await f.request('thread.archiveRead', {
    ...scope,
    historyLimit: 'all',
  })) as { thread: RemoteConversation }

  assert.equal(desktopArchive.thread.turns.length, 65)

  assert.equal(archived.thread.readOnly, true)
})

test('运行中更换同接入模型只影响下一轮，历史记录与重启后的选择保持真实', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex')!

  engine.models.push({
    ...engine.models[0],
    id: 'next-model',
    isDefault: false,
  })

  await f.request('turn.start', {
    ...scope,
    text: '当前任务',
    model: 'codex-model',
  })

  const selected = (await f.request('thread.execution', {
    ...scope,
    execution: {
      provider: 'codex',
      model: 'next-model',
      effort: 'high',
      fast: true,
    },
    executionRevision: 0,
  })) as RemoteConversation

  assert.equal(selected.execution?.model, 'next-model')

  assert.equal(selected.running, true)

  const record = f.workspace.history.conversations.get(thread.id)!

  assert.equal(record.turns[0].execution?.model, 'codex-model')

  assert.equal(
    engine.calls.filter((call) => call.action === 'turn.start').length,
    1,
  )

  assert.equal(
    new WorkspaceHistory(join(f.root, 'workspace')).conversations.get(thread.id)
      ?.execution.model,
    'next-model',
  )

  engine.complete([...engine.sessions.keys()][0])

  await f.request('turn.start', { ...scope, text: '下一轮' })

  assert.equal(
    engine.calls.filter((call) => call.action === 'turn.start').at(-1)?.payload
      .model,
    'next-model',
  )

  assert.equal(record.turns[1].execution?.model, 'next-model')
})

test('运行中跨接入选择下一轮，停止、引导、审批和队列查询仍路由原接入', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const turn = (await f.request('turn.start', {
    ...scope,
    text: '当前任务',
    model: 'codex-model',
  })) as RemoteTurn
  const engine = f.engines.get('codex')!
  const native = [...engine.sessions.values()][0]
  const original = engine.handle.bind(engine)
  const controls: string[] = []

  context.mock.method(
    engine,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      if (
        ['turn.steer', 'approval.response', 'input.response'].includes(action)
      ) {
        assert.equal(payload.threadId, native.id)

        if (action === 'turn.steer') {
          assert.match(
            String(payload.knowledgeContext),
            new RegExp('"type":\\s*"steps"'),
          )
        }

        controls.push(action)

        return { accepted: true }
      }

      return original(action, payload, client)
    },
  )

  const selected = (await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })) as RemoteConversation

  assert.equal(selected.sourceProvider, 'codex')

  assert.equal(selected.execution?.provider, 'codex2')

  assert.equal(f.engines.get('codex2')!.sessions.size, 0)

  await f.request('turn.steer', {
    ...scope,
    expectedTurnId: turn.id,
    text: '继续当前任务，列出步骤',
    presentationVersion: mixedAnswerVersion,
  })

  await f.request('approval.response', { ...scope, requestId: 'approval' })

  await f.request('input.response', { ...scope, requestId: 'question' })

  await f.request('promptQueue.read', scope)

  assert.deepEqual(controls, [
    'turn.steer',
    'approval.response',
    'input.response',
  ])

  await assert.rejects(
    f.request('promptQueue.enqueue', {
      ...scope,
      provider: 'codex2',
      id: 'next',
      text: '下一轮',
      model: 'codex2-model',
    }),
    new RegExp('结束当前任务'),
  )

  assert.equal(f.engines.get('codex2')!.sessions.size, 0)

  await f.request('turn.interrupt', { ...scope, turnId: turn.id })

  await f.request('turn.start', { ...scope, text: '下一轮' })

  assert.equal(
    f.engines
      .get('codex2')!
      .calls.filter((call) => call.action === 'turn.start')
      .at(-1)?.payload.model,
    'codex2-model',
  )

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.turns[0].execution
      ?.provider,
    'codex',
  )

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.turns[1].execution
      ?.provider,
    'codex2',
  )
})

test('队列保留提交时的接入，跨接入队列等待原任务及队列结束，其他接入选择不改写已入队内容', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  for (const engine of f.engines.values()) {
    const original = engine.handle.bind(engine)

    context.mock.method(
      engine,
      'handle',
      async (action: string, payload: Payload, client: AgentClient) => {
        if (action === 'promptQueue.enqueue') {
          assert.ok(engine.sessions.has(String(payload.threadId)))

          engine.queue.push({ ...payload, status: 'pending', attachments: [] })
          const result = {
            threadId: payload.threadId,
            revision: engine.queue.length,
            entries: structuredClone(engine.queue),
            acceptedIds: engine.queue.map((entry) => String(entry.id)),
            acceptedId: payload.id,
          }

          engine.changed('promptQueue.updated', result)

          return result
        }

        return original(action, payload, client)
      },
    )
  }

  await f.request('turn.start', { ...scope, text: '当前任务' })

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })
  const old = (await f.request('promptQueue.enqueue', {
    ...scope,
    id: 'old',
    provider: 'codex',
    model: 'codex-model',
    text: '原队列',
  })) as RemotePromptQueue

  assert.equal(old.entries[0].provider, 'codex')

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.execution.provider,
    'codex2',
  )
  const engine = f.engines.get('codex')!
  const nativeId = [...engine.sessions.keys()][0]

  engine.complete(nativeId)

  await assert.rejects(
    f.request('promptQueue.enqueue', {
      ...scope,
      id: 'new',
      provider: 'codex2',
      model: 'codex2-model',
      text: '下一轮',
    }),
    new RegExp('电脑队列'),
  )

  engine.queue = []

  f.workspace.event('codex', 'promptQueue.updated', {
    threadId: nativeId,
    entries: [],
    revision: 2,
    acceptedIds: [],
  })
  const next = (await f.request('promptQueue.enqueue', {
    ...scope,
    id: 'new',
    provider: 'codex2',
    model: 'codex2-model',
    text: '下一轮',
  })) as RemotePromptQueue

  assert.equal(next.entries[0].provider, 'codex2')

  assert.equal(next.entries[0].model, 'codex2-model')

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex' },
    executionRevision: 1,
  })
  const remaining = (await f.request(
    'promptQueue.read',
    scope,
  )) as RemotePromptQueue

  assert.equal(remaining.entries[0].provider, 'codex2')

  assert.equal(remaining.entries[0].model, 'codex2-model')

  const published = f.events.length

  f.workspace.event('codex', 'promptQueue.updated', {
    threadId: nativeId,
    entries: [],
    revision: 9,
    acceptedIds: [],
  })

  f.workspace.event('codex', 'promptQueue.changed', {
    threadId: nativeId,
    ids: [],
  })

  f.workspace.event('codex', 'thread.status', {
    threadId: nativeId,
    running: false,
    status: 'completed',
  })

  assert.equal(
    f.events.length,
    published,
    '原接入迟到的状态不能覆盖新接入队列和运行状态',
  )

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.execution.provider,
    'codex',
  )

  f.workspace.close()
})

for (const blocking of ['thread.compact', 'thread.resume'] as const) {
  test(
    '压缩完成后队列等待' + blocking + '释放锁，自动提交且重复确认不重发',
    async (context) => {
      const f = fixture(context)
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request('thread.start', {
        projectId: project.id,
      })) as RemoteConversation
      const scope = { projectId: project.id, threadId: thread.id }

      await f.request('turn.start', { ...scope, text: '原任务' })
      const engine = f.engines.get('codex')!
      const native = [...engine.sessions.keys()][0]

      engine.complete(native)
      const original = engine.handle.bind(engine)
      let release!: () => void
      let started!: () => void
      const waiting = new Promise<void>((resolve) => {
        started = resolve
      })
      const barrier = new Promise<void>((resolve) => {
        release = resolve
      })
      const queue = new PromptQueue(
        undefined,
        (snapshot) =>
          engine.changed('promptQueue.updated', snapshot as unknown as Payload),
        () => !engine.sessions.get(native)!.running,
        async (entry) =>
          original(
            'turn.start',
            {
              ...entry,
              projectId: engine.sessions.get(native)!.projectId,
              threadId: native,
            },
            {
              threads: new Set([native]),
            } as AgentClient,
          ),
      )

      context.mock.method(
        engine,
        'handle',
        async (action: string, payload: Payload, client: AgentClient) => {
          if (
            action === 'thread.compact' ||
            (blocking === 'thread.resume' && action === 'thread.export')
          ) {
            started()

            await barrier

            if (action === 'thread.compact') {
              return {}
            }
          }

          if (action === 'promptQueue.read') {
            return queue.snapshot(native)
          }

          if (action === 'promptQueue.enqueue') {
            return queue.enqueue({
              ...payload,
              id: String(payload.id),
              projectId: String(payload.projectId),
              threadId: native,
              text: String(payload.text),
              status: 'pending',
              error: '',
              attachments: [],
              settings: {
                customInstructions: '',
                emailEnabled: false,
                emailAddress: '',
              },
            })
          }

          return original(action, payload, client)
        },
      )

      try {
        const operation = f.request(blocking, scope)

        await waiting

        engine.changed('thread.compacted', { threadId: native })
        const read = f.request('promptQueue.read', scope)
        const input = { ...scope, id: 'after-compact', text: '继续' }
        const enqueue = f.request('promptQueue.enqueue', input)
        const duplicate = f.request('promptQueue.enqueue', input)

        const submissions = Promise.allSettled([read, enqueue, duplicate])

        await assert.rejects(
          f.request('turn.start', { ...scope, text: '重复启动' }),
          new RegExp('会话正在处理'),
        )

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(engine.sessions.get(native)!.turns.length, 1)

        release()

        await operation

        const [readResult, acceptedResult, confirmedResult] = await submissions

        assert.equal(readResult.status, 'fulfilled')

        assert.ok(acceptedResult.status === 'fulfilled')

        assert.ok(confirmedResult.status === 'fulfilled')

        const accepted = acceptedResult.value as RemotePromptQueue
        const confirmed = confirmedResult.value as RemotePromptQueue

        assert.ok(accepted.acceptedIds.includes(input.id))

        assert.ok(confirmed.acceptedIds.includes(input.id))

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(engine.sessions.get(native)!.turns.length, 2)

        assert.equal(
          engine.sessions.get(native)!.turns.at(-1)!.items[0].text,
          '继续',
        )
      } finally {
        release()

        f.workspace.close()
      }
    },
  )
}

for (const blocking of [
  'turn.start',
  'turn.steer',
  'thread.execution',
] as const) {
  test(
    '正常发消息时队列等待' + blocking + '完成，不报忙碌失败或重复发送',
    async (context) => {
      const f = fixture(context)
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request('thread.start', {
        projectId: project.id,
      })) as RemoteConversation
      const scope = { projectId: project.id, threadId: thread.id }

      await f.request('turn.start', { ...scope, text: '原任务' })
      const engine = f.engines.get('codex')!
      const session = [...engine.sessions.values()][0]
      const original = engine.handle.bind(engine)

      if (blocking === 'turn.start') {
        engine.complete(session.id)
      }

      engine.models.push({
        ...engine.models[0],
        id: 'new-model',
        isDefault: false,
      })
      let release!: () => void
      let started!: () => void
      const waiting = new Promise<void>((resolve) => {
        started = resolve
      })
      const barrier = new Promise<void>((resolve) => {
        release = resolve
      })
      let blocked = false
      const queue = new PromptQueue(
        undefined,
        (snapshot) =>
          engine.changed('promptQueue.updated', snapshot as unknown as Payload),
        () => !session.running,
        (entry) =>
          original('turn.start', { ...entry, threadId: session.id }, {
            threads: new Set([session.id]),
          } as AgentClient),
      )

      context.mock.method(
        engine,
        'handle',
        async (action: string, payload: Payload, client: AgentClient) => {
          if (
            !blocked &&
            (action === blocking ||
              (blocking === 'thread.execution' && action === 'model.list'))
          ) {
            blocked = true
            const result =
              action === 'turn.steer'
                ? {}
                : await original(action, payload, client)

            started()

            await barrier

            return result
          }

          if (action === 'promptQueue.read') {
            return queue.snapshot(session.id)
          }

          if (action === 'promptQueue.enqueue') {
            return queue.enqueue({
              ...payload,
              id: String(payload.id),
              projectId: session.projectId,
              threadId: session.id,
              text: String(payload.text),
              status: 'pending',
              error: '',
              attachments: [],
              settings: {
                customInstructions: '',
                emailEnabled: false,
                emailAddress: '',
              },
            })
          }

          return original(action, payload, client)
        },
      )

      try {
        const operation = f.request(blocking, {
          ...scope,
          text: '当前任务',
          expectedTurnId: f.workspace.history.conversations
            .get(thread.id)!
            .turns.at(-1)!.id,
          executionRevision: 0,
          execution: { provider: 'codex', model: 'new-model', effort: 'high' },
        })

        await waiting
        const turnCount = session.turns.length
        const input = { ...scope, id: 'normal-message', text: '下一条消息' }
        const submissions = Promise.allSettled([
          f.request('promptQueue.read', scope),
          f.request('promptQueue.enqueue', input),
          f.request('promptQueue.enqueue', input),
        ])

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(queue.snapshot(session.id).entries.length, 0)

        release()

        await operation
        const results = await submissions

        for (const result of results) {
          assert.equal(result.status, 'fulfilled')
        }
        const accepted = queue.snapshot(session.id)

        assert.equal(accepted.entries.length, 1)

        assert.equal(accepted.entries[0].status, 'pending')

        assert.equal(accepted.entries[0].text, '下一条消息')

        assert.equal(session.turns.length, turnCount)

        if (blocking === 'thread.execution') {
          assert.equal(accepted.entries[0].model, 'new-model')
        }

        engine.complete(session.id)

        queue.complete(session.id)

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(session.turns.length, turnCount + 1)

        assert.equal(session.turns.at(-1)!.items[0].text, '下一条消息')

        assert.equal(queue.snapshot(session.id).entries.length, 0)
      } finally {
        release()

        f.workspace.close()
      }
    },
  )
}

for (const invalidation of ['archive', 'subscription'] as const) {
  test(
    '等待压缩锁期间发生' + invalidation + '，队列获取锁后重新校验且不提交',
    async (context) => {
      const f = fixture(context)
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request('thread.start', {
        projectId: project.id,
      })) as RemoteConversation
      const scope = { projectId: project.id, threadId: thread.id }

      await f.request('turn.start', { ...scope, text: '原任务' })
      const engine = f.engines.get('codex')!
      const native = [...engine.sessions.keys()][0]

      engine.complete(native)
      const original = engine.handle.bind(engine)
      let release!: () => void
      let started!: () => void
      const waiting = new Promise<void>((resolve) => {
        started = resolve
      })
      const barrier = new Promise<void>((resolve) => {
        release = resolve
      })
      let enqueued = 0

      context.mock.method(
        engine,
        'handle',
        async (action: string, payload: Payload, client: AgentClient) => {
          if (action === 'thread.compact') {
            started()

            await barrier

            return {}
          }

          if (action === 'promptQueue.enqueue') {
            enqueued++
          }

          return original(action, payload, client)
        },
      )

      try {
        const compacting = f.request('thread.compact', scope)

        await waiting
        const submitting = assert.rejects(
          f.request('promptQueue.enqueue', {
            ...scope,
            id: 'queued',
            text: '继续',
          }),
          new RegExp('会话已变化'),
        )

        if (invalidation === 'archive') {
          f.workspace.history.conversations.get(thread.id)!.archived = true
        } else {
          f.phone.threads.delete(thread.id)
        }

        release()

        await compacting

        await submitting

        assert.equal(enqueued, 0)
      } finally {
        release()

        f.workspace.close()
      }
    },
  )
}

for (const provider of ['codex', 'codex2', 'deepseek', 'deepseek'] as const) {
  test(
    provider + ' 模型失败后保留暂停队列，换模型可直接发送新任务且不重放队列',
    async (context) => {
      const f = fixture(context)
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request('thread.start', {
        projectId: project.id,
      })) as RemoteConversation
      const scope = { projectId: project.id, threadId: thread.id }
      const engine = f.engines.get(provider)!

      engine.models.push({
        ...engine.models[0],
        id: 'available-model',
        isDefault: false,
      })

      await f.request('thread.execution', {
        ...scope,
        execution: { provider },
        executionRevision: 0,
      })

      await f.request('turn.start', { ...scope, text: '原任务' })
      const native = [...engine.sessions.keys()][0]

      engine.complete(native, 'failed')

      engine.queue = [
        {
          id: 'paused',
          status: 'error',
          text: '暂停内容',
          error: '上一任务已停止或失败，请确认后继续队列',
          attachments: [],
        },
        { id: 'pending', status: 'pending', text: '后续内容', attachments: [] },
      ]

      engine.changed('promptQueue.updated', {
        threadId: native,
        revision: 1,
        entries: structuredClone(engine.queue),
        acceptedIds: [],
      })
      const before = structuredClone(engine.queue)

      await f.request('thread.execution', {
        ...scope,
        execution: { provider, model: 'available-model' },
        executionRevision: 1,
      })

      const started = (await f.request('turn.start', {
        ...scope,
        text: '继续',
      })) as RemoteTurn

      assert.equal(started.status, 'inProgress')

      assert.equal(
        engine.calls.filter((entry) => entry.action === 'turn.start').at(-1)!
          .payload.model,
        'available-model',
      )

      const selected = f.workspace.history.conversations.get(
        thread.id,
      )!.execution
      const expected = before.map((entry) => ({
        ...entry,
        model: selected.model,
        effort: selected.effort,
        fast: selected.fast,
      }))

      assert.deepEqual(engine.queue, expected)

      engine.complete(native)

      assert.deepEqual(engine.queue, expected)

      assert.equal(engine.sessions.size, 1)

      assert.equal(
        f.workspace.history.conversations.get(thread.id)!.turns.length,
        2,
      )

      f.workspace.close()
    },
  )
}

test('发送结果未知时跨接入保留暂停队列，重开后仍可确认和处理', async (context) => {
  const f = fixture(context, true)

  context.after(() => f.workspace.close())

  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })

  await f.request('turn.start', { ...scope, text: '原任务' })

  const original = f.engines.get('codex2')!
  const native = [...original.sessions.values()][0]

  original.complete(native.id, 'failed')

  const queue = new PromptQueue(
    undefined,
    (snapshot) =>
      original.changed('promptQueue.updated', snapshot as unknown as Payload),
    () => !native.running,
    async (entry) => original.handle('turn.start', { ...entry }, f.phone),
  )

  queue.enqueue({
    id: 'paused',
    threadId: native.id,
    projectId: native.projectId,
    text: '保留的内容',
    attachments: [],
    status: 'error',
    error: '上次发送结果未确认',
    settings: { customInstructions: '', emailEnabled: false, emailAddress: '' },
  })

  const handle = original.handle.bind(original)

  context.mock.method(
    original,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      if (action === 'promptQueue.read') {
        return queue.snapshot(native.id)
      }

      if (action === 'promptQueue.remove' || action === 'promptQueue.retry') {
        return queue.update(
          native.id,
          String(payload.id),
          action === 'promptQueue.retry',
        )
      }

      return handle(action, payload, client)
    },
  )

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex' },
    executionRevision: 1,
  })

  const started = (await f.request('turn.start', {
    ...scope,
    text: '继续',
  })) as RemoteTurn

  assert.equal(started.status, 'inProgress')

  assert.equal(started.execution?.provider, 'codex')

  assert.equal(queue.snapshot(native.id).entries[0].status, 'error')

  const eventStart = f.events.length

  f.engines.get('codex')!.changed('promptQueue.updated', {
    threadId: [...f.engines.get('codex')!.sessions.keys()][0],
    revision: 1,
    entries: [],
    acceptedIds: [],
  })

  assert.equal(
    f.events
      .slice(eventStart)
      .some((event) => event.action === 'promptQueue.updated'),
    false,
  )

  const read = (await f.request('promptQueue.read', scope)) as RemotePromptQueue

  assert.equal(read.entries[0]?.id, 'paused')

  assert.equal(read.entries[0]?.provider, 'codex2')

  const restored = (await f.request('thread.resume', scope)) as {
    promptQueue: RemotePromptQueue
  }

  assert.equal(restored.promptQueue.entries[0]?.id, 'paused')

  const restarted = new UnifiedWorkspace(
    f.registry,
    join(f.root, 'workspace'),
    () => [...f.engines.keys()],
    (provider, _key, action, payload, client) =>
      f.engines.get(provider)!.handle(action, payload, client),
    () => {},
  )

  try {
    const reopened = (await restarted.handle(
      'codex',
      'thread.resume',
      scope,
      f.phone,
    )) as { promptQueue: RemotePromptQueue }

    assert.equal(reopened.promptQueue.entries[0]?.id, 'paused')

    assert.equal(reopened.promptQueue.entries[0]?.provider, 'codex2')
  } finally {
    restarted.close()
  }

  await assert.rejects(
    f.request('promptQueue.retry', { ...scope, id: 'paused' }),
    new RegExp('当前任务'),
  )

  assert.equal(queue.snapshot(native.id).entries[0].status, 'error')

  const removed = (await f.request('promptQueue.remove', {
    ...scope,
    id: 'paused',
  })) as RemotePromptQueue

  assert.equal(removed.entries.length, 0)

  assert.equal(queue.snapshot(native.id).entries.length, 0)

  f.engines
    .get('codex')!
    .complete([...f.engines.get('codex')!.sessions.keys()][0])

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 2,
  })

  queue.enqueue({
    id: 'retry-original',
    threadId: native.id,
    projectId: native.projectId,
    text: '原接入恢复后继续',
    attachments: [],
    status: 'error',
    error: '等待手动继续',
    settings: { customInstructions: '', emailEnabled: false, emailAddress: '' },
  })

  await f.request('promptQueue.retry', { ...scope, id: 'retry-original' })

  await new Promise<void>((resolve) => setImmediate(resolve))

  const resumed = (await f.request('thread.resume', scope)) as {
    activeTurnId: string
    thread: RemoteConversation
  }

  assert.equal(resumed.thread.sourceProvider, 'codex2')

  assert.ok(resumed.activeTurnId.endsWith('_' + native.turns.at(-1)!.id))

  await f.request('turn.interrupt', { ...scope, turnId: resumed.activeTurnId })

  assert.equal(native.turns.at(-1)!.status, 'interrupted')
})

for (const queued of [
  [{ id: 'pending', status: 'pending' }],
  [{ id: 'sending', status: 'sending' }],
  [
    { id: 'paused', status: 'error' },
    { id: 'sending', status: 'sending' },
  ],
]) {
  test(
    '普通发送不能越过未暂停或发送中的电脑队列：' + JSON.stringify(queued),
    async (context) => {
      const f = fixture(context)
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request('thread.start', {
        projectId: project.id,
      })) as RemoteConversation
      const scope = { projectId: project.id, threadId: thread.id }

      await f.request('turn.start', { ...scope, text: '原任务' })
      const engine = f.engines.get('codex')!
      const native = [...engine.sessions.keys()][0]

      engine.complete(native, 'failed')

      engine.changed('promptQueue.updated', {
        threadId: native,
        entries: queued,
      })

      await assert.rejects(
        f.request('turn.start', { ...scope, text: '继续' }),
        new RegExp('电脑队列'),
      )

      assert.equal(
        engine.calls.filter((entry) => entry.action === 'turn.start').length,
        1,
      )

      f.workspace.close()
    },
  )
}

test('运行与队列保留实际执行来源，下一轮选择仍校验修订、模型、权限和可用性', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await f.request('turn.start', { ...scope, text: '执行任务' })
  const change = {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  }

  await f.request('thread.execution', change)

  await f.request('thread.execution', {
    ...change,
    execution: { provider: 'codex' },
    executionRevision: 1,
  })

  change.executionRevision = 2
  const engine = f.engines.get('codex')!
  const native = [...engine.sessions.keys()][0]

  engine.complete(native)

  f.workspace.event('codex', 'promptQueue.updated', {
    threadId: native,
    entries: [{ id: 'pending' }],
  })

  await f.request('thread.execution', change)

  await f.request('thread.execution', {
    ...change,
    execution: { provider: 'codex' },
    executionRevision: 3,
  })

  change.executionRevision = 4

  f.workspace.event('codex', 'promptQueue.updated', {
    threadId: native,
    entries: [],
  })

  await assert.rejects(
    f.request('thread.execution', { ...change, executionRevision: 99 }),
    new RegExp('已变化'),
  )

  await assert.rejects(
    f.request('thread.execution', {
      ...change,
      execution: { provider: 'codex2', effort: 'medium' },
    }),
    new RegExp('推理档位'),
  )

  await f.request('thread.permission', { ...scope, permissionMode: 'ask' })

  await assert.rejects(
    f.request('thread.execution', {
      ...change,
      execution: { provider: 'deepseek' },
    }),
    new RegExp('不支持操作前询问'),
  )

  f.engines.get('codex2')!.fail = true

  await assert.rejects(
    f.request('thread.execution', change),
    new RegExp('离线'),
  )

  assert.equal(
    f.workspace.history.conversations.get(thread.id)?.execution.provider,
    'codex',
  )

  await assert.rejects(
    f.request('thread.read', { ...scope, projectId: 'other' }),
    new RegExp('项目不存在|不属于'),
  )
})

for (const action of ['thread.resume', 'thread.read']) {
  test(
    action + ' 恢复运行会话后活动任务与历史轮次保持一致，结束后返回空标识',
    async (context) => {
      const f = fixture(context)

      try {
        const project = (await f.request('project.add', {
          path: f.path,
          name: '项目',
        })) as RemoteProject
        const thread = (await f.request('thread.start', {
          projectId: project.id,
        })) as RemoteConversation
        const scope = { projectId: project.id, threadId: thread.id }
        const turn = (await f.request('turn.start', {
          ...scope,
          text: '执行任务',
        })) as RemoteTurn
        const restored = (await f.request(action, scope)) as {
          thread: RemoteConversation
          activeTurnId: string
        }

        assert.equal(restored.activeTurnId, turn.id)

        assert.equal(
          restored.thread.turns.find(
            (item) => item.id === restored.activeTurnId,
          )?.status,
          'inProgress',
        )

        const engine = f.engines.get('codex')!

        engine.complete([...engine.sessions.keys()][0])
        const completed = (await f.request(action, scope)) as {
          activeTurnId: string
        }

        assert.equal(
          completed.activeTurnId,
          '',
          '空活动任务标识不能添加工作区前缀',
        )
      } finally {
        f.workspace.close()
      }
    },
  )
}

for (const running of [false, true]) {
  test(`统一会话在${running ? '运行' : '空闲'}时编辑排序兼容旧任务字段，直接引导仍校验任务归属`, async (context) => {
    const f = fixture(context)

    try {
      const project = (await f.request('project.add', {
        path: f.path,
        name: '项目',
      })) as RemoteProject
      const thread = (await f.request('thread.start', {
        projectId: project.id,
      })) as RemoteConversation
      const scope = { projectId: project.id, threadId: thread.id }
      const turn = (await f.request('turn.start', {
        ...scope,
        text: '初始任务',
      })) as RemoteTurn
      const engine = f.engines.get('codex')!
      const session = [...engine.sessions.values()][0]
      const nativeTurnId = session.turns[0].id

      if (!running) {
        engine.complete(session.id)
      }
      const queue = new PromptQueue(
        join(f.root, 'prompt-queue.json'),
        (snapshot) => {
          engine.changed('promptQueue.updated', snapshot as unknown as Payload)
        },
        () => false,
        async () => {
          throw new Error('编辑和排序不能启动新任务')
        },
      )
      const original = engine.handle.bind(engine)
      let steered = 0

      context.mock.method(
        engine,
        'handle',
        async (action: string, payload: Payload, client: AgentClient) => {
          if (!action.startsWith('promptQueue.')) {
            return original(action, payload, client)
          }

          assert.equal(payload.threadId, session.id)

          if (action !== 'promptQueue.steer') {
            assert.equal('expectedTurnId' in payload, false)

            assert.equal('turnId' in payload, false)
          }
          const id = String(payload.id)

          if (action === 'promptQueue.move') {
            return queue.move(session.id, id, payload.targetId)
          }

          if (action === 'promptQueue.edit') {
            return queue.edit(
              session.id,
              id,
              String(payload.text),
              String(payload.expectedText),
            )
          }

          if (action === 'promptQueue.remove') {
            return queue.update(session.id, id, false)
          }

          if (action === 'promptQueue.steer') {
            assert.equal(payload.expectedTurnId, nativeTurnId)

            return queue.steer(session.id, id, async () => {
              steered++
            })
          }

          throw new Error('未模拟动作：' + action)
        },
      )

      for (const id of ['first', 'second']) {
        queue.enqueue({
          id,
          projectId: session.projectId,
          threadId: session.id,
          text: id,
          status: 'pending',
          error: '',
          attachments: [],
          settings: {
            customInstructions: '',
            emailEnabled: false,
            emailAddress: '',
          },
        })
      }
      const edited = (await f.request('promptQueue.edit', {
        ...scope,
        id: 'second',
        text: 'edited',
        expectedText: 'second',
        expectedTurnId: '',
      })) as RemotePromptQueue

      assert.equal(edited.entries[1].text, 'edited')

      const moved = (await f.request('promptQueue.move', {
        ...scope,
        id: 'second',
        targetId: 'first',
        expectedTurnId: '',
        turnId: '',
      })) as RemotePromptQueue

      assert.deepEqual(
        moved.entries.map((entry) => entry.id),
        ['second', 'first'],
      )

      await assert.rejects(
        f.request('promptQueue.move', {
          ...scope,
          id: 'first',
          targetId: 'obsolete',
          expectedTurnId: 'old-binding_turn',
        }),
        new RegExp('顺序已变化'),
      )

      await assert.rejects(
        f.request('promptQueue.edit', {
          ...scope,
          id: 'second',
          text: 'stale',
          expectedText: 'second',
          expectedTurnId: '',
        }),
        new RegExp('其他客户端修改'),
      )

      await assert.rejects(
        f.request('promptQueue.steer', {
          ...scope,
          id: 'second',
          expectedTurnId: 'another-binding_turn',
        }),
        new RegExp('任务不属于当前执行会话'),
      )

      await assert.rejects(
        f.request('promptQueue.steer', {
          ...scope,
          id: 'second',
          expectedTurnId: '',
        }),
        new RegExp('任务不属于当前执行会话'),
      )

      assert.equal(steered, 0)

      assert.equal(queue.snapshot(session.id).entries.length, 2)

      if (running) {
        const resumed = (await f.request('thread.resume', scope)) as {
          thread: RemoteConversation
          activeTurnId: string
        }

        assert.equal(
          resumed.activeTurnId,
          turn.id,
          '恢复后的活动任务必须和统一历史中的轮次使用同一个标识',
        )

        assert.ok(
          resumed.thread.turns.some(
            (entry) => entry.id === resumed.activeTurnId,
          ),
        )

        const result = (await f.request('promptQueue.steer', {
          ...scope,
          id: 'second',
          expectedTurnId: resumed.activeTurnId,
        })) as RemotePromptQueue

        assert.equal(steered, 1)

        assert.equal(result.entries.length, 1)
      }
      const removed = (await f.request('promptQueue.remove', {
        ...scope,
        id: 'first',
        expectedTurnId: 'another-binding_turn',
      })) as RemotePromptQueue

      assert.equal(
        removed.entries.some((entry) => entry.id === 'first'),
        false,
      )
    } finally {
      f.workspace.close()
    }
  })
}

test('归档独有目录和末尾斜杠正确导入，隐藏目录不重新出现在项目列表', async (context) => {
  const f = fixture(context)
  const engine = f.engines.get('codex2')!
  const archived = {
    id: 'archive-only',
    projectId: 'archive-project',
    name: '旧归档',
    archived: true,
    updatedAt: 1,
    turns: [],
  }

  engine.sessions.set(archived.id, archived)
  const original = engine.handle.bind(engine)

  context.mock.method(
    engine,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      if (action === 'thread.archiveList' && !engine.projects.length) {
        engine.projects.push({
          id: archived.projectId,
          name: '归档项目',
          path: f.path + '/',
          hidden: true,
        })
      }

      return original(action, payload, client)
    },
  )

  assert.deepEqual(await f.request('project.list'), [])
  const list = (await f.request('thread.archiveList')) as {
    threads: RemoteConversation[]
  }

  assert.equal(list.threads.length, 1)

  assert.equal(list.threads[0].name, archived.name)

  assert.equal(f.registry.list(true)[0].path, resolve(f.path))
  const restored = (await f.request('thread.archiveRead', {
    projectId: list.threads[0].projectId,
    threadId: list.threads[0].id,
  })) as { thread: RemoteConversation }

  assert.equal(restored.thread.readOnly, true)

  assert.equal(restored.thread.legacySource?.threadId, archived.id)

  assert.equal(
    new ProjectRegistry([], join(f.root, 'projects.json')).list().length,
    0,
  )
})

test('恢复导入的归档会话会解除来源副本的归档，保留内容、项目归属和会话标识', async (context) => {
  const f = fixture(context)
  const engine = f.engines.get('codex')!
  const native: RemoteConversation = {
    id: 'native-archive',
    projectId: 'native-project',
    name: '来自桌面的归档',
    archived: true,
    updatedAt: 1,
    turns: [{ id: 'previous-turn', status: 'completed', items: [] }],
  }

  engine.projects.push({
    id: native.projectId,
    name: '原项目',
    path: f.path,
    hidden: true,
  })

  engine.sessions.set(native.id, native)

  const { threads } = (await f.request('thread.archiveList')) as {
    threads: RemoteConversation[]
  }
  const archived = threads[0]
  const scope = { projectId: archived.projectId, threadId: archived.id }

  await assert.rejects(
    f.request('thread.unarchive', { ...scope, projectId: 'wrong-project' }),
    new RegExp('项目'),
  )

  engine.fail = true

  await assert.rejects(f.request('thread.unarchive', scope), new RegExp('离线'))

  assert.equal(
    f.workspace.history.conversations.get(archived.id)?.archived,
    true,
  )

  assert.deepEqual(f.registry.list(), [])

  engine.fail = false

  await f.request('thread.unarchive', scope)

  await f.request('thread.unarchive', scope)

  assert.equal(native.archived, false)

  assert.equal(f.registry.list()[0].id, scope.projectId)

  assert.deepEqual(await f.request('thread.archiveList'), {
    threads: [],
    nextCursor: null,
  })

  assert.equal(
    f.events.filter((event) => event.action === 'thread.unarchived').length,
    1,
  )

  const saved = new WorkspaceHistory(join(f.root, 'workspace'))

  assert.equal(saved.conversations.get(archived.id)?.archived, false)

  assert.equal(
    saved.conversations.get(archived.id)?.bindings[0].archived,
    false,
  )

  const resumed = (await f.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(resumed.thread.id, archived.id)

  assert.equal(resumed.thread.readOnly, false)

  assert.equal(resumed.thread.turns.length, 1)

  await f.request('thread.archive', scope)

  await f.request('thread.unarchive', scope)

  // CodeR 归档只改统一记录，恢复时无需重复调用已活动的原生会话。
  assert.equal(
    engine.calls.filter(({ action }) => action === 'thread.unarchive').length,
    2,
  )
})

test('归档能按首条消息生成的可见标题搜索，搜索不加载大段正文', async (context) => {
  const f = fixture(context)
  const history = f.workspace.history
  const record = history.create('project', { provider: 'codex' })

  record.archived = true

  record.turns = [
    {
      id: 'first',
      status: 'completed',
      items: [
        { id: 'q', type: 'userMessage', text: '季度报表' },
        { id: 'a', type: 'agentMessage', text: '文'.repeat(40000) },
      ],
    },
  ]

  history.save(record)
  const restored = new UnifiedWorkspace(
    f.registry,
    history.directory,
    () => [],
    async () => assert.fail('读取本地归档不应调用原生引擎'),
    () => {},
  )

  context.after(() => restored.close())
  const archived = restored.history.conversations.get(record.id)!
  const search = (query: string) =>
    restored.handle(
      'codex',
      'thread.archivePage',
      {
        page: 1,
        pageSize: 10,
        query,
      },
      f.phone,
    ) as Promise<{ threads: RemoteConversation[] }>

  assert.equal((await search('')).threads[0].name, '季度报表')

  assert.deepEqual(
    (await search('报表')).threads.map((t) => t.id),
    [record.id],
  )

  assert.deepEqual((await search('文')).threads, [])

  assert.ok(Object.getOwnPropertyDescriptor(archived, 'turns')?.get)
})

test('归档按全部标题和项目名称搜索，分页隔离活动会话并夹紧末页', async (context) => {
  const f = fixture(context)
  const engine = f.engines.get('codex')!
  const project = {
    id: 'archives',
    name: 'Beta 项目',
    path: f.path,
    hidden: true,
  }

  engine.projects.push(project)

  for (let index = 0; index < 36; index++) {
    engine.sessions.set(String(index), {
      id: String(index),
      projectId: project.id,
      name: index === 0 || index === 35 ? '目标 ' + index : '历史 ' + index,
      updatedAt: index,
      archived: index < 35,
      turns: [],
    })
  }

  const list = (payload: Record<string, unknown>) =>
    f.request('thread.archivePage', {
      page: 1,
      pageSize: 15,
      query: '',
      ...payload,
    }) as Promise<{
      threads: (RemoteConversation & { projectName: string })[]
      page: number
      pageCount: number
    }>
  const first = await list({})

  assert.equal(first.pageCount, 3)

  assert.equal(first.threads.length, 15)

  assert.equal(first.threads[0].name, '历史 34')
  const found = await list({ query: ' 目标 ', page: 3 })

  assert.equal(found.page, 1)

  assert.equal(found.pageCount, 1)

  assert.deepEqual(
    found.threads.map(({ name }) => name),
    ['目标 0'],
  )

  assert.equal(found.threads[0].projectName, project.name)
  const final = await list({ query: 'BETA', page: 3 })

  assert.equal(final.page, 3)

  assert.equal(final.threads.length, 5)

  await assert.rejects(list({ pageSize: 0 }), new RegExp('分页参数无效'))
})

test('原生会话创建响应未返回时刷新目录不会重复导入成另一条聊天', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const engine = f.engines.get('codex')!
  const original = engine.handle.bind(engine)
  let created!: () => void
  let release!: () => void
  const ready = new Promise<void>((done) => {
    created = done
  })
  const gate = new Promise<void>((done) => {
    release = done
  })

  context.mock.method(
    engine,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      const result = await original(action, payload, client)

      if (action === 'thread.start') {
        created()

        await gate
      }

      return result
    },
  )
  const start = f.request('turn.start', {
    projectId: project.id,
    threadId: thread.id,
    text: '开始任务',
  })

  await ready

  const nativeProject = engine.projects[0]

  engine.sessions.set('other-history', {
    id: 'other-history',
    projectId: nativeProject.id,
    name: '已有历史',
    updatedAt: 0,
    turns: [],
  })

  try {
    await f.request('project.list', { forceReload: true })

    assert.equal(f.workspace.history.conversations.size, 1)
  } finally {
    release()

    await start
  }

  assert.equal(f.workspace.history.conversations.size, 2)

  assert.ok(f.workspace.history.find('codex', 'other-history'))
})

test('未登录目标允许在当前聊天中进入登录流程，各接入最近的模型档位独立恢复', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const engine = f.engines.get('codex2')!

  engine.authenticationRequired = true
  const pending = (await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })) as RemoteConversation

  assert.equal(pending.execution?.provider, 'codex2')

  assert.equal(pending.execution?.model, undefined)

  assert.equal(
    engine.calls.some((call) => call.action === 'model.list'),
    false,
  )

  engine.authenticationRequired = false

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2', effort: 'low' },
    executionRevision: 1,
  })

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex', effort: 'high', fast: true },
    executionRevision: 2,
  })
  const returned = (await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 3,
  })) as RemoteConversation

  assert.equal(returned.execution?.effort, 'low')

  assert.equal(returned.execution?.fast, false)
})

test('旧 Codex 列表缺失权限字段时，从完整历史恢复询问权限，下一轮不会降级为完全访问', async (context) => {
  const f = fixture(context)
  const engine = f.engines.get('codex')!

  engine.projects.push({ id: 'legacy-project', name: '旧项目', path: f.path })

  engine.sessions.set('legacy-ask', {
    id: 'legacy-ask',
    projectId: 'legacy-project',
    name: '旧询问会话',
    permissionMode: 'ask',
    updatedAt: 1,
    turns: [],
  })
  const original = engine.handle.bind(engine)

  context.mock.method(
    engine,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      const result = await original(action, payload, client)

      if (action === 'thread.list') {
        return {
          ...(result as object),
          threads: [
            {
              id: 'legacy-ask',
              projectId: 'legacy-project',
              name: '旧询问会话',
              updatedAt: 1,
              turns: [],
            },
          ],
        }
      }

      return result
    },
  )
  const projects = (await f.request('project.list')) as RemoteProject[]
  const list = (await f.request('thread.list', {
    projectId: projects[0].id,
  })) as { threads: RemoteConversation[] }
  const scope = { projectId: projects[0].id, threadId: list.threads[0].id }
  const opened = (await f.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(opened.thread.permissionMode, 'ask')

  await f.request('turn.start', { ...scope, text: '继续工作' })

  assert.equal(engine.sessions.get('legacy-ask')?.permissionMode, 'ask')

  assert.equal(
    engine.calls.filter((entry) => entry.action === 'thread.permission').at(-1)
      ?.payload.permissionMode,
    'ask',
  )
})

test('电脑队列的轮次记录实际提交的模型与推理档位，不冒用聊天的默认模型', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation

  await f.request('turn.start', {
    projectId: project.id,
    threadId: thread.id,
    text: '第一轮',
    model: 'codex-model',
  })
  const engine = f.engines.get('codex')!
  const native = [...engine.sessions.values()][0]

  engine.complete(native.id)

  f.workspace.event('codex', 'promptQueue.updated', {
    threadId: native.id,
    revision: 1,
    entries: [
      {
        id: 'queued',
        status: 'sending',
        model: 'alternate-model',
        effort: 'low',
        fast: false,
      },
    ],
    acceptedIds: [],
  })

  await engine.handle(
    'turn.start',
    {
      projectId: native.projectId,
      threadId: native.id,
      text: '队列任务',
      model: 'alternate-model',
      effort: 'low',
    },
    f.phone,
  )
  const execution = f.workspace.history.conversations
    .get(thread.id)
    ?.turns.at(-1)?.execution

  assert.equal(execution?.model, 'alternate-model')

  assert.equal(execution?.effort, 'low')

  assert.equal(execution?.provider, 'codex')

  engine.complete(native.id)
})

test('小R上传的 PDF 随项目任务派发，保留原附件并把结论回传到聊天', async (context) => {
  const f = fixture(context)
  const library = new PromptLibrary(join(f.root, 'prompts.json'))
  const team = new AssistantTeam(
    f.workspace,
    library,
    () => {},
    () => true,
  )
  const name = '测试报告.pdf'
  const goal = '分析上传的报告并得出结论'
  const bytes = Buffer.from(
    '%PDF-1.7\n% synthetic attachment for transfer\n%%EOF',
  )
  const source = {
    projectId: assistantAttachmentScope,
    name,
    mime: 'application/pdf',
    size: bytes.length,
  }
  const { id } = (await f.request('attachment.begin', source)) as { id: string }

  await f.request('attachment.chunk', {
    projectId: source.projectId,
    id,
    offset: 0,
    data: bytes.toString('base64'),
  })

  await f.request('attachment.finish', { projectId: source.projectId, id })

  const assistant = new PersonalAssistant(
    join(f.root, 'assistant.json'),
    {
      list: () => [{ id: 'test', label: 'test' }],
      complete: async (_id, prompt, input) => {
        const plan = JSON.parse(input)

        assert.match(prompt, new RegExp('workspaceAttachments'))

        assert.deepEqual(
          {
            files: plan.workspaceAttachments,
            documents: plan.documents,
            attachments: plan.attachments,
          },
          { files: [name], documents: [], attachments: [{ name, kind: 'file' }] },
        )

        return JSON.stringify({
          feature: {
            id: 'project.task',
            args: {
              agent: library.agents().library.categories[0].name,
              project: assistantWorkProject.id,
              goal,
              task: '只读分析收到的 PDF',
              acceptance: '根据附件内容交付结论',
              showTaskCard: false,
              confirm: false,
            },
          },
        })
      },
    },
    () => {},
    undefined,
    undefined,
    undefined,
    team,
    f.workspace.attachments,
  )

  context.after(() => assistant.close())
  const target = randomUUID()
  const files = f.workspace.attachments.resolve(f.phone, source.projectId, [id])

  assistant.apply(
    {
      kind: 'send',
      text: goal,
      attachmentIds: [id],
      session: 'session01',
      requestId: target,
      revision: assistant.state().revision,
      workspace: { version: newProjectTaskVersion, context: 'context01' },
      fallback: { id: 'test', effort: '' },
    },
    'codex',
    undefined,
    undefined,
    files,
  )

  await settle()
  const planned = assistant.state().turns.at(-1)!

  assert.equal(planned.error, undefined)

  assert.equal(planned.feature?.call.id, 'project.task')

  assert.equal(planned.feature?.status, 'pending')
  const engine = f.engines.get('codex')!
  const dispatched = new EventEmitter()
  const workspaceEvent = engine.changed

  engine.changed = (action, payload) => {
    workspaceEvent(action, payload)

    dispatched.emit(action)
  }
  const started = once(dispatched, 'turn.started', {
    signal: AbortSignal.timeout(3000),
  })

  assistant.apply(
    {
      kind: 'feature',
      status: 'running',
      target,
      context: 'context01',
      projectId: assistantWorkProject.id,
      automatic: true,
      requestId: randomUUID(),
      revision: assistant.state().revision,
    },
    'codex',
  )

  await started

  await settle()
  const [native] = engine.sessions.values()
  const [turn] = native.turns
  const [attachment] = turn.items[0].attachments!

  assert.equal(attachment.name, name)

  assert.deepEqual(
    Buffer.from(engine.files.get(attachment.id)!.data, 'base64'),
    bytes,
  )

  assert.equal(
    engine.calls.filter(({ action }) => action === 'turn.start').length,
    1,
  )

  assert.equal(assistant.state().turns.at(-1)?.feature?.status, 'running')

  const conclusion = '测试报告的分析结论'

  engine.complete(native.id, 'completed', conclusion)
  const receipt = f.events.find(({ action }) => action === 'turn.completed')!

  team.event(receipt.action, receipt.payload, receipt.threadId)

  await settle()
  const completed = assistant.state().turns.at(-1)!

  assert.equal(completed.feature?.status, 'completed')

  assert.ok(completed.reply?.includes(conclusion))

  assert.equal(completed.attachments?.[0].id, id)

  const original = (await f.request('attachment.read', {
    projectId: source.projectId,
    id,
    offset: 0,
  })) as { data: string }

  assert.deepEqual(Buffer.from(original.data, 'base64'), bytes)
})

for (const provider of ['codex', 'codex2', 'deepseek', 'deepseek'] as const) {
  test(`${provider} 统一附件保留上传来源，切换、重启与接入离线后仍能读取并校验项目`, async (context) => {
    const f = fixture(context)
    const project = (await f.request('project.add', {
      path: f.path,
      name: '项目',
    })) as RemoteProject
    const thread = (await f.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }
    const begin = (await f.request('attachment.begin', {
      projectId: project.id,
      name: 'note.txt',
      mime: 'text/plain',
      size: 5,
    })) as { id: string }

    await f.request('attachment.chunk', {
      projectId: project.id,
      id: begin.id,
      offset: 0,
      data: Buffer.from('hello').toString('base64'),
    })

    await f.request('attachment.finish', {
      projectId: project.id,
      id: begin.id,
    })

    await f.request('thread.execution', {
      ...scope,
      execution: { provider },
      executionRevision: 0,
    })
    const turn = (await f.request('turn.start', {
      ...scope,
      text: provider === 'codex' ? '' : '读取附件',
      attachmentIds: [begin.id],
    })) as RemoteTurn
    const attachment = turn.items[0].attachments![0]

    assert.equal(
      f.workspace.history.conversations.get(thread.id)!.name,
      provider === 'codex' ? 'note.txt' : '读取附件',
    )

    const engine = f.engines.get(provider)!

    engine.complete([...engine.sessions.keys()][0])

    await f.request('thread.execution', {
      ...scope,
      execution: { provider: provider === 'codex' ? 'codex2' : 'codex' },
      executionRevision: 1,
    })
    const read = (await f.request('attachment.read', {
      projectId: project.id,
      id: attachment.id,
      offset: 0,
    })) as { data: string }

    assert.equal(Buffer.from(read.data, 'base64').toString(), 'hello')

    assert.notEqual(attachment.id, begin.id)

    assert.equal(attachment.sourceId, begin.id)

    const binding = f.workspace.history.conversations.get(thread.id)!
      .bindings[0]
    const history = new WorkspaceHistory(join(f.root, 'workspace'))
    const nativeId = [...engine.files.keys()][0]
    const restored = history.resource(project.id, binding, {
      ...attachment,
      id: nativeId,
    })

    assert.equal(restored.sourceId, begin.id)

    assert.equal(restored.id, attachment.id)

    assert.throws(
      () => history.resourceSource('another-project', attachment.id),
      new RegExp('不属于当前项目'),
    )

    assert.equal(
      history.resource(project.id, binding, {
        ...attachment,
        id: 'unregistered-native',
        sourceId: 'untrusted',
      }).sourceId,
      undefined,
    )

    await f.workspace.prepareProviderChange(provider)

    engine.fail = true
    const cached = (await f.request('attachment.read', {
      projectId: project.id,
      id: attachment.id,
      offset: 0,
    })) as { data: string }

    assert.equal(Buffer.from(cached.data, 'base64').toString(), 'hello')

    assert.equal(
      new WorkspaceHistory(join(f.root, 'workspace')).resourceSource(
        project.id,
        attachment.id,
      )?.sourceId,
      begin.id,
    )
  })
}

test('全部内置及自定义接入切换后收到历史，同接入更换模型复用原生上下文', async (context) => {
  const f = fixture(context, true, true)

  for (const provider of [
    'codex3',
    'grok',
    'api-' + 'a'.repeat(32),
  ] as CliProvider[]) {
    const engine = new Engine(provider)

    engine.changed = (action, payload) => {
      f.workspace.event(provider, action, payload)
    }

    f.engines.set(provider, engine)
  }
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  let revision = 0
  const providers = [...f.engines.keys(), 'codex'] as CliProvider[]

  for (const [index, provider] of providers.entries()) {
    const engine = f.engines.get(provider)!
    const model = provider + '-alternative'

    engine.models.push({ ...engine.models[0], id: model, isDefault: false })

    await f.request('thread.execution', {
      ...scope,
      execution: { provider, model: engine.models[0].id },
      executionRevision: revision++,
    })

    await f.request('turn.start', { ...scope, text: '约束' + index })
    const native = [...engine.sessions.values()].at(-1)!
    const received = engine.calls
      .filter((entry) => entry.action === 'turn.start')
      .at(-1)!
    const settings = received.payload.settings as { workspaceContext?: string }

    for (let previous = 0; previous < index; previous++) {
      assert.ok(settings.workspaceContext?.includes('约束' + previous))
    }

    engine.complete(native.id)

    await f.request('thread.execution', {
      ...scope,
      execution: { provider, model },
      executionRevision: revision++,
    })

    await f.request('turn.start', { ...scope, text: '继续处理' + index })
    const continued = engine.calls
      .filter((entry) => entry.action === 'turn.start')
      .at(-1)!

    assert.equal(continued.payload.threadId, native.id)

    assert.equal(continued.payload.model, model)

    assert.equal(native.turns.length, 2)

    assert.equal(native.turns[0].items[0].text, '约束' + index)

    engine.complete(native.id)
  }
})

test('接力快照保存失败时不启动目标会话，修复存储后可重试', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await f.request('turn.start', { ...scope, text: '必须保存的约束' })
  const codex = f.engines.get('codex')!

  codex.complete([...codex.sessions.keys()][0])

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })
  const contextPath = join(f.root, 'workspace', 'context')

  writeFileSync(contextPath, '模拟目录不可写')

  await assert.rejects(
    f.request('turn.start', { ...scope, text: '继续' }),
    new RegExp('EEXIST|ENOTDIR'),
  )
  const codex2 = f.engines.get('codex2')!

  assert.equal(codex2.sessions.size, 0)

  assert.equal(
    codex2.calls.some((entry) => entry.action === 'turn.start'),
    false,
  )

  assert.equal(
    f.workspace.history.conversations.get(thread.id)!.bindings.length,
    1,
  )

  rmSync(contextPath)

  await f.request('turn.start', { ...scope, text: '继续' })

  assert.equal(codex2.sessions.size, 1)

  assert.match(
    JSON.stringify(
      codex2.calls.find((entry) => entry.action === 'turn.start')!.payload
        .settings,
    ),
    new RegExp('必须保存的约束'),
  )
})

test('短会话接力完整保留中间约束、长消息末尾和工具结果', () => {
  const thread: RemoteConversation = {
    id: 'thread',
    projectId: 'project',
    name: '任务',
    updatedAt: 0,
    turns: Array.from({ length: 10 }, (_, index) => ({
      id: String(index),
      status: 'completed',
      items: [
        {
          id: 'u' + index,
          type: 'userMessage',
          text:
            index === 1
              ? '原文'.repeat(1800) + '必须保留的末尾约束'
              : '继续处理',
        },
        { id: 'a' + index, type: 'agentMessage', text: '已完成' },
        { id: 't' + index, type: 'commandExecution', text: '测试结果' + index },
      ],
    })),
  }
  const handoff = workspaceHandoff(thread)

  assert.ok(handoff.includes(thread.turns[1].items[0].text))

  for (const turn of thread.turns) {
    assert.ok(handoff.includes(turn.items[2].text))
  }

  assert.ok(handoff.length < 14000)
})

test('长会话跨接入保存完整接力文件，早期记录及工具结果不受展示和摘录上限影响', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: '项目',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }
  const record = f.workspace.history.conversations.get(thread.id)!

  record.turns = Array.from({ length: 100 }, (_, index) => ({
    id: String(index),
    status: index === 50 ? 'failed' : 'completed',
    error: index === 50 ? '中间轮次测试失败' : undefined,
    items: [
      { id: 'u' + index, type: 'userMessage', text: '第' + index + '轮约束' },
      {
        id: 'a' + index,
        type: 'agentMessage',
        text: '完整结果'.repeat(1000) + '第' + index + '轮结论',
      },
      {
        id: 't' + index,
        type: 'commandExecution',
        text: '完整工具输出' + index,
      },
    ],
  }))

  f.workspace.history.save(record)

  const expected = structuredClone(record.turns)

  await f.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })

  await f.request('turn.start', { ...scope, text: '继续检查' })
  const binding = record.bindings.at(-1)!
  const path = join(f.root, 'workspace', 'context', binding.key + '.json')
  const full = JSON.parse(readFileSync(path, 'utf8')) as RemoteConversation

  assert.deepEqual(full.turns, JSON.parse(JSON.stringify(expected)))

  assert.equal(full.id, thread.id)

  assert.equal('bindings' in full, false)

  assert.equal('selections' in full, false)

  assert.ok(binding.handoff.includes(JSON.stringify(path)))

  assert.ok(binding.handoff.length < 16000)

  const restored = new WorkspaceHistory(join(f.root, 'workspace'))

  assert.equal(
    restored.conversations.get(thread.id)!.bindings[0].handoff,
    binding.handoff,
  )

  assert.equal(JSON.parse(readFileSync(path, 'utf8')).turns.length, 100)
})

test('接力摘录有长度上限，同时保留最初目标、近期结果和失败状态', () => {
  const thread: RemoteConversation = {
    id: 'thread',
    projectId: 'project',
    name: '任务',
    updatedAt: 0,
    turns: Array.from({ length: 100 }, (_, index) => ({
      id: String(index),
      status: index === 99 ? 'failed' : 'completed',
      error: index === 99 ? '最后测试失败' : undefined,
      items: [
        {
          id: 'u' + index,
          type: 'userMessage',
          text: index === 0 ? '实现用户登录' : '继续处理',
        },
        { id: 'a' + index, type: 'agentMessage', text: '回复'.repeat(10000) },
      ],
    })),
  }
  const handoff = workspaceHandoff(thread)

  assert.ok(handoff.length < 14000)

  assert.match(handoff, new RegExp('实现用户登录'))

  assert.match(handoff, new RegExp('最后测试失败'))
})

test('接力资料与用户提示词独立校验，原生队列重放不超出用户设置限制', () => {
  const settings = userSettings({
    customInstructions: '用户指令'.repeat(1800),
    workspaceContext: '接力资料'.repeat(7000),
  })

  assert.equal(effectiveInstructions(settings).length, 35202)

  assert.deepEqual(userSettings(settings), settings)

  assert.throws(
    () => userSettings({ customInstructions: 'x'.repeat(16001) }),
    new RegExp('16000'),
  )

  assert.throws(
    () => userSettings({ workspaceContext: 'x'.repeat(32001) }),
    new RegExp('接力资料'),
  )
})

for (const { type, longHistory } of (['deepseek'] as const).flatMap((type) =>
  [false, true].map((longHistory) => ({ type, longHistory })),
)) {
  test(
    type +
      (longHistory ? ' 长会话' : ' 短会话') +
      '真实 API 子进程接入统一聊天、切回后保留完整历史且可归档',
    { timeout: 30000 },
    async (context) => {
      const root = directory(context)
      const path = join(root, 'project')

      mkdirSync(path)
      const store = new ApiConnectionStore(join(root, 'api-connections.json'))
      const saved = store.save({
        revision: 0,
        name: type,
        type,
        model: type + '-model',
        baseUrl: 'https://example.com',
        apiKey: 'fixture-never-real',
      })
      const environment = {
        ...process.env,
        CODER_CONFIG_DIR: root,
        CODEX2_BIN: fileURLToPath(
          new URL('./fixtures/codex2-cli.mjs', import.meta.url),
        ),
        GROK_BIN: fileURLToPath(
          new URL('./fixtures/grok-cli.mjs', import.meta.url),
        ),
        DEEPCODE_BIN: fileURLToPath(
          new URL('./fixtures/deepcode-cli.mjs', import.meta.url),
        ),
        DEEPCODE_TEST_LOG: join(root, 'deepseek.log'),
        GROK_TEST_LOG: join(root, 'grok.log'),
        CODEX2_FIXTURE_LOG: join(root, 'codex2.log'),
        DEEPCODE_TEST_PROMPT_LOG: join(root, 'deepcode.log'),
      }
      const api = new ApiConnections(environment, 'fixture-token', 8787, store)
      const localEngine = new Engine('codex')
      const gateway = new ProviderGateway(
        0,
        'fixture-token',
        'codex',
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        api,
      )
      const local = (message: RemoteMessage, client: AgentClient) =>
        localEngine.handle(
          message.action,
          (message.payload || {}) as Payload,
          client,
        )

      localEngine.changed = (action, payload) =>
        gateway.broadcast(action, payload, String(payload.threadId))

      gateway.enableWorkspace(
        new ProjectRegistry([], join(root, 'projects.json')),
        join(root, 'workspace'),
        local,
      )

      gateway.listen((message, client) =>
        gateway.handle(message, client, local),
      )

      await gateway.ready()
      const remote = new RemoteCliConnection(
        'ws://127.0.0.1:' + gateway.port,
        'fixture-token',
        'codex',
      )

      try {
        await remote.open()
        const project = (await remote.request('project.add', {
          path,
          name: '统一项目',
        })) as RemoteProject
        const thread = (await remote.request('thread.start', {
          projectId: project.id,
        })) as RemoteConversation
        const scope = { projectId: project.id, threadId: thread.id }

        const sourceText =
          '最初需求'.repeat(longHistory ? 10000 : 1800) +
          '保留消息末尾的业务约束'

        await remote.request('turn.start', {
          ...scope,
          text: sourceText,
        })

        localEngine.complete([...localEngine.sessions.keys()][0])
        const source = await api.ensure(saved.id)
        const native = new RemoteCliConnection(source, 'fixture-token', type)

        try {
          await native.open()
          const deadline = Date.now() + 10000
          let status = (await native.request('device.status', {})) as {
            online: boolean
          }

          while (!status.online && Date.now() < deadline) {
            await new Promise<void>((done) => setTimeout(done, 30))

            status = (await native.request(
              'device.status',
              {},
            )) as typeof status
          }

          assert.equal(status.online, true)
        } finally {
          native.close()
        }

        await remote.request('thread.execution', {
          ...scope,
          execution: { provider: saved.id },
          executionRevision: 0,
        })

        const upload = (await remote.request('attachment.begin', {
          projectId: project.id,
          name: 'note.txt',
          mime: 'text/plain',
          size: 5,
        })) as { id: string }

        await remote.request('attachment.chunk', {
          projectId: project.id,
          id: upload.id,
          offset: 0,
          data: Buffer.from('hello').toString('base64'),
        })

        await remote.request('attachment.finish', {
          projectId: project.id,
          id: upload.id,
        })

        await remote.request('turn.start', {
          ...scope,
          text: 'hello',
          attachmentIds: [upload.id],
          settings: { customInstructions: '指令'.repeat(3500) },
        })
        const deadline = Date.now() + 10000
        let snapshot = (await remote.request('thread.resume', scope)) as {
          thread: RemoteConversation
        }

        while (snapshot.thread.running && Date.now() < deadline) {
          await new Promise<void>((done) => setTimeout(done, 30))

          snapshot = (await remote.request(
            'thread.resume',
            scope,
          )) as typeof snapshot
        }

        assert.equal(snapshot.thread.running, false)

        const instructions = '指令'.repeat(3500)
        let received: string

        {
          received = (
            JSON.parse(
              readFileSync(join(root, 'deepcode.log'), 'utf8').trim(),
            ) as { prompt: string }
          ).prompt
        }

        assert.ok(
          received.includes(instructions),
          '完整通用提示词必须到达实际 CLI 输入',
        )

        if (process.platform === 'win32') {
          assert.match(received, new RegExp('coder_computer'))
        }

        if (longHistory) {
          const record = new WorkspaceHistory(
            join(root, 'workspace'),
          ).conversations.get(thread.id)!
          const contextPath = join(
            root,
            'workspace',
            'context',
            record.bindings.at(-1)!.key + '.json',
          )

          assert.ok(
            received.includes(JSON.stringify(contextPath)),
            '完整历史入口必须到达实际 CLI 输入',
          )

          const full = JSON.parse(
            readFileSync(contextPath, 'utf8'),
          ) as RemoteConversation

          assert.equal(full.turns[0].items[0].text, sourceText)
        } else {
          assert.ok(
            received.includes(sourceText),
            '完整历史原文与通用提示词必须同时到达实际 CLI 输入',
          )
        }

        const inputs = snapshot.thread.turns
          .at(-1)!
          .items.filter((item) => item.type === 'userMessage')

        assert.equal(inputs.length, 1)

        assert.equal(inputs[0].attachments?.[0].sourceId, upload.id)

        assert.equal(snapshot.thread.readOnly, false)

        assert.equal(snapshot.thread.turns[0].status, 'completed')

        assert.equal(
          snapshot.thread.turns.at(-1)?.execution?.provider,
          saved.id,
        )

        await remote.request('api.remove', {
          id: saved.id,
          revision: store.list().revision,
        })

        const fallback = (await remote.request('device.status', {})) as {
          cliProvider: string
        }

        assert.equal(fallback.cliProvider, 'codex')

        const returned = (await remote.request(
          'thread.resume',
          scope,
        )) as typeof snapshot

        assert.equal(returned.thread.turns.length, 1)

        assert.equal(
          new WorkspaceHistory(join(root, 'workspace')).conversations.get(
            thread.id,
          )?.turns.length,
          2,
        )

        assert.equal(returned.thread.execution?.provider, 'codex')

        assert.equal(returned.thread.executionError, undefined)

        await remote.request('thread.archive', scope)
        const archived = (await remote.request(
          'thread.archiveRead',
          scope,
        )) as typeof snapshot

        assert.equal(archived.thread.turns[0].status, 'completed')

        const preserved = (await remote.request(
          'thread.archiveRead',
          scope,
        )) as typeof snapshot

        assert.equal(preserved.thread.turns.length, 1)

        assert.equal(preserved.thread.id, thread.id)
      } finally {
        remote.close()

        gateway.close()

        await api.waitForExit()
      }
    },
  )
}

test('真实 WebSocket 下同一聊天切换，额度随接入变化，另一手机与断线不影响事件持久化', async (context) => {
  const root = directory(context)
  const path = join(root, 'project')

  mkdirSync(path)
  const registry = new ProjectRegistry([], join(root, 'projects.json'))
  const codex = new Engine('codex')
  const codex2 = new Engine('codex2')
  const upstream = new AgentGateway(0, 'test-token')

  let resetPayload: unknown

  upstream.listen((message, client) => {
    if (message.action === 'usage.reset') {
      resetPayload = message.payload

      return { outcome: 'reset' }
    }

    return codex2.handle(
      message.action,
      (message.payload || {}) as Payload,
      client,
    )
  })

  await upstream.ready()
  const gateway = new ProviderGateway(0, 'test-token', 'codex', {
    codex2: 'ws://127.0.0.1:' + upstream.port,
  })
  const local = (message: RemoteMessage, client: AgentClient) =>
    codex.handle(message.action, (message.payload || {}) as Payload, client)

  gateway.enableWorkspace(registry, join(root, 'workspace'), local)

  gateway.listen((message, client) => gateway.handle(message, client, local))

  codex.changed = (action, payload) =>
    gateway.broadcast(action, payload, String(payload.threadId))

  codex2.changed = (action, payload) => {
    if (action === 'turn.started' || action === 'turn.completed') {
      const native = codex2.sessions.get(String(payload.threadId))!
      const turn = payload.turn as RemoteTurn

      upstream.broadcast('thread.status', {
        threadId: native.id,
        projectId: native.projectId,
        turnId: turn.id,
        status: turn.status,
        running: action === 'turn.started',
      })
    }

    upstream.broadcast(action, payload, String(payload.threadId))
  }

  await gateway.ready()

  context.after(() => {
    gateway.close()

    upstream.close()
  })

  /** 建立真实手机连接，按 requestId 匹配响应。 */
  async function phone() {
    const socket = new WebSocket('ws://127.0.0.1:' + gateway.port)
    const pending = new Map<
      string,
      { resolve: (value: unknown) => void; reject: (cause: Error) => void }
    >()
    const events: RemoteMessage[] = []

    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as RemoteMessage

      if (message.type === 'event') {
        events.push(message)
      } else {
        const request = pending.get(message.requestId!)!

        pending.delete(message.requestId!)

        if (message.error) {
          request.reject(new Error(message.error.message))
        } else {
          request.resolve(message.payload)
        }
      }
    })

    await once(socket, 'open')

    context.after(() => socket.terminate())

    /** 发送业务请求，明确超时后不重发。
     * @param action 协议动作。
     * @param payload 业务参数。
     */
    async function request(action: string, payload: Payload = {}) {
      const id = randomUUID()
      const timeout = setTimeout(() => {
        pending.get(id)?.reject(new Error('测试请求超时'))
      }, 5000)

      try {
        return await new Promise<unknown>((resolve, reject) => {
          pending.set(id, { resolve, reject })

          socket.send(
            JSON.stringify({
              version: 1,
              type: 'request',
              requestId: id,
              action,
              payload,
            }),
          )
        })
      } finally {
        clearTimeout(timeout)
      }
    }

    await request('device.auth', { token: 'test-token' })

    return { socket, request, events }
  }
  const first = await phone()
  const second = await phone()
  const selectedUsage = (await first.request('usage.readProvider', {
    provider: 'codex2',
  })) as { buckets: { id: string }[] }

  assert.equal(selectedUsage.buckets[0].id, 'codex2')
  const regularUsage = (await first.request('usage.read')) as typeof selectedUsage

  assert.equal(regularUsage.buckets[0].id, 'codex')

  await assert.rejects(
    first.request('usage.readProvider', { provider: 'codex3' }),
    new RegExp('请选择当前入口支持的接入'),
  )

  assert.deepEqual(
    await first.request('usage.resetProvider', {
      provider: 'codex2',
      idempotencyKey: 'assistant-reset-fixture',
      creditId: 'credit-fixture',
    }),
    { outcome: 'reset' },
  )

  assert.deepEqual(resetPayload, {
    idempotencyKey: 'assistant-reset-fixture',
    creditId: 'credit-fixture',
  })

  const project = (await first.request('project.add', {
    path,
    name: '项目',
  })) as RemoteProject

  codex2.projects.push(project)

  const thread = (await first.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await second.request('thread.resume', scope)

  await first.request('thread.execution', {
    ...scope,
    execution: { provider: 'codex2' },
    executionRevision: 0,
  })
  const usage = (await second.request('usage.read')) as {
    buckets: { id: string }[]
  }

  assert.equal(usage.buckets[0].id, 'codex2')

  // 状态查询会为同一个手机另外建立一个 Codex2 连接。
  await first.request('device.status')

  await first.request('turn.start', { ...scope, text: '执行任务' })

  await first.request('device.status')
  const projects = (await first.request('project.list', {
    sidebar: true,
  })) as RemoteProject[]
  const running = first.events
    .filter(({ action }) => action === 'thread.status')
    .map(({ payload }) => payload as Payload)
    .filter(({ running }) => running === true)

  assert.ok(running.every(({ projectId }) => projectId === project.id))

  assert.deepEqual([...new Set(running.map(({ threadId }) => threadId))], [
    thread.id,
  ])

  assert.deepEqual(
    projects.find(({ id }) => id === project.id)?.runningThreadIds,
    [thread.id],
  )

  first.socket.terminate()

  codex2.complete([...codex2.sessions.keys()][0])

  await new Promise<void>((done) => setTimeout(done, 80))
  const restored = (await second.request('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(restored.thread.turns[0].status, 'completed')

  assert.equal(restored.thread.execution?.provider, 'codex2')

  assert.ok(
    second.events.some(
      (event) =>
        event.action === 'turn.completed' &&
        (event.payload as { threadId: string }).threadId === thread.id,
    ),
  )

  assert.ok(
    second.events.some(
      ({ action, payload }) =>
        action === 'thread.status' &&
        (payload as Payload).threadId === thread.id &&
        (payload as Payload).running === false,
    ),
  )

  const settledProjects = (await second.request('project.list', {
    sidebar: true,
  })) as RemoteProject[]

  assert.deepEqual(
    settledProjects.find(({ id }) => id === project.id)?.runningThreadIds,
    [],
  )

  assert.equal(
    new WorkspaceHistory(join(root, 'workspace')).conversations.get(thread.id)
      ?.turns[0].status,
    'completed',
  )
})

test('新建项目会话只向客户端公布统一会话的运行状态', async (context) => {
  const gateway = new ProviderGateway(0, 'fixture-token', 'codex', {})

  context.after(() => gateway.close())
  const root = directory(context)
  const path = join(root, 'project')

  mkdirSync(path)
  const engine = new Engine('codex')
  const registry = new ProjectRegistry([], join(root, 'projects.json'))
  const project = registry.add(path, '项目')

  engine.projects.push(project)

  engine.changed = (action, payload) =>
    gateway.broadcast(action, payload, String(payload.threadId))
  const local = async (message: RemoteMessage, client: AgentClient) => {
    const result = await engine.handle(
      message.action,
      (message.payload || {}) as Payload,
      client,
    )

    if (message.action === 'thread.start') {
      gateway.broadcast('thread.status', {
        threadId: (result as RemoteConversation).id,
        projectId: project.id,
        running: true,
        status: 'active',
      })
    }

    return result
  }

  gateway.enableWorkspace(registry, join(root, 'workspace'), local)

  gateway.listen((message, client) => gateway.handle(message, client, local))

  await gateway.ready()
  const remote = new RemoteCliConnection(
    'ws://127.0.0.1:' + gateway.port,
    'fixture-token',
    'codex',
  )

  context.after(() => remote.close())
  const statuses: Payload[] = []

  remote.on('event', (event: RemoteMessage) => {
    if (event.action === 'thread.status') {
      statuses.push(event.payload as Payload)
    }
  })

  await remote.open()
  const ids: string[] = []

  for (const task of ['第一项任务', '第二项任务']) {
    const thread = (await remote.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation

    ids.push(thread.id)

    await remote.request('turn.start', {
      projectId: project.id,
      threadId: thread.id,
      text: task,
    })

    const native = [...engine.sessions.values()].at(-1)!

    gateway.broadcast('thread.status', {
      threadId: native.id,
      projectId: native.projectId,
      running: true,
      status: 'active',
    })
  }

  /** 从客户端请求项目列表，核对正在运行的会话。 */
  async function runningIds() {
    const projects = (await remote.request('project.list', {
      sidebar: true,
    })) as RemoteProject[]

    return projects.find(({ id }) => id === project.id)?.runningThreadIds
  }

  assert.deepEqual(await runningIds(), ids)

  assert.deepEqual(
    [
      ...new Set(
        statuses.filter(({ running }) => running).map(({ threadId }) => threadId),
      ),
    ],
    ids,
  )

  for (const threadId of ids) {
    const { thread } = (await remote.request('thread.read', {
      projectId: project.id,
      threadId,
    })) as { thread: RemoteConversation }

    assert.equal(thread.id, threadId)
  }

  engine.complete([...engine.sessions.keys()][0])

  assert.deepEqual(await runningIds(), [ids[1]])
})

test('待发送消息转入同项目的新会话，保留原会话任务，重试只接收一次', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: 'project',
  })) as RemoteProject
  const source = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: source.id }

  await f.request('turn.start', { ...scope, text: '原任务' })
  const engine = f.engines.get('codex')!
  const original = engine.handle.bind(engine)
  const sourceId = [...engine.sessions.keys()][0]
  let signalTargetReached!: () => void
  let releaseTarget!: () => void
  const targetReached = new Promise<void>((resolve) => {
    signalTargetReached = resolve
  })
  const targetReady = new Promise<void>((resolve) => {
    releaseTarget = resolve
  })
  let finishingTransfer = false
  const queue = new PromptQueue(
    undefined,
    (snapshot) => {
      if (!finishingTransfer) {
        engine.changed('promptQueue.updated', snapshot as unknown as Payload)
      }
    },
    () => false,
    async () => {},
  )

  context.mock.method(
    engine,
    'handle',
    async (action: string, input: Payload, client: AgentClient) => {
      const threadId = String(input.threadId)
      const projectId = String(input.projectId)
      const id = String(input.id)

      if (action === 'promptQueue.enqueue') {
        if (threadId !== sourceId) {
          signalTargetReached()

          await targetReady
        }

        return queue.enqueue({
          id,
          projectId,
          threadId,
          text: String(input.text),
          attachments: [],
          status: 'pending',
          error: '',
          settings: userSettings(input.settings),
        })
      }

      if (action === 'promptQueue.take') {
        const mode = input.mode as 'reserve' | 'finish'

        finishingTransfer = mode === 'finish'

        try {
          return queue.take(threadId, id, String(input.expectedText), mode)
        } finally {
          finishingTransfer = false
        }
      }

      if (action === 'promptQueue.read') {
        return queue.snapshot(threadId)
      }

      if (action === 'promptQueue.edit') {
        return queue.edit(
          threadId,
          id,
          String(input.text),
          String(input.expectedText),
        )
      }

      return original(action, input, client)
    },
  )

  const input = { ...scope, id: 'queued-on-source', text: '另起会话处理' }

  await f.request('promptQueue.enqueue', input)

  await f.request('promptQueue.enqueue', {
    ...scope,
    id: 'next',
    text: '继续原会话',
  })
  const transfer = f.request('promptQueue.sendInNewThread', {
    ...input,
    remote: true,
  })

  try {
    await Promise.race([
      targetReached,
      transfer.then(() => assert.fail('转入操作在目标队列入队前结束')),
    ])
    const edited = (await f.request('promptQueue.edit', {
      ...scope,
      id: 'next',
      text: '原会话继续处理',
      expectedText: '继续原会话',
    })) as RemotePromptQueue

    assert.equal(
      edited.entries.find(({ id }) => id === 'next')?.text,
      '原会话继续处理',
    )
  } finally {
    releaseTarget()
  }

  const target = (await transfer) as {
    threadId: string
    queue: RemotePromptQueue
  }

  assert.notEqual(target.threadId, source.id)

  assert.equal(target.queue?.threadId, source.id)

  assert.deepEqual(
    target.queue.entries.map(({ id }) => id),
    ['next'],
  )
  const retried = (await f.request('promptQueue.sendInNewThread', {
    ...input,
    remote: true,
  })) as typeof target

  assert.equal(retried.threadId, target.threadId)

  assert.deepEqual(retried.queue.entries, target.queue.entries)
  const records = f.workspace.history.conversations
  const origin = records.get(source.id)!
  const moved = records.get(target.threadId)!

  assert.equal(origin.turns[0].status, 'inProgress')

  assert.equal(moved.projectId, project.id)

  assert.deepEqual(
    queue
      .snapshot(origin.bindings[0].threadId)
      .entries.map(({ id, status }) => [id, status]),
    [['next', 'pending']],
  )

  assert.deepEqual(
    queue.snapshot(moved.bindings[0].threadId).entries.map(({ text }) => text),
    [input.text],
  )
})

for (const scenario of ['额度切换', '接收响应丢失', '引导当前任务'] as const) {
  test(`${scenario}时跨接入保留队列文字和附件并避免重复提交`, async (context) => {
    const f = fixture(context)
    const queues = new Map<CliProvider, PromptQueue>()
    let loseResponse = scenario === '接收响应丢失'

    for (const provider of ['codex', 'codex2'] as const) {
      const engine = f.engines.get(provider)!
      const original = engine.handle.bind(engine)
      const queue = new PromptQueue(
        undefined,
        (snapshot) =>
          engine.changed('promptQueue.updated', snapshot as unknown as Payload),
        (id) => !engine.sessions.get(id)?.running,
        (entry) =>
          original(
            'turn.start',
            {
              ...entry,
              attachmentIds: entry.attachments.map(({ id }) => id),
            },
            f.phone,
          ),
      )

      queues.set(provider, queue)

      context.mock.method(
        engine,
        'handle',
        async (action: string, input: Payload, client: AgentClient) => {
          const threadId = String(input.threadId)
          const projectId = String(input.projectId)
          const id = String(input.id)

          if (action === 'promptQueue.read') {
            return queue.snapshot(threadId)
          }

          if (action === 'promptQueue.executionTransfer') {
            return queue.transferExecution(
              threadId,
              id,
              String(input.expectedText),
              String(input.target),
              input.finish === true,
            )
          }

          if (action === 'promptQueue.enqueue') {
            const snapshot = queue.enqueue({
              id,
              projectId,
              threadId,
              text: String(input.text),
              model: String(input.model),
              settings: userSettings(input.settings),
              attachments: ((input.attachmentIds as string[]) || []).map(
                (fileId) => ({
                  id: fileId,
                  ...engine.files.get(fileId)!,
                  kind: 'file',
                }),
              ),
              status: input.holdForSteer ? 'error' : 'pending',
              error: input.holdForSteer ? '等待引导当前任务' : '',
            })

            if (provider === 'codex2' && loseResponse) {
              loseResponse = false

              throw new Error('模拟接收后响应丢失')
            }

            return { ...snapshot, acceptedId: id }
          }

          if (action === 'promptQueue.steer') {
            assert.equal(
              input.expectedTurnId,
              engine.sessions.get(threadId)?.turns.at(-1)?.id,
            )

            return queue.steer(
              threadId,
              id,
              async (entry) => {
                assert.equal(entry.model, 'codex2-model')

                assert.ok(['带附件的引导', '下一条引导'].includes(entry.text))

                assert.equal(
                  engine.files.get(entry.attachments[0].id)?.data,
                  'YWJj',
                )

                engine.calls.push({
                  action,
                  payload: { ...input, text: entry.text },
                })

                engine.changed('turn.item', {
                  threadId,
                  turnId: input.expectedTurnId,
                  item: {
                    id: entry.id,
                    type: 'userMessage',
                    text: entry.text,
                    attachments: entry.attachments,
                  },
                })
              },
              String(input.expectedText),
            )
          }

          return original(action, input, client)
        },
      )
    }

    const project = (await f.request('project.add', {
      path: f.path,
      name: 'project',
    })) as RemoteProject
    const thread = (await f.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }

    await f.request('turn.start', { ...scope, text: '原任务' })
    /** 模拟每条引导分别上传附件。 */
    async function uploadFile() {
      const upload = (await f.request('attachment.begin', {
        projectId: project.id,
        name: 'test.txt',
        size: 3,
        mime: 'text/plain',
      })) as { id: string }

      await f.request('attachment.chunk', {
        projectId: project.id,
        id: upload.id,
        offset: 0,
        data: 'YWJj',
      })

      await f.request('attachment.finish', {
        projectId: project.id,
        id: upload.id,
      })

      return upload.id
    }

    await f.request('promptQueue.enqueue', {
      ...scope,
      id: 'first',
      text: '带附件的引导',
      attachmentIds: [await uploadFile()],
    })

    if (scenario !== '引导当前任务') {
      await f.request('promptQueue.enqueue', {
        ...scope,
        id: 'second',
        text: '下一条引导',
      })
    }

    const origin = f.engines.get('codex')!
    const old = [...origin.sessions.values()][0]

    old.turns.at(-1)!.error =
      scenario === '引导当前任务' ? '结果未知' : 'usage limit reached'

    origin.complete(old.id, scenario === '引导当前任务' ? 'interrupted' : 'failed')

    queues.get('codex')!.pause(old.id)

    const selected = (await f.request('thread.execution', {
      ...scope,
      execution: { provider: 'codex2' },
      executionRevision: 0,
    })) as RemoteConversation
    const target = f.engines.get('codex2')!

    if (scenario === '引导当前任务') {
      const active = (await f.request('turn.start', {
        ...scope,
        text: '新任务',
      })) as RemoteTurn
      const existing = (await f.request('promptQueue.read', scope)) as RemotePromptQueue
      const originalAttachment = existing.entries[0].attachments[0]

      const enqueued = (await f.request('promptQueue.enqueue', {
        ...scope,
        id: 'second',
        text: '下一条引导',
        attachmentIds: [await uploadFile()],
      })) as RemotePromptQueue

      assert.deepEqual(enqueued.entries.map(({ id }) => id), ['first', 'second'])

      await f.request('promptQueue.steer', {
        ...scope,
        id: 'first',
        expectedTurnId: active.id,
        expectedText: '带附件的引导',
      })

      await f.request('promptQueue.steer', {
        ...scope,
        id: 'second',
        expectedTurnId: active.id,
        expectedText: '下一条引导',
      })

      const events = f.events.filter(({ action }) => action === 'turn.item')
      const inputs = events.map(({ payload }) => payload.item as RemoteTurn['items'][number])

      assert.deepEqual(inputs.map(({ text }) => text), ['带附件的引导', '下一条引导'])

      assert.equal(inputs[0].attachments?.[0].sourceId, originalAttachment.sourceId)

      await assert.rejects(f.request('promptQueue.steer', {
        ...scope,
        id: 'first',
        expectedTurnId: active.id,
        expectedText: '带附件的引导',
      }))

      assert.equal(target.calls.filter(({ action }) => action === 'promptQueue.steer').length, 2)

      assert.equal(
        target.calls.filter(({ action }) => action === 'turn.start').length,
        1,
      )
    } else {
      const native = [...target.sessions.values()][0]

      await new Promise<void>((done) => setImmediate(done))

      assert.equal(native.turns[0].items[0].text, '带附件的引导')

      assert.equal(
        target.files.get(native.turns[0].items[0].attachments![0].id)?.data,
        'YWJj',
      )

      if (scenario === '接收响应丢失') {
        assert.equal(selected.executionError, '模拟接收后响应丢失')

        assert.equal(queues.get('codex')!.snapshot(old.id).entries.length, 2)
      } else {
        assert.equal(selected.executionError, undefined)

        assert.equal(queues.get('codex')!.snapshot(old.id).entries.length, 0)
      }

      target.complete(native.id)

      queues.get('codex2')!.complete(native.id)

      if (scenario === '接收响应丢失') {
        await f.request('promptQueue.retry', { ...scope, id: 'first' })
      }

      await new Promise<void>((done) => setImmediate(done))

      assert.deepEqual(
        native.turns.map((turn) => turn.items[0].text),
        ['带附件的引导', '下一条引导'],
      )

      assert.deepEqual(
        target.calls
          .filter(({ action }) => action === 'turn.start')
          .map(({ payload }) => payload.model),
        ['codex2-model', 'codex2-model'],
      )
    }

    const remaining = (await f.request(
      'promptQueue.read',
      scope,
    )) as RemotePromptQueue

    assert.deepEqual(remaining.entries, [])

    assert.equal(queues.get('codex')!.snapshot(old.id).entries.length, 0)

    assert.equal(old.turns.length, 1)
  })
}

test('Changing the selected model updates the native queue and overrides stale enqueue snapshots', async (context) => {
  const f = fixture(context)
  const project = (await f.request('project.add', {
    path: f.path,
    name: 'project',
  })) as RemoteProject
  const thread = (await f.request('thread.start', {
    projectId: project.id,
  })) as RemoteConversation
  const scope = { projectId: project.id, threadId: thread.id }

  await f.request('turn.start', { ...scope, text: 'running' })

  const engine = f.engines.get('codex')!
  const session = [...engine.sessions.values()][0]
  const original = engine.handle.bind(engine)
  const queue = new PromptQueue(
    undefined,
    (snapshot) => {
      engine.changed('promptQueue.updated', snapshot as unknown as Payload)
    },
    () => false,
    async () => {},
  )

  engine.models.push({ ...engine.models[0], id: 'new-model', isDefault: false })

  context.mock.method(
    engine,
    'handle',
    async (action: string, payload: Payload, client: AgentClient) => {
      if (action === 'promptQueue.execution') {
        return queue.selectExecution(
          session.id,
          payload,
          payload.resume === true,
        )
      }

      if (action === 'promptQueue.enqueue') {
        return queue.enqueue({
          ...payload,
          id: String(payload.id),
          projectId: session.projectId,
          threadId: session.id,
          text: String(payload.text),
          attachments: [],
          status: 'pending',
          error: '',
          settings: {
            customInstructions: '',
            emailEnabled: false,
            emailAddress: '',
          },
        })
      }

      return original(action, payload, client)
    },
  )

  await f.request('promptQueue.enqueue', {
    ...scope,
    id: 'first',
    text: 'queued',
    model: 'codex-model',
  })

  await f.request('thread.execution', {
    ...scope,
    executionRevision: 0,
    execution: {
      provider: 'codex',
      model: 'new-model',
      effort: 'high',
      fast: true,
    },
  })

  assert.equal(queue.snapshot(session.id).entries[0].model, 'new-model')

  assert.equal(queue.snapshot(session.id).entries[0].effort, 'high')

  assert.equal(queue.snapshot(session.id).entries[0].fast, true)

  assert.equal(session.turns[0].status, 'inProgress')

  await f.request('promptQueue.enqueue', {
    ...scope,
    id: 'second',
    text: 'stale',
    model: 'codex-model',
    fast: false,
  })

  assert.equal(queue.snapshot(session.id).entries[1].model, 'new-model')

  assert.equal(queue.snapshot(session.id).entries[1].fast, true)

  f.workspace.close()
})

for (const provider of ['codex', 'deepseek'] as const) {
  test(`${provider} 限额失败后切换模型自动恢复原队列，实际轮次和持久化选择使用新模型`, async (context) => {
    const f = fixture(context)

    context.after(() => f.workspace.close())

    const project = (await f.request('project.add', {
      path: f.path,
      name: '项目',
    })) as RemoteProject
    const thread = (await f.request('thread.start', {
      projectId: project.id,
    })) as RemoteConversation
    const scope = { projectId: project.id, threadId: thread.id }

    await f.request('thread.execution', {
      ...scope,
      execution: { provider },
      executionRevision: 0,
    })

    await f.request('turn.start', { ...scope, text: '原任务' })

    const engine = f.engines.get(provider)!
    const session = [...engine.sessions.values()][0]
    const original = engine.handle.bind(engine)
    const queue = new PromptQueue(
      undefined,
      (snapshot) =>
        engine.changed('promptQueue.updated', snapshot as unknown as Payload),
      () => !session.running,
      async (entry) => {
        assert.equal(
          f.workspace.history.conversations.get(thread.id)!.execution.model,
          entry.model,
        )

        return original('turn.start', { ...entry }, f.phone)
      },
    )

    context.mock.method(
      engine,
      'handle',
      async (action: string, payload: Payload, client: AgentClient) => {
        if (action === 'promptQueue.execution') {
          return queue.selectExecution(
            session.id,
            payload,
            payload.resume === true,
          )
        }

        return original(action, payload, client)
      },
    )

    for (const id of ['first', 'second']) {
      queue.enqueue({
        id,
        projectId: session.projectId,
        threadId: session.id,
        text: id,
        model: engine.models[0].id,
        attachments: [],
        status: 'pending',
        error: '',
        settings: {
          customInstructions: '',
          emailEnabled: false,
          emailAddress: '',
        },
      })
    }

    engine.complete(session.id, 'failed')

    queue.pause(session.id, true)

    engine.models.push({
      ...engine.models[0],
      id: 'available-model',
      isDefault: false,
    })

    await f.request('thread.execution', {
      ...scope,
      execution: {
        provider,
        model: 'available-model',
        effort: engine.models[0].efforts[0],
      },
      executionRevision: 1,
    })

    await new Promise<void>((done) => setImmediate(done))

    assert.equal(session.running, true)

    assert.equal(queue.snapshot(session.id).entries[0].id, 'second')

    assert.equal(queue.snapshot(session.id).entries[0].model, 'available-model')

    assert.equal(queue.snapshot(session.id).entries[0].status, 'pending')

    assert.equal(
      f.workspace.history.conversations.get(thread.id)!.turns.at(-1)!.execution
        ?.model,
      'available-model',
    )

    assert.ok(
      f.events.some(
        (event) =>
          event.action === 'promptQueue.updated' &&
          (event.payload as unknown as RemotePromptQueue).entries.some(
            (entry) =>
              entry.id === 'second' &&
              entry.model === 'available-model' &&
              entry.status === 'pending',
          ),
      ),
    )

    engine.complete(session.id)

    queue.complete(session.id)

    await new Promise<void>((done) => setImmediate(done))

    assert.equal(queue.snapshot(session.id).entries.length, 0)

    assert.deepEqual(
      engine.calls
        .filter((call) => call.action === 'turn.start')
        .map((call) => call.payload.model),
      [engine.models[0].id, 'available-model', 'available-model'],
    )

    f.workspace.close()
  })
}
