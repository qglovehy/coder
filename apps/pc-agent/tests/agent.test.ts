import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Writable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { resolve, join, dirname } from 'node:path'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { AttachmentStore } from '../src/services/AttachmentStore'
import { WebSocket } from 'ws'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { CodexAuthentication } from '../src/codex/CodexAuthentication'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { pluginServers } from '../../../packages/plugin-harness/src/cli'
import {
  computerUseServers,
  computerUseSessionScope,
} from '../src/config/computerUse'
import { codexThreadInstructions } from '../src/config/codex'
import { AgentRuntime } from '../src/services/AgentRuntime'
import {
  configureSoulMemory,
  prepareSoulTurn,
  closeSoulMemoryIndexes,
} from '../src/services/SoulMemory'
import { KnowledgeEmbedding } from '../src/services/KnowledgeEmbedding'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import { AgentGateway, type AgentClient } from '../src/websocket/AgentGateway'
import { ProviderGateway } from '../src/websocket/ProviderGateway'
import { CompletionMail } from '../src/services/CompletionMail'
import { DesktopHistorySync } from '../src/services/DesktopHistorySync'
import {
  ComputerBattery,
  normalizeWindowsBattery,
} from '../src/services/ComputerBattery'
import type { RemoteMessage } from '@coder/protocol/remote'
import {
  ComputerTemperature,
  normalizeWindowsTemperature,
  temperaturePolicy,
} from '../src/services/ComputerTemperature'
import type { CodexTurn, CodexThreadResponse } from '../src/codex/types'
import type { RemoteConversation } from '@coder/protocol/remote'
import type {
  RemotePromptQueue,
  RemoteInputRequest,
  RemoteTurn,
} from '@coder/protocol/remote'

test('本地模型思考与正文的流式事件保持分离，完成快照保留思考，空思考不显示内部类型名', async (context) => {
  const rpc = new FixtureRpc()
  const gateway = new AgentGateway(0, 'fixture')
  const adapter = new CodexAdapter(rpc)
  const runtime = new AgentRuntime(
    adapter,
    rpc,
    new ProjectRegistry([]),
    gateway,
  )
  const broadcast = context.mock.method(gateway, 'broadcast', () => {})

  context.after(() => {
    runtime.attachments.close()

    gateway.close()
  })

  for (const [method, delta] of [
    ['item/reasoning/summaryTextDelta', '分析中'],
    ['item/agentMessage/delta', '正文'],
  ]) {
    rpc.emit('notification', method, {
      threadId: 'local',
      turnId: 'turn',
      itemId: method.includes('reasoning') ? 'thought' : 'answer',
      delta,
    })
  }

  await new Promise<void>((resolve) => setImmediate(resolve))
  const deltas = broadcast.mock.calls
    .filter((call) => call.arguments[0] === 'turn.delta')
    .map((call) => call.arguments[1])

  assert.deepEqual(deltas, [
    {
      threadId: 'local',
      turnId: 'turn',
      itemId: 'thought',
      type: 'reasoning',
      delta: '分析中',
    },
    {
      threadId: 'local',
      turnId: 'turn',
      itemId: 'answer',
      type: 'agentMessage',
      delta: '正文',
    },
  ])

  assert.equal(
    adapter.item({ id: 'thought', type: 'reasoning', summary: [] }).text,
    '',
  )

  assert.equal(
    adapter.item({ id: 'thought', type: 'reasoning', summary: ['分析中'] })
      .text,
    '分析中',
  )
})

test(
  'Codex 认证回调经现有已认证 WebSocket 交给当前运行时，离线时拒绝',
  { timeout: 5000 },
  async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'coder-auth-callback-'))
    const rpc = new FixtureRpc()
    const gateway = new AgentGateway(0, 'fixture')
    const attachments = new AttachmentStore(join(root, 'attachments'))
    const runtime = new AgentRuntime(
      new CodexAdapter(rpc),
      rpc,
      new ProjectRegistry([], join(root, 'projects.json')),
      gateway,
      undefined,
      attachments,
    )
    const payload = {
      callbackUrl:
        'http://127.0.0.1:1455/auth/callback?code=fixture&state=fixture',
    }
    let calls = 0

    context.mock.method(
      CodexAuthentication.prototype,
      'configure',
      async (value: unknown) => {
        assert.deepEqual(value, payload)

        calls++

        return { state: 'pending' }
      },
    )

    context.after(() => {
      attachments.close()

      gateway.close()

      assert.equal(dirname(resolve(root)), resolve(tmpdir()))

      rmSync(root, { recursive: true, force: true })
    })

    gateway.listen((message, client) => runtime.handle(message, client))

    await gateway.ready()
    let socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

    context.after(() => socket.terminate())

    await once(socket, 'open')
    const denied = once(socket, 'message')
    const deniedClosed = once(socket, 'close')

    socket.send(
      JSON.stringify({
        version: 1,
        type: 'request',
        requestId: 'denied',
        action: 'auth.configure',
        payload,
      }),
    )

    assert.ok(JSON.parse((await denied)[0].toString()).error)

    assert.equal(calls, 0)

    await deniedClosed

    socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

    await once(socket, 'open')

    const authenticated = once(socket, 'message')

    socket.send(
      JSON.stringify({
        version: 1,
        type: 'request',
        requestId: 'authenticate',
        action: 'device.auth',
        payload: { token: 'fixture' },
      }),
    )

    assert.equal(
      JSON.parse((await authenticated)[0].toString()).error,
      undefined,
    )
    const submitted = once(socket, 'message')

    socket.send(
      JSON.stringify({
        version: 1,
        type: 'request',
        requestId: 'callback',
        action: 'auth.configure',
        payload,
      }),
    )

    assert.deepEqual(JSON.parse((await submitted)[0].toString()).payload, {
      state: 'pending',
    })

    assert.equal(calls, 1)

    rpc.emit('offline', 'test disconnected')

    await assert.rejects(
      runtime.handle(
        { version: 1, type: 'request', action: 'auth.configure', payload },
        { threads: new Set<string>() } as AgentClient,
      ),
      new RegExp('进程未连接'),
    )

    assert.equal(calls, 1)
  },
)

test('Codex 独立聊天在首次创建与后续偏好更新时均传递无项目边界和独立目录', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-chat-context-'))
  const registry = new ProjectRegistry([], join(root, 'projects.json'))
  const chat = registry.ensureChat()
  const rpc = new FixtureRpc()

  rpc.cwd = chat.path
  const gateway = new AgentGateway(0, 'fixture')
  const attachments = new AttachmentStore(join(root, 'attachments'))
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
    undefined,
    attachments,
  )

  context.after(() => {
    attachments.close()

    gateway.close()

    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })

  await gateway.ready()

  rpc.emit('online')
  const client = { threads: new Set<string>() } as AgentClient
  const call = (action: string, payload: Record<string, unknown> = {}) =>
    runtime.handle(
      {
        version: 1,
        type: 'request',
        action,
        payload: { projectId: chat.id, ...payload },
      },
      client,
    )
  const thread = (await call('thread.start')) as RemoteConversation

  await call('turn.start', {
    threadId: thread.id,
    text: '修改功能',
    settings: { customInstructions: '新的通用偏好' },
  })

  for (const method of ['thread/start', 'thread/resume']) {
    const request = rpc.requests.find((entry) => entry.method === method)!
      .params as { cwd: string; developerInstructions: string }

    assert.equal(request.cwd, chat.path)

    assert.match(
      request.developerInstructions,
      new RegExp('独立聊天，没有绑定任何代码项目'),
    )

    assert.match(
      request.developerInstructions,
      new RegExp('先询问要操作的项目或目录'),
    )
  }

  assert.match(
    (
      rpc.requests.find((entry) => entry.method === 'thread/resume')!
        .params as { developerInstructions: string }
    ).developerInstructions,
    new RegExp('新的通用偏好'),
  )
})

test('原生自动重试保留重试标志和递增次数，最终错误不被当作重试', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'coder-retry-events-'))
  const rpc = new FixtureRpc()
  const gateway = new AgentGateway(0, 'fixture')
  const attachments = new AttachmentStore(join(root, 'attachments'))
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: 'test', path: rpc.cwd }]),
    gateway,
    undefined,
    attachments,
  )
  const events: { action: string; payload: Record<string, unknown> }[] = []

  context.mock.method(
    gateway,
    'broadcast',
    (action: string, payload: Record<string, unknown>) =>
      events.push({ action, payload }),
  )

  await gateway.ready()

  context.after(() => {
    attachments.close()

    gateway.close()

    rmSync(root, { recursive: true, force: true })
  })

  await runtime.handle(
    {
      version: 1,
      type: 'request',
      action: 'thread.start',
      payload: { projectId: 'project' },
    },
    { threads: new Set<string>() } as AgentClient,
  )

  for (const count of [1, 2]) {
    rpc.emit('notification', 'error', {
      threadId: 'thread-1',
      turnId: 'turn',
      willRetry: true,
      error: { message: 'Reconnecting... ' + count + '/5' },
    })

    assert.equal(events.at(-1)?.action, 'turn.error')

    assert.equal(events.at(-1)?.payload.willRetry, true)

    assert.equal(events.at(-1)?.payload.retryAttempt, count)
  }

  rpc.emit('notification', 'error', {
    threadId: 'thread-1',
    turnId: 'turn',
    willRetry: false,
    error: { message: 'retry exhausted' },
  })

  assert.equal(events.at(-1)?.payload.willRetry, false)

  assert.equal(events.at(-1)?.payload.retryAttempt, undefined)

  rpc.emit('notification', 'error', {
    threadId: 'thread-1',
    turnId: 'next',
    willRetry: true,
    error: { message: 'retry' },
  })

  assert.equal(events.at(-1)?.payload.retryAttempt, 1)
})

test('连接探测要求认证，CLI 状态挂起时仍立即响应且不进入业务处理器', async (context) => {
  const gateway = new AgentGateway(0, 'fixture')
  let release!: () => void
  let started!: () => void
  const entered = new Promise<void>((resolve) => {
    started = resolve
  })
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const actions: string[] = []

  gateway.listen(async (message) => {
    actions.push(message.action)

    if (message.action === 'device.status') {
      started()

      await waiting
    }

    return { online: true }
  })

  await gateway.ready()
  const client = await createClient(gateway.port)
  const anonymous = await createClient(gateway.port)

  context.after(() => {
    release()

    client.socket.terminate()

    anonymous.socket.terminate()

    gateway.close()
  })
  const denied = await anonymous.request('transport.ping')

  assert.match(denied.error?.message || '', new RegExp('口令'))

  const auth = await client.request('device.auth', { token: 'fixture' })

  assert.equal((auth.payload as { transportPing: boolean }).transportPing, true)
  const pending = client.request('device.status')

  await entered

  const pong = await client.request('transport.ping')

  assert.deepEqual(pong.payload, { connected: true })

  assert.deepEqual(actions, ['device.status'])

  assert.equal(client.socket.readyState, WebSocket.OPEN)

  release()

  assert.deepEqual((await pending).payload, { online: true })
})

test('Codex 运行中拒绝退出，退出期间拒绝新任务并合并请求，不清除会话订阅', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'coder-auth-runtime-'))
  const rpc = new FixtureRpc()
  const gateway = new AgentGateway(0, 'fixture')
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([], join(directory, 'projects.json')),
    gateway,
    undefined,
    new AttachmentStore(join(directory, 'attachments')),
    undefined,
    undefined,
    join(directory, 'queue.json'),
  )
  const client = { threads: new Set(['kept-thread']) } as AgentClient
  let release!: (state: { state: 'required' }) => void
  const logout = context.mock.method(
    CodexAuthentication.prototype,
    'logout',
    () =>
      new Promise<{ state: 'required' }>((resolve) => {
        release = resolve
      }),
  )

  context.after(() => {
    runtime.attachments.close()

    gateway.close()

    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

    rmSync(directory, { recursive: true, force: true })
  })

  await gateway.ready()

  rpc.emit('notification', 'turn/started', {
    threadId: 'kept-thread',
    turn: { id: 'running', status: 'inProgress', items: [] },
  })

  await assert.rejects(
    runtime.handle(
      { version: 1, type: 'request', action: 'auth.logout', payload: {} },
      client,
    ),
    new RegExp('先结束 Codex 任务'),
  )

  assert.equal(logout.mock.callCount(), 0)

  rpc.emit('notification', 'turn/completed', {
    threadId: 'kept-thread',
    turn: { id: 'running', status: 'completed', items: [] },
  })

  const first = runtime.handle(
    { version: 1, type: 'request', action: 'auth.logout', payload: {} },
    client,
  )
  const duplicate = runtime.handle(
    { version: 1, type: 'request', action: 'auth.logout', payload: {} },
    client,
  )

  await assert.rejects(
    runtime.handle(
      { version: 1, type: 'request', action: 'turn.start', payload: {} },
      client,
    ),
    new RegExp('正在退出登录'),
  )

  release({ state: 'required' })

  assert.deepEqual(await first, { state: 'required' })

  assert.deepEqual(await duplicate, { state: 'required' })

  assert.equal(logout.mock.callCount(), 1)

  assert.deepEqual([...client.threads], ['kept-thread'])
})

/** 为队列测试创建独立的工作区和可重启的网关。
 * @param context 当前测试，用于结束连接并清理工作区。
 */
function queueWorkspace(context: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'coder-unified-queue-'))
  const cwd = join(root, 'project')
  const queuePath = join(root, 'prompts.json')

  mkdirSync(cwd)
  const instances: {
    gateway: ProviderGateway
    runtime: AgentRuntime
    socket: WebSocket
  }[] = []

  context.after(() => {
    for (const instance of instances) {
      instance.socket.terminate()

      instance.gateway.close()

      instance.runtime.attachments.close()
    }

    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    })
  })

  /** 在同一个隔离存储上启动真实统一网关及业务运行时，仅 Codex RPC 使用替身。 */
  async function boot() {
    const rpc = new FixtureRpc()

    rpc.cwd = cwd

    rpc.historyTurns = [{ id: 'turn-1', status: 'interrupted', items: [] }]

    const registry = new ProjectRegistry(
      [{ id: 'project', name: '测试', path: cwd }],
      join(root, 'projects.json'),
    )
    const gateway = new ProviderGateway(0, 'test-only-token', 'codex', {})
    const adapter = new CodexAdapter(rpc)
    const runtime = new AgentRuntime(
      adapter,
      rpc,
      registry,
      gateway,
      undefined,
      new AttachmentStore(join(root, 'native-attachments')),
      undefined,
      undefined,
      queuePath,
    )
    const local = (message: RemoteMessage, client: AgentClient) =>
      runtime.handle(message, client)

    gateway.enableWorkspace(registry, join(root, 'workspace'), local)

    gateway.listen((message, client) => gateway.handle(message, client, local))

    await gateway.ready()
    const phone = await createClient(gateway.port)

    instances.push({ gateway, runtime, socket: phone.socket })

    await phone.request('device.auth', { token: 'test-only-token' })

    return { phone, rpc, gateway, runtime, adapter }
  }

  return { boot, queuePath }
}

test('引导转到新会话后，分页历史提前标记完成不能覆盖正在执行的任务', async (context) => {
  const { phone, rpc, adapter } = await queueWorkspace(context).boot()
  const projectId = 'project'
  const created = await phone.request('thread.start', { projectId })
  const source = {
    projectId,
    threadId: (created.payload as RemoteConversation).id,
  }
  const started = await phone.request('turn.start', {
    ...source,
    text: '原任务',
  })

  assert.equal(started.error, undefined)
  const prompt = { ...source, id: 'move', text: '另开会话处理' }

  assert.equal(
    (await phone.request('promptQueue.enqueue', prompt)).error,
    undefined,
  )

  rpc.threadId = 'target'
  const moved = await phone.request('promptQueue.sendInNewThread', {
    ...prompt,
    remote: true,
  })

  assert.equal(moved.error, undefined)
  const target = {
    projectId,
    threadId: (moved.payload as { threadId: string }).threadId,
    historyLimit: 1,
  }

  assert.notEqual(target.threadId, source.threadId)

  await context.waitFor(() => rpc.turns === 2)
  const turn = {
    id: 'turn-1',
    status: 'completed',
    items: [],
    completedAt: 1800000000,
    durationMs: 500,
  }

  rpc.threadStatus = { type: 'active' }

  rpc.historyTurns = [turn]
  const read = adapter.readThread.bind(adapter)

  const paged = context.mock.method(
    adapter,
    'readThread',
    async (...args: Parameters<typeof read>) => ({
      ...(await read(...args)),
      historyCursor: null,
    }),
  )

  rpc.emit('notification', 'item/agentMessage/delta', {
    threadId: rpc.threadId,
    turnId: turn.id,
    itemId: 'reply',
    delta: '正在查找',
  })

  for (const action of ['thread.resume', 'thread.read']) {
    const response = await phone.request(action, target)

    assert.equal(response.error, undefined)
    const { thread, activeTurnId } = response.payload as {
      thread: RemoteConversation
      activeTurnId: string
    }

    assert.equal(thread.running, true)

    assert.equal(thread.turns.length, 1)

    assert.equal(thread.turns[0].id, activeTurnId)

    assert.equal(thread.turns[0].status, 'inProgress')

    assert.equal(thread.turns[0].completedAt, undefined)

    assert.equal(thread.turns[0].durationMs, undefined)

    assert.equal(thread.turns[0].items.at(-1)?.text, '正在查找')

    // 第二次走不支持分页时的完整历史导出。
    if (action === 'thread.resume') {
      paged.mock.restore()
    }
  }

  rpc.threadStatus = { type: 'idle' }

  rpc.emit('notification', 'turn/completed', { threadId: rpc.threadId, turn })
  const finished = await phone.request('thread.resume', target)
  const result = finished.payload as {
    thread: RemoteConversation
    activeTurnId: string
  }

  assert.equal(result.activeTurnId, '')

  assert.equal(result.thread.running, false)

  assert.equal(result.thread.turns[0].status, 'completed')

  assert.equal(result.thread.turns[0].durationMs, 500)

  assert.equal(rpc.turns, 2)
})

test('统一入口真实 WebSocket 编辑、排序、刷新及重启恢复队列，附件和模型保持且不误发送', async (context) => {
  const { boot, queuePath } = queueWorkspace(context)
  const first = await boot()
  const created = await first.phone.request('thread.start', {
    projectId: 'project',
  })

  assert.equal(created.error, undefined)
  const thread = created.payload as RemoteConversation
  const scope = { projectId: thread.projectId, threadId: thread.id }
  const started = await first.phone.request('turn.start', {
    ...scope,
    text: '原任务',
  })

  assert.equal(started.error, undefined)
  const turnId = (started.payload as { id: string }).id
  const begin = await first.phone.request('attachment.begin', {
    projectId: thread.projectId,
    name: 'note.txt',
    size: 5,
    mime: 'text/plain',
  })
  const fileId = (begin.payload as { id: string }).id

  assert.equal(begin.error, undefined)

  await first.phone.request('attachment.chunk', {
    projectId: thread.projectId,
    id: fileId,
    offset: 0,
    data: 'aGVsbG8=',
  })

  await first.phone.request('attachment.finish', {
    projectId: thread.projectId,
    id: fileId,
  })

  for (const id of ['first', 'second', 'third']) {
    const accepted = await first.phone.request('promptQueue.enqueue', {
      ...scope,
      id,
      text: id,
      model: 'saved-model',
      effort: 'high',
      fast: true,
      attachmentIds: id === 'second' ? [fileId] : [],
    })

    assert.equal(accepted.error, undefined)
  }

  assert.equal(
    (await first.phone.request('turn.interrupt', { ...scope, turnId })).error,
    undefined,
  )

  const edited = await first.phone.request('promptQueue.edit', {
    ...scope,
    id: 'second',
    expectedText: 'second',
    text: '修改后的引导',
    expectedTurnId: '',
  })

  assert.equal(edited.error, undefined)

  const moved = await first.phone.request('promptQueue.move', {
    ...scope,
    id: 'second',
    targetId: 'first',
    expectedTurnId: '',
    turnId: '',
  })

  assert.equal(moved.error, undefined)

  const movedQueue = moved.payload as RemotePromptQueue

  assert.deepEqual(
    movedQueue.entries.map((entry) => entry.id),
    ['second', 'first', 'third'],
  )

  assert.equal(movedQueue.entries[0].text, '修改后的引导')

  assert.equal(movedQueue.entries[0].model, 'saved-model')

  assert.equal(movedQueue.entries[0].effort, 'high')

  assert.equal(movedQueue.entries[0].fast, true)

  assert.equal(movedQueue.entries[0].attachments[0].sourceId, fileId)

  const refreshed = await first.phone.request('thread.resume', scope)

  assert.equal(refreshed.error, undefined)

  assert.deepEqual(
    (
      refreshed.payload as { promptQueue: RemotePromptQueue }
    ).promptQueue.entries.map((entry) => entry.id),
    ['second', 'first', 'third'],
  )

  const saved = JSON.parse(readFileSync(queuePath, 'utf8')) as {
    entries: { id: string; text: string }[]
  }

  assert.deepEqual(
    saved.entries.map((entry) => entry.id),
    ['second', 'first', 'third'],
  )

  assert.equal(saved.entries[0].text, '修改后的引导')

  assert.equal(first.rpc.turns, 1, '编辑、排序及刷新不启动额外任务')

  first.phone.socket.terminate()

  first.gateway.close()

  first.runtime.attachments.close()

  const second = await boot()
  const reopened = await second.phone.request('thread.resume', scope)

  assert.equal(reopened.error, undefined)
  const restored = (reopened.payload as { promptQueue: RemotePromptQueue })
    .promptQueue

  assert.deepEqual(
    restored.entries.map((entry) => entry.id),
    ['second', 'first', 'third'],
  )

  assert.equal(restored.entries[0].text, '修改后的引导')

  assert.equal(restored.entries[0].attachments[0].sourceId, fileId)

  assert.equal(restored.entries[0].model, 'saved-model')

  assert.ok(
    restored.entries.every((entry) => entry.status === 'error'),
    '重启后等待用户确认，不自动发送',
  )

  const taken = await second.phone.request('promptQueue.take', {
    ...scope,
    id: 'second',
    expectedText: '修改后的引导',
  })

  assert.equal(taken.error, undefined)

  assert.equal(
    (taken.payload as { entry: { text: string } }).entry.text,
    '修改后的引导',
  )

  assert.deepEqual(
    (taken.payload as { queue: RemotePromptQueue }).queue.entries.map(
      (entry) => entry.id,
    ),
    ['first', 'third'],
  )

  assert.equal(second.rpc.turns, 0)
})

for (const legacy of [false, true]) {
  test(`统一网关的${legacy ? '旧版' : '轮次式'}排队压缩支持去重、删除和排序，并等待完成后继续引导`, async (context) => {
    const { boot, queuePath } = queueWorkspace(context)
    const { phone, rpc } = await boot()
    const created = await phone.request('thread.start', {
      projectId: 'project',
    })
    const thread = created.payload as RemoteConversation
    const scope = { projectId: thread.projectId, threadId: thread.id }
    const request = (action: string, extra = {}) =>
      phone.request(action, { ...scope, ...extra })
    const ids = async () => {
      const response = await request('promptQueue.read')

      assert.equal(response.error, undefined)

      return (response.payload as RemotePromptQueue).entries.map(
        (entry) => entry.id,
      )
    }
    const compactions = () =>
      rpc.requests.filter(({ method }) => method === 'thread/compact/start')
        .length

    if (legacy) {
      const original = rpc.request.bind(rpc)

      context.mock.method(
        rpc,
        'request',
        async (method: string, params: unknown) => {
          if (method === 'thread/compact/start') {
            rpc.requests.push({ method, params })

            return {}
          }

          return original(method, params)
        },
      )
    }

    const started = await request('turn.start', { text: '原任务' })
    const activeId = (started.payload as { id: string }).id

    assert.equal(started.error, undefined)

    assert.equal(
      (await request('promptQueue.enqueue', { id: 'next', text: '下一条' }))
        .error,
      undefined,
    )

    const first = await request('promptQueue.compact', { id: 'remove-me' })

    assert.equal(first.error, undefined)

    assert.equal(
      (first.payload as RemotePromptQueue).entries[1].kind,
      'compact',
    )

    assert.deepEqual(await ids(), ['next', 'remove-me'])

    assert.equal(
      (await request('promptQueue.compact', { id: 'remove-me' })).error,
      undefined,
    )

    assert.match(
      (await request('promptQueue.compact', { id: 'duplicate' })).error
        ?.message || '',
      new RegExp('已在队列'),
    )

    assert.match(
      (await request('thread.compact')).error?.message || '',
      new RegExp('尚未结束|已在队列'),
    )

    assert.match(
      (
        await request('promptQueue.steer', {
          id: 'remove-me',
          expectedTurnId: activeId,
        })
      ).error?.message || '',
      new RegExp('任务结束后'),
    )

    assert.equal(
      (await request('promptQueue.remove', { id: 'remove-me' })).error,
      undefined,
    )

    assert.deepEqual(await ids(), ['next'])

    assert.equal(
      (await request('promptQueue.compact', { id: 'compact' })).error,
      undefined,
    )

    assert.equal(
      (await request('promptQueue.move', { id: 'compact', targetId: 'next' }))
        .error,
      undefined,
    )

    assert.deepEqual(await ids(), ['compact', 'next'])

    assert.deepEqual(
      JSON.parse(readFileSync(queuePath, 'utf8')).entries.map(
        ({ id }: { id: string }) => id,
      ),
      ['compact', 'next'],
    )

    assert.equal(compactions(), 0)

    assert.equal(rpc.turns, 1)

    const finish = (id: string, status = 'completed') =>
      rpc.emit('notification', 'turn/completed', {
        threadId: 'thread-1',
        turn: { id, status, items: [] },
      })

    finish('turn-1')

    assert.deepEqual(await ids(), ['compact', 'next'])

    assert.equal(compactions(), 1)

    assert.equal(rpc.turns, 1)

    assert.match(
      (await request('promptQueue.remove', { id: 'compact' })).error?.message ||
        '',
      new RegExp('开始发送'),
    )

    finish('turn-1')

    assert.deepEqual(await ids(), ['compact', 'next'])

    assert.equal(rpc.turns, 1)

    if (legacy) {
      rpc.emit('notification', 'thread/status/changed', {
        threadId: 'thread-1',
        status: { type: 'idle' },
      })

      assert.deepEqual(await ids(), ['compact', 'next'])

      rpc.emit('notification', 'thread/compacted', { threadId: 'thread-1' })
    } else {
      finish('compact-turn', 'failed')

      const failed = (await request('promptQueue.read'))
        .payload as RemotePromptQueue

      assert.equal(failed.entries[0].status, 'error')

      assert.equal(failed.entries[1].status, 'pending')

      assert.equal(rpc.turns, 1)

      assert.equal(
        (await request('promptQueue.retry', { id: 'compact' })).error,
        undefined,
      )

      assert.equal(compactions(), 2)

      finish('compact-turn')
    }

    assert.deepEqual(await ids(), [])

    assert.equal(rpc.turns, 2)

    assert.equal(
      (await request('promptQueue.compact', { id: 'compact' })).error,
      undefined,
    )

    assert.deepEqual(await ids(), [])

    assert.equal(compactions(), legacy ? 1 : 2)
  })
}

for (const manual of [false, true]) {
  test(`${manual ? '主动' : '任务内自动'}压缩期间接收定时引导，持久化去重并在任务完成后自动发送`, async (context) => {
    const root = mkdtempSync(join(tmpdir(), 'codex-compact-queue-'))
    const gateway = new AgentGateway(0, 'test-only-token')
    const rpc = new FixtureRpc()
    const queuePath = join(root, 'queue.json')
    const runtime = new AgentRuntime(
      new CodexAdapter(rpc),
      rpc,
      new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
      gateway,
      undefined,
      new AttachmentStore(join(root, 'attachments')),
      undefined,
      undefined,
      queuePath,
    )

    gateway.listen((request, client) => runtime.handle(request, client))

    await gateway.ready()
    const phone = await createClient(gateway.port)

    context.after(() => {
      phone.socket.terminate()

      runtime.attachments.close()

      gateway.close()

      assert.equal(dirname(resolve(root)), resolve(tmpdir()))

      rmSync(root, { recursive: true, force: true })
    })

    await phone.request('device.auth', { token: 'test-only-token' })

    await phone.request('thread.start', { projectId: 'project' })
    const scope = { projectId: 'project', threadId: 'thread-1' }

    await phone.request(manual ? 'thread.compact' : 'turn.start', {
      ...scope,
      text: '原任务',
    })
    const turnId = manual ? 'compact-turn' : 'turn-1'

    rpc.emit('notification', 'item/started', {
      threadId: scope.threadId,
      turnId,
      item: { id: 'compact', type: 'contextCompaction' },
    })
    const input = {
      ...scope,
      id: 'plugin-scheduler-due',
      text: '到期定时消息',
      attachmentIds: [],
    }
    const accepted = await phone.request('promptQueue.enqueue', input)

    assert.equal(accepted.error, undefined)

    assert.equal(
      (accepted.payload as { acceptedId: string }).acceptedId,
      input.id,
    )

    assert.equal(
      runtime.prompts.snapshot(scope.threadId).entries[0].status,
      'pending',
    )

    assert.equal(
      JSON.parse(readFileSync(queuePath, 'utf8')).entries[0].text,
      input.text,
    )

    assert.equal(
      (await phone.request('promptQueue.enqueue', input)).error,
      undefined,
    )

    assert.equal(runtime.prompts.snapshot(scope.threadId).entries.length, 1)

    assert.equal(rpc.turns, manual ? 0 : 1)

    rpc.emit('notification', 'item/completed', {
      threadId: scope.threadId,
      turnId,
      item: { id: 'compact', type: 'contextCompaction' },
    })

    await phone.request('device.status')

    assert.equal(rpc.turns, manual ? 0 : 1)

    rpc.emit('notification', 'turn/completed', {
      threadId: scope.threadId,
      turn: { id: turnId, status: 'completed', items: [] },
    })

    await phone.request('device.status')

    assert.equal(rpc.turns, manual ? 1 : 2)

    assert.equal(runtime.prompts.snapshot(scope.threadId).entries.length, 0)

    assert.equal(
      (await phone.request('promptQueue.enqueue', input)).error,
      undefined,
    )

    assert.equal(runtime.prompts.snapshot(scope.threadId).entries.length, 0)

    assert.equal(rpc.turns, manual ? 1 : 2)
  })
}

test('已接管队列通过真实网关编辑及直接引导，保留附件、不重发、不接受旧任务', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
    undefined,
    new AttachmentStore(
      join(mkdtempSync(join(tmpdir(), 'codex-queue-edit-')), 'attachments'),
    ),
  )

  gateway.listen((request, client) => runtime.handle(request, client))

  await new Promise<void>((resolve) => setImmediate(resolve))

  const phone = await createClient(gateway.port)

  context.after(() => {
    phone.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await phone.request('device.auth', { token: 'test-only-token' })

  await phone.request('thread.start', { projectId: 'project' })

  const scope = { projectId: 'project', threadId: 'thread-1' }

  await phone.request('turn.start', { ...scope, text: '原任务' })

  const upload = await phone.request('attachment.begin', {
    projectId: 'project',
    name: 'queued.txt',
    size: 5,
    mime: 'text/plain',
  })
  const fileId = (upload.payload as { id: string }).id

  await phone.request('attachment.chunk', {
    projectId: 'project',
    id: fileId,
    offset: 0,
    data: 'aGVsbG8=',
  })

  await phone.request('attachment.finish', { projectId: 'project', id: fileId })

  await phone.request('promptQueue.enqueue', {
    ...scope,
    id: 'edit',
    text: '原文字',
    attachmentIds: [fileId],
  })

  const edited = await phone.request('promptQueue.edit', {
    ...scope,
    id: 'edit',
    text: '修改后的文字',
    expectedText: '原文字',
  })

  assert.equal(edited.error, undefined)

  assert.equal(
    (edited.payload as RemotePromptQueue).entries[0].attachments[0].id,
    fileId,
  )

  assert.match(
    (
      await phone.request('promptQueue.edit', {
        ...scope,
        id: 'edit',
        text: '冲突文字',
        expectedText: '原文字',
      })
    ).error?.message || '',
    new RegExp('其他客户端'),
  )

  assert.match(
    (
      await phone.request('promptQueue.steer', {
        ...scope,
        id: 'edit',
        expectedTurnId: 'old',
      })
    ).error?.message || '',
    new RegExp('变化'),
  )

  assert.match(
    (
      await phone.request('promptQueue.steer', {
        ...scope,
        id: 'edit',
        expectedTurnId: 'turn-1',
        expectedText: '原文字',
      })
    ).error?.message || '',
    new RegExp('其他客户端'),
  )
  let release!: () => void
  let dispatched!: () => void
  const confirmation = new Promise<void>((resolve) => {
    release = resolve
  })
  const submitted = new Promise<void>((resolve) => {
    dispatched = resolve
  })

  rpc.onSteer = () => {
    dispatched()

    return confirmation
  }
  const pendingSteer = phone.request('promptQueue.steer', {
    ...scope,
    id: 'edit',
    expectedTurnId: 'turn-1',
    expectedText: '修改后的文字',
  })

  await submitted

  assert.equal(
    runtime.prompts.snapshot('thread-1').entries[0].status,
    'sending',
  )

  assert.equal(
    rpc.requests.filter((request) => request.method === 'turn/steer').length,
    1,
  )

  assert.equal(rpc.turns, 1)

  release()
  const steered = await pendingSteer

  rpc.onSteer = undefined

  assert.equal(steered.error, undefined)

  assert.equal((steered.payload as RemotePromptQueue).entries.length, 0)

  assert.equal(rpc.turns, 1)

  const requests = rpc.requests.filter(
    (request) => request.method === 'turn/steer',
  )

  assert.equal(requests.length, 1)

  assert.match(JSON.stringify(requests[0].params), new RegExp('修改后的文字'))

  assert.match(JSON.stringify(requests[0].params), new RegExp('queued.txt'))

  assert.ok(
    (
      await phone.request('promptQueue.steer', {
        ...scope,
        id: 'edit',
        expectedTurnId: 'turn-1',
      })
    ).error,
  )

  assert.equal(
    rpc.requests.filter((request) => request.method === 'turn/steer').length,
    1,
  )

  await phone.request('promptQueue.enqueue', {
    ...scope,
    id: 'failed',
    text: '失败内容',
  })

  await phone.request('promptQueue.enqueue', {
    ...scope,
    id: 'next',
    text: '不应自动发送',
  })

  const moved = await phone.request('promptQueue.move', {
    ...scope,
    id: 'next',
    targetId: 'failed',
  })

  assert.equal(moved.error, undefined)

  assert.deepEqual(
    (moved.payload as RemotePromptQueue).entries.map((entry) => entry.id),
    ['next', 'failed'],
  )

  const restored = await phone.request('promptQueue.move', {
    ...scope,
    id: 'failed',
    targetId: 'next',
  })

  assert.equal(restored.error, undefined)

  assert.ok(
    (
      await phone.request('promptQueue.move', {
        ...scope,
        id: 'failed',
        targetId: 'next',
      })
    ).error,
  )

  rpc.steerFails = true

  await phone.request('promptQueue.steer', {
    ...scope,
    id: 'failed',
    expectedTurnId: 'turn-1',
  })

  rpc.steerFails = false

  const removed = await phone.request('promptQueue.remove', {
    ...scope,
    id: 'failed',
  })

  assert.equal(removed.error, undefined)

  assert.equal(
    (removed.payload as RemotePromptQueue).entries[0].status,
    'error',
  )

  assert.equal(rpc.turns, 1)

  assert.equal(
    rpc.requests.filter((request) => request.method === 'turn/steer').length,
    2,
  )

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'turn-1', status: 'completed', items: [] },
  })

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(rpc.turns, 2)

  assert.equal(runtime.prompts.snapshot('thread-1').entries.length, 0)
})

test('手动引导不检查活动任务目录磁盘，仍校验白名单，自动排队保留目录检查', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const registry = new ProjectRegistry([
    { id: 'project', name: '项目', path: rpc.cwd },
  ])
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const client = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await client.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }

  await client.request('turn.start', { ...scope, text: '当前任务' })

  await client.request('promptQueue.enqueue', {
    ...scope,
    id: 'queued',
    text: '队列引导',
  })
  const originalResolve = registry.resolve.bind(registry)
  const checks: boolean[] = []

  context.mock.method(
    registry,
    'resolve',
    (id: string, requireDirectory = true) => {
      checks.push(requireDirectory)

      if (requireDirectory) {
        throw new Error('测试目录不可访问')
      }

      return originalResolve(id, false)
    },
  )

  assert.equal(
    (
      await client.request('turn.steer', {
        ...scope,
        text: '直接引导',
        expectedTurnId: 'turn-1',
      })
    ).error,
    undefined,
  )

  assert.equal(
    (
      await client.request('promptQueue.steer', {
        ...scope,
        id: 'queued',
        expectedTurnId: 'turn-1',
      })
    ).error,
    undefined,
  )

  assert.ok(checks.length > 0)

  assert.ok(checks.every((required) => !required))

  assert.match(
    (
      await client.request('turn.steer', {
        ...scope,
        projectId: 'unknown',
        text: '越权',
        expectedTurnId: 'turn-1',
      })
    ).error?.message || '',
    new RegExp('项目不存在'),
  )

  assert.match(
    (
      await client.request('promptQueue.enqueue', {
        ...scope,
        id: 'automatic',
        text: '自动排队',
      })
    ).error?.message || '',
    new RegExp('测试目录不可访问'),
  )

  assert.equal(checks.at(-1), true)

  assert.equal(
    rpc.requests.filter((request) => request.method === 'turn/steer').length,
    2,
  )
})

test('额度失败后手动发送继续，队列恢复并继承新任务的执行配置', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)
  const runtime = new AgentRuntime(
    adapter,
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )
  const sent: { text: string; model?: string; effort?: string }[] = []
  let rejecting = false

  context.mock.method(
    adapter,
    'startTurn',
    async (_threadId: string, text: string, model?: string, effort?: string) => {
      if (rejecting) {
        throw new Error('usage limit reached')
      }

      sent.push({ text, model, effort })

      return { turn: { id: 'task-' + sent.length, status: 'inProgress', items: [] } }
    },
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await gateway.ready()
  const phone = await createClient(gateway.port)

  context.after(() => {
    phone.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await phone.request('device.auth', { token: 'test-only-token' })

  await phone.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: rpc.threadId }

  await phone.request('turn.start', { ...scope, text: '原任务', model: 'old' })

  for (const id of ['first', 'second']) {
    const result = await phone.request('promptQueue.enqueue', {
      ...scope,
      id,
      text: id,
      model: 'old',
    })

    assert.equal(result.error, undefined)
  }

  rpc.emit('notification', 'turn/completed', {
    threadId: scope.threadId,
    turn: { id: 'task-1', status: 'failed', error: { message: 'usage limit reached' }, items: [] },
  })

  const execution = { model: 'new', effort: 'high', fast: true }
  const continuation = { ...scope, ...execution, text: '继续' }

  rejecting = true

  assert.ok((await phone.request('turn.start', continuation)).error)

  assert.equal(runtime.prompts.snapshot(scope.threadId).entries[0].status, 'error')

  rejecting = false

  const continued = await phone.request('turn.start', continuation)

  assert.equal(continued.error, undefined)

  assert.deepEqual(
    runtime.prompts.snapshot(scope.threadId).entries.map(({ model, effort, fast, status, error }) => ({ model, effort, fast, status, error })),
    Array.from({ length: 2 }, () => ({ ...execution, status: 'pending', error: '' })),
  )

  assert.deepEqual(sent.map(({ text }) => text), ['原任务', '继续'])

  const steer = await phone.request('promptQueue.steer', {
    ...scope,
    id: 'first',
    expectedTurnId: 'task-2',
    expectedText: 'first',
  })

  assert.equal(steer.error, undefined)

  rpc.emit('notification', 'turn/completed', {
    threadId: scope.threadId,
    turn: { id: 'task-2', status: 'completed', items: [] },
  })

  await context.waitFor(() => {
    assert.equal(runtime.prompts.snapshot(scope.threadId).entries.length, 0)
  })

  assert.deepEqual(sent.at(-1), { text: 'second', model: 'new', effort: 'high' })
})

for (const completesEarly of [false, true]) {
  test(`启动通知缺失时自动队列仍逐条执行，${completesEarly ? '完成先于启动响应不复活旧任务' : '旧完成事件不提前续发'}`, async (context) => {
    const gateway = new AgentGateway(0, 'test-only-token')
    const rpc = new FixtureRpc()
    const adapter = new CodexAdapter(rpc)
    const runtime = new AgentRuntime(
      adapter,
      rpc,
      new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
      gateway,
    )
    const sent: string[] = []

    context.mock.method(
      adapter,
      'startTurn',
      async (threadId: string, text: string) => {
        sent.push(text)
        const turn = {
          id: 'ordered-' + sent.length,
          status: 'inProgress',
          items: [],
        }

        if (completesEarly && sent.length === 2) {
          rpc.emit('notification', 'turn/completed', {
            threadId,
            turn: { ...turn, status: 'completed' },
          })
        }

        return { turn }
      },
    )

    gateway.listen((message, client) => runtime.handle(message, client))

    await new Promise<void>((resolve) => setImmediate(resolve))
    const phone = await createClient(gateway.port)

    context.after(() => {
      phone.socket.terminate()

      runtime.attachments.close()

      gateway.close()
    })

    await phone.request('device.auth', { token: 'test-only-token' })

    await phone.request('thread.start', { projectId: 'project' })
    const scope = { projectId: 'project', threadId: 'thread-1' }

    await phone.request('turn.start', { ...scope, text: '原任务' })

    for (const id of ['第一条', '第二条']) {
      await phone.request('promptQueue.enqueue', { ...scope, id, text: id })
    }

    assert.deepEqual(sent, ['原任务'])

    rpc.emit('notification', 'turn/completed', {
      threadId: scope.threadId,
      turn: { id: 'ordered-1', status: 'completed', items: [] },
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(
      sent,
      completesEarly ? ['原任务', '第一条', '第二条'] : ['原任务', '第一条'],
    )

    rpc.emit('notification', 'turn/completed', {
      threadId: scope.threadId,
      turn: { id: 'ordered-1', status: 'completed', items: [] },
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(sent.length, completesEarly ? 3 : 2)

    assert.match(
      (await phone.request('turn.start', { ...scope, text: '不能并发' })).error
        ?.message || '',
      new RegExp('尚未结束'),
    )

    if (!completesEarly) {
      rpc.emit('notification', 'turn/completed', {
        threadId: scope.threadId,
        turn: { id: 'ordered-2', status: 'completed', items: [] },
      })

      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    assert.deepEqual(sent, ['原任务', '第一条', '第二条'])

    assert.equal(runtime.prompts.snapshot(scope.threadId).entries.length, 0)

    assert.equal(
      (
        await phone.request('turn.steer', {
          ...scope,
          expectedTurnId: 'ordered-3',
          text: '仍可手动引导',
        })
      ).error,
      undefined,
    )
  })
}

for (const status of ['completed', 'interrupted', 'failed'] as const) {
  test(`切到其他会话后仅收到空闲通知，电脑按原任务的 ${status} 状态处理队列`, async (context) => {
    const gateway = new AgentGateway(0, 'test-only-token')
    const rpc = new FixtureRpc()
    const runtime = new AgentRuntime(
      new CodexAdapter(rpc),
      rpc,
      new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
      gateway,
    )

    gateway.listen((message, client) => runtime.handle(message, client))

    await gateway.ready()
    const phone = await createClient(gateway.port)

    context.after(() => {
      phone.socket.terminate()

      runtime.attachments.close()

      gateway.close()
    })

    await phone.request('device.auth', { token: 'test-only-token' })

    await phone.request('thread.start', { projectId: 'project' })
    const scope = { projectId: 'project', threadId: 'thread-1' }
    const started = await phone.request('turn.start', {
      ...scope,
      text: '原任务',
    })

    assert.equal(started.error, undefined)

    const queued = await phone.request('promptQueue.enqueue', {
      ...scope,
      id: 'background-follow-up',
      text: '后台引导',
    })

    assert.equal(queued.error, undefined)

    assert.equal(
      runtime.prompts.snapshot(scope.threadId).entries[0].status,
      'pending',
    )

    const other = await phone.request('thread.resume', {
      ...scope,
      threadId: 'other-thread',
    })

    assert.equal(other.error, undefined)

    rpc.historyTurns = [{ id: 'turn-1', status, items: [] }]

    rpc.threadStatus = { type: 'idle' }

    rpc.emit('notification', 'thread/status/changed', {
      threadId: scope.threadId,
      status: rpc.threadStatus,
    })

    await phone.request('device.status')

    const queue = runtime.prompts.snapshot(scope.threadId)

    if (status === 'completed') {
      assert.equal(rpc.turns, 2)

      assert.equal(queue.entries.length, 0)
    } else {
      assert.equal(rpc.turns, 1)

      assert.equal(queue.entries[0].status, 'error')
    }

    rpc.emit('notification', 'turn/completed', {
      threadId: scope.threadId,
      turn: rpc.historyTurns[0],
    })

    await phone.request('device.status')

    assert.equal(rpc.turns, status === 'completed' ? 2 : 1)

    assert.equal(
      phone.events.filter(
        (event) =>
          event.action === 'thread.status' &&
          (event.payload as { status?: string }).status === status,
      ).length,
      1,
    )

    assert.equal(
      phone.events.some((event) => event.action === 'turn.completed'),
      false,
    )
  })
}

test('手机断线后 PC 顺序执行引导，重连获取剩余队列，压缩期间新增内容保留在队尾', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
    undefined,
    new AttachmentStore(
      join(mkdtempSync(join(tmpdir(), 'codex-queued-files-')), 'attachments'),
    ),
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const phone = await createClient(gateway.port)

  context.after(() => {
    phone.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await phone.request('device.auth', { token: 'test-only-token' })

  await phone.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }

  await phone.request('turn.start', { ...scope, text: '正在执行' })

  const upload = await phone.request('attachment.begin', {
    projectId: 'project',
    name: 'queued.txt',
    size: 5,
    mime: 'text/plain',
  })
  const attachmentId = (upload.payload as { id: string }).id

  await phone.request('attachment.chunk', {
    projectId: 'project',
    id: attachmentId,
    offset: 0,
    data: 'aGVsbG8=',
  })

  await phone.request('attachment.finish', {
    projectId: 'project',
    id: attachmentId,
  })

  await phone.request('promptQueue.enqueue', {
    ...scope,
    id: 'a',
    text: '第一条',
    attachmentIds: [attachmentId],
  })

  await phone.request('promptQueue.enqueue', {
    ...scope,
    id: 'b',
    text: '第二条',
  })

  assert.equal(rpc.turns, 1)

  phone.socket.terminate()

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'turn-1', status: 'completed', items: [] },
  })

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(rpc.turns, 2)

  assert.equal(
    runtime.attachments.queued('project', [attachmentId])[0].name,
    'queued.txt',
  )

  assert.deepEqual(
    runtime.prompts.snapshot('thread-1').entries.map((entry) => entry.id),
    ['b'],
  )
  const reconnect = await createClient(gateway.port)

  context.after(() => reconnect.socket.terminate())

  await reconnect.request('device.auth', { token: 'test-only-token' })
  const restored = await reconnect.request('thread.resume', scope)

  assert.equal(
    (restored.payload as { promptQueue: RemotePromptQueue }).promptQueue
      .entries[0].id,
    'b',
  )

  await reconnect.request('promptQueue.enqueue', {
    ...scope,
    id: 'a',
    text: '第一条',
  })

  assert.equal(runtime.prompts.snapshot('thread-1').entries.length, 1)

  rpc.emit('notification', 'item/started', {
    threadId: 'thread-1',
    turnId: 'turn-1',
    item: { id: 'compact', type: 'contextCompaction' },
  })

  assert.equal(
    (
      await reconnect.request('promptQueue.enqueue', {
        ...scope,
        id: 'c',
        text: '压缩时新增',
      })
    ).error,
    undefined,
  )

  assert.deepEqual(
    runtime.prompts.snapshot('thread-1').entries.map((entry) => entry.id),
    ['b', 'c'],
  )

  assert.equal(rpc.turns, 2)

  rpc.emit('notification', 'thread/compacted', {
    threadId: 'thread-1',
    turnId: 'turn-1',
  })

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'turn-1', status: 'completed', items: [] },
  })

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(rpc.turns, 3)

  assert.deepEqual(
    runtime.prompts.snapshot('thread-1').entries.map((entry) => entry.id),
    ['c'],
  )

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'turn-1', status: 'completed', items: [] },
  })

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(rpc.turns, 4)

  assert.equal(runtime.prompts.snapshot('thread-1').entries.length, 0)
  const texts = rpc.requests
    .filter((request) => request.method === 'turn/start')
    .map(
      (request) =>
        (request.params as { input: { text: string }[] }).input[0].text,
    )

  assert.deepEqual(
    texts.map((text) => text.split('\n')[0]),
    ['正在执行', '第一条', '第二条', '压缩时新增'],
  )
})

test('CLI 结构化提问可恢复并直接回答，验证选项和会话归属，已解决的问题不重复应答', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const phone = await createClient(gateway.port)

  context.after(() => {
    phone.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await phone.request('device.auth', { token: 'test-only-token' })

  await phone.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }

  rpc.emit('serverRequest', {
    id: 77,
    method: 'item/tool/requestUserInput',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'q-item',
      questions: [
        {
          id: 'usage',
          header: '用途',
          question: '指纹用于哪里？',
          options: [
            { label: '打开 App', description: '验证后进入' },
            { label: '发送前', description: '提交前验证' },
          ],
        },
      ],
    },
  })
  const restored = await phone.request('thread.resume', scope)

  assert.equal(
    (restored.payload as { questions: RemoteInputRequest[] }).questions[0].id,
    '77',
  )

  assert.ok(
    (
      await phone.request('input.response', {
        ...scope,
        id: '77',
        answers: { usage: { answers: ['打开 App', '发送前'] } },
      })
    ).error,
  )

  assert.equal(rpc.answers.length, 0)

  assert.equal(
    (
      await phone.request('input.response', {
        ...scope,
        id: '77',
        answers: { usage: { answers: ['打开 App'] } },
      })
    ).error,
    undefined,
  )

  assert.deepEqual(JSON.parse(JSON.stringify(rpc.answers[0])), {
    id: 77,
    result: { answers: { usage: { answers: ['打开 App'] } } },
  })

  assert.ok(
    (
      await phone.request('input.response', {
        ...scope,
        id: '77',
        answers: { usage: { answers: ['打开 App'] } },
      })
    ).error,
  )

  assert.equal(rpc.answers.length, 1)
})

test('空闲快照补齐丢失的压缩完成状态，读取期间新任务事件不能被旧快照清除', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)
  const runtime = new AgentRuntime(
    adapter,
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )
  const client = {
    threads: new Set<string>(),
    socket: {} as WebSocket,
    authenticated: true,
    alive: true,
  } satisfies AgentClient
  const scope = { projectId: 'project', threadId: 'thread-1' }
  const request = (
    action: string,
    payload: Record<string, unknown>,
  ): RemoteMessage => ({ version: 1, type: 'request', action, payload })

  context.after(() => {
    runtime.attachments.close()

    gateway.close()
  })

  await runtime.handle(
    request('thread.start', { projectId: 'project' }),
    client,
  )

  await runtime.handle(
    request('turn.start', { ...scope, text: '运行中' }),
    client,
  )

  rpc.emit('notification', 'item/started', {
    threadId: 'thread-1',
    turnId: 'turn-1',
    item: { id: 'compact', type: 'contextCompaction' },
  })
  const snapshot = {
    thread: {
      id: 'thread-1',
      cwd: rpc.cwd,
      status: { type: 'idle' },
      turns: [
        {
          id: 'turn-1',
          status: 'completed',
          items: [
            { id: 'compact', type: 'contextCompaction', status: 'completed' },
          ],
        },
      ],
    },
  }
  const read = context.mock.method(adapter, 'readThread', async () => snapshot)
  const finished = (await runtime.handle(
    request('thread.resume', scope),
    client,
  )) as { activeTurnId: string; compacting: boolean }

  assert.equal(finished.activeTurnId, '')

  assert.equal(finished.compacting, false)
  let release!: () => void

  read.mock.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      release = resolve
    })

    return snapshot
  })
  const delayed = runtime.handle(request('thread.resume', scope), client)

  rpc.emit('notification', 'turn/started', {
    threadId: 'thread-1',
    turn: { id: 'newer', status: 'inProgress', items: [] },
  })

  rpc.emit('notification', 'item/started', {
    threadId: 'thread-1',
    turnId: 'newer',
    item: { id: 'new-compact', type: 'contextCompaction' },
  })

  release()
  const received = (await delayed) as {
    activeTurnId: string
    compacting: boolean
  }

  assert.equal(received.activeTurnId, 'newer')

  assert.equal(received.compacting, true)

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'newer', status: 'completed', items: [] },
  })
  const beforeManual = runtime.handle(request('thread.resume', scope), client)

  context.mock.method(adapter, 'compactThread', async () => ({}))

  await runtime.handle(request('thread.compact', scope), client)

  release()
  const staleIdle = (await beforeManual) as { compacting: boolean }

  assert.equal(staleIdle.compacting, true)

  await assert.rejects(
    runtime.handle(
      request('turn.start', { ...scope, text: '不能抢先发送' }),
      client,
    ),
    new RegExp('正在压缩上下文'),
  )
})

test('主动压缩后手机断开重连，空闲快照收尾过期轮次；旧协议完成轮也解除压缩', async (context) => {
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)
  const gateway = new AgentGateway(0, 'test-only-token')
  const runtime = new AgentRuntime(
    adapter,
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )
  let snapshot: CodexThreadResponse = {
    thread: {
      id: 'thread-1',
      cwd: rpc.cwd,
      status: { type: 'idle' },
      turns: [],
    },
  }

  context.mock.method(adapter, 'readThread', async () => snapshot)

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const first = await createClient(gateway.port)

  context.after(() => {
    first.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })
  const scope = { projectId: 'project', threadId: 'thread-1' }

  await first.request('device.auth', { token: 'test-only-token' })

  await first.request('thread.resume', scope)

  await first.request('thread.compact', scope)

  rpc.emit('notification', 'item/started', {
    threadId: 'thread-1',
    turnId: 'compact-turn',
    item: { id: 'manual-item', type: 'contextCompaction' },
  })

  snapshot = {
    thread: {
      id: 'thread-1',
      cwd: rpc.cwd,
      status: { type: 'active' },
      turns: [
        {
          id: 'compact-turn',
          status: 'inProgress',
          items: [
            {
              id: 'manual-item',
              type: 'contextCompaction',
              status: 'inProgress',
            },
          ],
        },
      ],
    },
  }
  const running = await first.request('thread.resume', scope)

  assert.equal((running.payload as { compacting: boolean }).compacting, true)

  first.socket.terminate()

  snapshot.thread.status = { type: 'idle' }

  const second = await createClient(gateway.port)

  context.after(() => second.socket.terminate())

  await second.request('device.auth', { token: 'test-only-token' })
  const resumed = await second.request('thread.resume', scope)
  const result = resumed.payload as {
    compacting: boolean
    activeTurnId: string
    thread: {
      running: boolean
      turns: { status: string; items: { status: string }[] }[]
    }
  }

  assert.equal(result.compacting, false)

  assert.equal(result.activeTurnId, '')

  assert.equal(result.thread.running, false)

  assert.equal(result.thread.turns[0].status, 'completed')

  assert.equal(result.thread.turns[0].items[0].status, 'completed')

  assert.equal((await second.request('thread.compact', scope)).error, undefined)

  snapshot.thread.status = undefined

  snapshot.thread.turns![0].status = 'completed'
  const legacy = await second.request('thread.resume', scope)

  assert.equal((legacy.payload as { compacting: boolean }).compacting, false)

  assert.equal(
    (await second.request('turn.start', { ...scope, text: '压缩后的消息' }))
      .error,
    undefined,
  )
})

test('RPC 支持同步响应、错误拒绝、服务器审批与进程退出清理', async () => {
  const rpc = new CodexRpcClient()
  const input = new Writable({
    /**
     * 立即返回响应，用于验证先注册等待项后写入的时序。
     * @param chunk 标准输入中写入的 JSON 数据缓冲区。
     * @param _encoding 流写入时传入的字符编码。
     * @param callback 通知流完成当前写入的回调函数。
     */
    write(chunk, _encoding, callback) {
      const request = JSON.parse(chunk.toString())

      if (request.method === 'success') {
        rpc.handleLine(JSON.stringify({ id: request.id, result: { ok: true } }))
      } else if (request.method === 'failure') {
        rpc.handleLine(
          JSON.stringify({ id: request.id, error: { message: '初始化失败' } }),
        )
      }

      callback()
    },
  })

  rpc.attachInput(input)

  assert.deepEqual(await rpc.request('success'), { ok: true })

  await assert.rejects(rpc.request('failure'), new RegExp('初始化失败'))

  const approval = once(rpc, 'serverRequest')

  rpc.handleLine(
    JSON.stringify({
      id: 1,
      method: 'item/fileChange/requestApproval',
      params: {},
    }),
  )

  assert.equal((await approval)[0].method, 'item/fileChange/requestApproval')

  const pending = rpc.request('pending')

  rpc.dispose('测试进程退出')

  await assert.rejects(pending, new RegExp('测试进程退出'))
})

test('移除项目通过真实网关同步多客户端，保留归档访问，重新加入广播恢复', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const registry = new ProjectRegistry([
    { id: 'project', name: '测试', path: rpc.cwd },
  ])
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
  )

  gateway.listen((request, client) => runtime.handle(request, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const first = await createClient(gateway.port)
  const second = await createClient(gateway.port)

  context.after(() => {
    first.socket.terminate()

    second.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  for (const phone of [first, second]) {
    await phone.request('device.auth', { token: 'test-only-token' })
  }
  const status = await first.request('device.status')

  assert.ok(
    (status.payload as { capabilities: string[] }).capabilities.includes(
      'project.remove',
    ),
  )
  const removed = await first.request('project.remove', {
    projectId: 'project',
  })

  assert.equal(removed.error, undefined)

  assert.deepEqual(removed.payload, [])

  assert.deepEqual(
    (await second.request('project.list', { forceReload: true })).payload,
    [],
  )

  assert.ok(second.events.some((event) => event.action === 'projects.changed'))
  const archives = await second.request('thread.archiveList')

  assert.equal(
    (archives.payload as { threads: RemoteConversation[] }).threads[0]
      .projectId,
    'project',
  )

  assert.deepEqual(registry.list(), [])

  assert.equal(
    (
      await second.request('thread.archiveRead', {
        projectId: 'project',
        threadId: 'thread-1',
      })
    ).error,
    undefined,
  )
  const restored = await first.request('project.add', {
    path: rpc.cwd,
    name: '恢复',
  })

  assert.equal((restored.payload as { id: string }).id, 'project')

  await second.request('project.list')

  assert.equal(
    second.events.filter((event) => event.action === 'projects.changed').length,
    2,
  )
})

test('后台引导发送与取回广播缓存标识，重连可查询剩余标识', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )

  gateway.listen((request, client) => runtime.handle(request, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const first = await createClient(gateway.port)
  const observer = await createClient(gateway.port)

  context.after(() => {
    first.socket.terminate()

    observer.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  for (const phone of [first, observer]) {
    await phone.request('device.auth', { token: 'test-only-token' })
  }

  await first.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }

  await first.request('turn.start', { ...scope, text: '正在执行' })

  await first.request('promptQueue.enqueue', {
    ...scope,
    id: 'local-cached',
    text: '待发送',
  })

  const pending = await observer.request('device.status')

  assert.deepEqual(
    (pending.payload as { pendingPromptIds: string[] }).pendingPromptIds,
    ['local-cached'],
  )

  assert.deepEqual(
    observer.events
      .filter((event) => event.action === 'promptQueue.changed')
      .at(-1)?.payload,
    { ...scope, ids: ['local-cached'] },
  )

  assert.equal(
    observer.events.some((event) => event.action === 'promptQueue.updated'),
    false,
  )

  const taken = await first.request('promptQueue.take', {
    ...scope,
    id: 'local-cached',
    expectedText: '待发送',
  })

  assert.equal(taken.error, undefined)
  const status = await observer.request('device.status')

  assert.deepEqual(
    (status.payload as { pendingPromptIds: string[] }).pendingPromptIds,
    [],
  )

  assert.deepEqual(
    observer.events
      .filter((event) => event.action === 'promptQueue.changed')
      .at(-1)?.payload,
    { ...scope, ids: [] },
  )

  await first.request('promptQueue.enqueue', {
    ...scope,
    id: 'executed',
    text: '自动发送',
  })

  rpc.emit('notification', 'turn/completed', {
    threadId: scope.threadId,
    turn: { id: 'turn-1', status: 'completed', items: [] },
  })

  await new Promise<void>((resolve) => setImmediate(resolve))
  const completed = await observer.request('device.status')

  assert.equal(rpc.turns, 2)

  assert.deepEqual(
    (completed.payload as { pendingPromptIds: string[] }).pendingPromptIds,
    [],
  )

  assert.deepEqual(
    observer.events
      .filter((event) => event.action === 'promptQueue.changed')
      .at(-1)?.payload,
    { ...scope, ids: [] },
  )
})

test('手动获取覆盖空闲会话；普通读取不覆盖，缺失来源、跨项目和运行中拒绝覆盖', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const history = new DesktopHistorySync(
    resolve('desktop-fixture'),
    resolve('cli-fixture'),
  )
  const adapter = new CodexAdapter(rpc, history)
  const runtime = new AgentRuntime(
    adapter,
    rpc,
    new ProjectRegistry([
      { id: 'project', name: '测试', path: rpc.cwd },
      { id: 'other', name: '其他', path: resolve(rpc.cwd, '..') },
    ]),
    gateway,
  )
  const copies: (string | undefined)[] = []
  let desktopAvailable = true
  let subscribedClient: AgentClient | undefined

  context.mock.method(history, 'decorateThreads', async () => {})

  context.mock.method(history, 'claim', async () => {})

  context.mock.method(history, 'hasDesktopThread', async () => desktopAvailable)

  context.mock.method(history, 'sync', async (threadId?: string) => {
    copies.push(threadId)

    if (threadId) {
      assert.equal(rpc.loadedThreadIds.has(threadId), false)

      rpc.historyTurns = [
        {
          id: 'desktop-turn',
          status: 'completed',
          items: [
            { id: 'desktop-user', type: 'userMessage', text: '桌面最新内容' },
          ],
        },
      ]
    }

    return 1
  })

  gateway.listen((message, client) => {
    subscribedClient = client

    return runtime.handle(message, client)
  })

  await gateway.ready()
  const client = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await client.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }

  assert.ok(
    (
      await client.request('thread.resume', {
        ...scope,
        projectId: 'other',
        forceReload: true,
      })
    ).error,
  )

  assert.deepEqual(copies, [])

  await client.request('thread.resume', scope)

  assert.deepEqual(copies, [])

  rpc.threadStatus = { type: 'idle' }

  rpc.historyTurns = [{ id: 'stale', status: 'inProgress', items: [] }]

  const start = rpc.requests.length
  const refreshed = await client.request('thread.resume', {
    ...scope,
    forceReload: true,
  })

  assert.equal(refreshed.error, undefined)

  const snapshot = refreshed.payload as {
    thread: RemoteConversation
    forceReloaded: boolean
  }

  assert.equal(snapshot.forceReloaded, true)

  assert.equal(snapshot.thread.turns[0].items[0].text, '桌面最新内容')

  assert.deepEqual(
    rpc.requests.slice(start).map((request) => request.method),
    [
      'thread/read',
      'thread/unsubscribe',
      'thread/loaded/list',
      'thread/read',
      'thread/resume',
    ],
  )

  assert.equal(rpc.loadedThreadIds.has('thread-1'), true)

  desktopAvailable = false
  const missing = await client.request('thread.resume', {
    ...scope,
    threadId: 'missing',
    forceReload: true,
  })

  assert.match(
    missing.error?.message || '',
    new RegExp('未找到该会话的桌面历史'),
  )

  assert.deepEqual([...(subscribedClient?.threads || [])], ['thread-1'])

  assert.equal(rpc.loadedThreadIds.has('missing'), false)

  assert.deepEqual(copies, ['thread-1'])

  desktopAvailable = true

  rpc.threadStatus = undefined

  await client.request('turn.start', { ...scope, text: '继续开发' })
  const running = await client.request('thread.resume', {
    ...scope,
    forceReload: true,
  })

  assert.match(running.error?.message || '', new RegExp('正在运行'))
  const live = await client.request('thread.resume', scope)

  assert.equal(
    (live.payload as { activeTurnId: string }).activeTurnId,
    'turn-1',
  )

  assert.deepEqual(copies, ['thread-1'])

  await client.request('project.list', { forceReload: true })

  assert.deepEqual(copies, ['thread-1', undefined])
})

test('刷新历史不误停队列，新任务和缺失启动通知后的输入都不继承空队列暂停', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)
  const runtime = new AgentRuntime(
    adapter,
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )

  context.mock.method(runtime.prompts, 'wake', () => {})

  context.mock.method(adapter, 'reloadThread', async () => {
    runtime.prompts.enqueue({
      id: 'during-reload',
      projectId: 'project',
      threadId: 'thread-1',
      text: '覆盖期间保留队列',
      attachments: [],
      status: 'pending',
      error: '',
      settings: {
        customInstructions: '',
        emailEnabled: false,
        emailAddress: '',
      },
    })

    rpc.emit('notification', 'thread/status/changed', {
      threadId: 'thread-1',
      status: { type: 'notLoaded' },
    })

    return true
  })

  gateway.listen((message, client) => runtime.handle(message, client))

  await gateway.ready()
  const client = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await client.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }
  const refreshed = await client.request('thread.resume', {
    ...scope,
    forceReload: true,
  })

  assert.equal(refreshed.error, undefined)

  assert.equal(
    runtime.prompts.snapshot('thread-1').entries[0].status,
    'pending',
  )

  runtime.prompts.update('thread-1', 'during-reload', false)

  rpc.emit('notification', 'thread/status/changed', {
    threadId: 'thread-1',
    status: { type: 'notLoaded' },
  })

  await client.request('turn.start', { ...scope, text: '新任务' })

  const queued = await client.request('promptQueue.enqueue', {
    ...scope,
    id: 'new-input',
    text: '等待新任务结束',
  })

  assert.equal(queued.error, undefined)

  assert.equal(
    runtime.prompts.snapshot('thread-1').entries[0].status,
    'pending',
  )

  runtime.prompts.update('thread-1', 'new-input', false)

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'turn-1', status: 'interrupted', items: [] },
  })
  const request = rpc.request.bind(rpc)

  context.mock.method(
    rpc,
    'request',
    async (method: string, params: unknown) => {
      if (method === 'turn/start') {
        return {
          turn: { id: 'no-notification', status: 'inProgress', items: [] },
        }
      }

      return request(method, params)
    },
  )

  await client.request('turn.start', { ...scope, text: '启动通知丢失的新任务' })

  await client.request('promptQueue.enqueue', {
    ...scope,
    id: 'without-notification',
    text: '仍应正常排队',
  })

  assert.equal(
    runtime.prompts.snapshot('thread-1').entries[0].status,
    'pending',
  )
})

test('覆盖失败后保留错误且允许重试，覆盖进行时拒绝同会话提交和重复覆盖', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const history = new DesktopHistorySync(
    resolve('desktop-fixture'),
    resolve('cli-fixture'),
  )
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc, history),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )
  let release!: () => void
  let started!: () => void
  const pendingCopy = new Promise<void>((resolve) => {
    release = resolve
  })
  const copying = new Promise<void>((resolve) => {
    started = resolve
  })
  let failed = true

  context.mock.method(history, 'decorateThreads', async () => {})

  context.mock.method(history, 'claim', async () => {})

  context.mock.method(history, 'hasDesktopThread', async () => true)

  context.mock.method(history, 'sync', async () => {
    if (failed) {
      started()

      await pendingCopy

      throw new Error('桌面日志尚未写完')
    }

    return 1
  })

  gateway.listen((message, client) => runtime.handle(message, client))

  await gateway.ready()
  const client = await createClient(gateway.port)

  context.after(() => {
    release()

    client.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await client.request('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }
  const refreshing = client.request('thread.resume', {
    ...scope,
    forceReload: true,
  })

  await copying

  assert.match(
    (
      await client.request('turn.start', {
        ...scope,
        text: '不能在覆盖期间提交',
      })
    ).error?.message || '',
    new RegExp('正在刷新'),
  )

  assert.match(
    (await client.request('thread.resume', { ...scope, forceReload: true }))
      .error?.message || '',
    new RegExp('正在刷新'),
  )

  release()

  assert.match((await refreshing).error?.message || '', new RegExp('尚未写完'))

  assert.equal(rpc.turns, 0)

  failed = false
  let resumeStarted!: () => void
  let resumeReleased!: () => void
  const resuming = new Promise<void>((resolve) => {
    resumeStarted = resolve
  })
  const pendingResume = new Promise<void>((resolve) => {
    resumeReleased = resolve
  })

  context.after(() => resumeReleased())

  rpc.onResume = async () => {
    resumeStarted()

    await pendingResume
  }

  const retry = client.request('thread.resume', {
    ...scope,
    forceReload: true,
  })

  await resuming

  assert.match(
    (await client.request('thread.resume', { ...scope, forceReload: true }))
      .error?.message || '',
    new RegExp('正在刷新'),
  )

  resumeReleased()
  const retried = await retry

  assert.equal(retried.error, undefined)

  assert.equal(
    (retried.payload as { forceReloaded: boolean }).forceReloaded,
    true,
  )

  assert.equal(rpc.loadedThreadIds.has('thread-1'), true)
})

test('等待 Codex 真实缓存卸载后才能复制，CLI 自建会话跳过覆盖', async (context) => {
  const rpc = new FixtureRpc()
  const history = new DesktopHistorySync(
    resolve('desktop-fixture'),
    resolve('cli-fixture'),
  )
  const adapter = new CodexAdapter(rpc, history)
  let probes = 0
  let copies = 0
  const original = rpc.request.bind(rpc)

  context.mock.method(
    history,
    'hasDesktopThread',
    async (id: string) => id === 'desktop',
  )

  context.mock.method(history, 'sync', async () => {
    assert.equal(probes, 2)

    copies++

    return 1
  })

  context.mock.method(
    rpc,
    'request',
    async (method: string, params: unknown) => {
      if (method === 'thread/loaded/list') {
        probes++

        return { data: probes === 1 ? ['desktop'] : [] }
      }

      return original(method, params)
    },
  )

  assert.equal(await adapter.reloadThread('cli-only'), false)

  assert.equal(rpc.requests.length, 0)

  assert.equal(await adapter.reloadThread('desktop'), true)

  assert.equal(copies, 1)

  context.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })

  context.mock.method(
    rpc,
    'request',
    async (method: string, params: unknown) => {
      if (method === 'thread/loaded/list') {
        context.mock.timers.tick(10_000)

        return { data: ['desktop'] }
      }

      return original(method, params)
    },
  )

  await assert.rejects(adapter.reloadThread('desktop'), new RegExp('尚未关闭'))

  assert.equal(copies, 1)
})

class FixtureRpc extends CodexRpcClient {
  cwd = resolve(process.cwd())
  threadId = 'thread-1'
  turns = 0
  resetCount = 2
  resetKeys = new Set<string>()
  writerBlocked = false
  historyTurns: CodexTurn[] = []
  threadStatus?: CodexThreadResponse['thread']['status']
  steerFails = false
  onSteer?: () => Promise<void>
  onResume?: () => Promise<void>
  onSkills?: () => void
  skillPath?: string
  answers: unknown[] = []
  requests: { method: string; params: unknown }[] = []
  loadedThreadIds = new Set<string>()

  /**
   * 模拟 Codex 边界，保留真实网关和业务运行时。
   * @param method 被请求的 Codex 方法名称。
   * @param params 被请求的参数对象。
   */
  override async request<T>(method: string, params: unknown = {}): Promise<T> {
    const payload = params as { threadId?: string; text?: string }

    this.requests.push({ method, params })

    if (method === 'thread/name/set' || method === 'thread/archive') {
      return {} as T
    }

    if (method === 'thread/start') {
      this.loadedThreadIds.add(this.threadId)

      return { thread: { id: this.threadId, cwd: this.cwd, turns: [] } } as T
    }

    if (method === 'thread/unsubscribe') {
      this.loadedThreadIds.delete(payload.threadId || '')

      return { status: 'unsubscribed' } as T
    }

    if (method === 'thread/loaded/list') {
      return { data: [...this.loadedThreadIds] } as T
    }

    if (method === 'thread/resume' && this.writerBlocked) {
      throw new Error('thread thread-1 already has an active writer')
    }

    if (method === 'thread/read' || method === 'thread/resume') {
      if (method === 'thread/resume') {
        await this.onResume?.()

        this.loadedThreadIds.add(payload.threadId || '')
      }

      return {
        thread: {
          id: payload.threadId,
          cwd: this.cwd,
          status: this.threadStatus,
          turns: this.historyTurns,
        },
      } as T
    }

    if (method === 'thread/list') {
      return {
        data: [{ id: 'thread-1', cwd: this.cwd, name: '历史会话', turns: [] }],
        nextCursor: null,
      } as T
    }

    if (method === 'turn/start') {
      this.turns++
      const turn = { id: 'turn-1', status: 'inProgress', items: [] }

      this.emit('notification', 'turn/started', {
        threadId: payload.threadId,
        turn,
      })

      return { turn } as T
    }

    if (method === 'turn/steer') {
      if (this.steerFails) {
        throw new Error('Codex 拒绝了引导')
      }

      await this.onSteer?.()

      return { turnId: 'turn-1' } as T
    }

    if (method === 'thread/compact/start') {
      this.emit('notification', 'turn/started', {
        threadId: payload.threadId,
        turn: { id: 'compact-turn', status: 'inProgress', items: [] },
      })

      return {} as T
    }

    if (method === 'skills/list') {
      this.onSkills?.()

      return {
        data: [
          {
            cwd: this.cwd,
            skills: [
              {
                name: 'frontend-code-zip',
                description: '打包前端源码',
                path:
                  this.skillPath ||
                  resolve(this.cwd, 'skills/frontend-code-zip/SKILL.md'),
                enabled: true,
              },
              {
                name: 'disabled-skill',
                description: '已禁用技能',
                path: resolve(this.cwd, 'skills/disabled/SKILL.md'),
                enabled: false,
              },
            ],
            errors: [],
          },
        ],
      } as T
    }

    if (method === 'turn/interrupt') {
      this.emit('notification', 'turn/completed', {
        threadId: payload.threadId,
        turn: { id: 'turn-1', status: 'interrupted', items: [] },
      })

      return {} as T
    }

    if (method === 'account/rateLimitResetCredit/consume') {
      const key = (params as { idempotencyKey: string }).idempotencyKey

      if (this.resetKeys.has(key)) {
        return { outcome: 'alreadyRedeemed' } as T
      }

      if (!this.resetCount) {
        return { outcome: 'noCredit' } as T
      }

      this.resetCount--

      this.resetKeys.add(key)

      return { outcome: 'reset' } as T
    }

    if (method === 'account/rateLimits/read') {
      return {
        rateLimitResetCredits: { availableCount: this.resetCount },
        rateLimitsByLimitId: {
          codex: {
            limitId: 'codex',
            primary: {
              usedPercent: 25,
              windowDurationMins: 300,
              resetsAt: 1800000000,
            },
          },
          reserve: {
            limitId: 'reserve',
            primary: {
              usedPercent: 40,
              windowDurationMins: 10080,
              resetsAt: 1800000001,
            },
          },
        },
      } as T
    }

    throw new Error('未实现的测试方法：' + method)
  }

  /**
   * 保存手机返回的审批决定。
   * @param id Codex 审批请求标识。
   * @param result 手机返回的审批结果。
   */
  override respond(id: string | number, result: unknown) {
    this.answers.push({ id, result })
  }
}

test('后台旧会话读取迟到时不能覆盖用户刚切换的订阅', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)
  const runtime = new AgentRuntime(
    adapter,
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试项目', path: rpc.cwd }]),
    gateway,
  )
  const client = {
    socket: {} as WebSocket,
    authenticated: true,
    threads: new Set<string>(),
    alive: true,
  } satisfies AgentClient
  let finish!: () => void

  context.after(() => gateway.close())

  context.mock.method(adapter, 'readThread', async (id: string) => {
    if (id === 'old') {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    }

    return { thread: { id, cwd: rpc.cwd, turns: [] } }
  })
  const request = (threadId: string): RemoteMessage => ({
    version: 1,
    type: 'request',
    action: 'thread.resume',
    payload: { projectId: 'project', threadId },
  })
  const old = runtime.handle(request('old'), client)

  await runtime.handle(request('new'), client)

  finish()

  await old

  assert.deepEqual([...client.threads], ['new'])
})

test('电脑电量和温度通过真实网关认证读取和推送，Codex 退出后仍可读取', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const battery = new ComputerBattery(
    (value) => {
      gateway.broadcast('device.battery.changed', value)
    },
    async () => normalizeWindowsBattery({ percent: 20, flags: 2, ac: 0 }),
  )
  const temperature = new ComputerTemperature(
    (value) => gateway.broadcast('device.temperature.changed', value),
    async () =>
      normalizeWindowsTemperature([
        { source: 'acpi', id: 'zone', name: 'zone', parent: '', value: 3192 },
      ]),
    temperaturePolicy({}),
  )
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试项目', path: rpc.cwd }]),
    gateway,
    undefined,
    undefined,
    undefined,
    battery,
    undefined,
    temperature,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const client = await createClient(gateway.port)
  const unauthorized = await createClient(gateway.port)
  const unauthorizedTemperature = await createClient(gateway.port)

  context.after(() => {
    battery.stop()

    temperature.stop()

    client.socket.terminate()

    unauthorized.socket.terminate()

    unauthorizedTemperature.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  assert.ok((await unauthorized.request('device.battery')).error)

  assert.ok((await unauthorizedTemperature.request('device.temperature')).error)

  await client.request('device.auth', { token: 'test-only-token' })
  const reply = await client.request('device.battery')

  assert.equal((reply.payload as { percent: number }).percent, 20)
  const thermal = await client.request('device.temperature')

  assert.equal((thermal.payload as { celsius: number }).celsius, 46.1)

  assert.ok(
    client.events.some(
      (event) => event.action === 'device.temperature.changed',
    ),
  )

  assert.equal(
    client.events.filter((event) => event.action === 'device.battery.changed')
      .length,
    1,
  )

  assert.equal(unauthorized.events.length, 0)

  assert.equal(unauthorizedTemperature.events.length, 0)

  rpc.emit('offline', '测试 Codex 退出')

  assert.equal(
    ((await client.request('device.status')).payload as { message: string })
      .message,
    '测试 Codex 退出',
  )

  assert.equal((await client.request('device.battery')).error, undefined)

  assert.equal((await client.request('device.temperature')).error, undefined)

  rpc.emit('online')

  assert.equal(
    ((await client.request('device.status')).payload as { message?: string })
      .message,
    undefined,
  )
})

test('新会话历史尚未落盘也能应用个性化提示词并发送，完成邮件只发一次', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const sent: { to: string; text: string }[] = []
  const mail = new CompletionMail(
    async (content) => {
      sent.push(content)
    },
    () => true,
  )
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试项目', path: rpc.cwd }]),
    gateway,
    undefined,
    undefined,
    mail,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const client = await createClient(gateway.port)
  const observer = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    observer.socket.terminate()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await observer.request('device.auth', { token: 'test-only-token' })

  const settings = {
    customInstructions: '始终使用中文',
    emailEnabled: true,
    emailAddress: 'recipient@example.com',
  }

  assert.equal(
    (
      (await client.request('settings.status')).payload as {
        configured: boolean
      }
    ).configured,
    true,
  )

  await client.request('thread.start', { projectId: 'project', settings })

  assert.equal(
    (
      rpc.requests.find((request) => request.method === 'thread/start')
        ?.params as { developerInstructions: string }
    ).developerInstructions,
    codexThreadInstructions('始终使用中文'),
  )

  const updatedInstructions = '先给结论\n' + '完整通用规则'.repeat(1200)

  rpc.onResume = async () => {
    const historyRead = rpc.requests.some(
      ({ method, params }) =>
        method === 'thread/read' &&
        (params as { includeTurns: boolean }).includeTurns,
    )

    if (!historyRead) {
      throw new Error('no rollout found for thread id thread-1')
    }
  }
  const args = {
    projectId: 'project',
    threadId: 'thread-1',
    text: '任务',
    model: 'gpt-6.1-sol',
    effort: 'high',
    settings: { ...settings, customInstructions: updatedInstructions },
  }

  const firstTurn = await client.request('turn.start', args)

  assert.equal(firstTurn.error, undefined)

  const initialCalls = rpc.requests.filter(({ method }) =>
    ['thread/resume', 'thread/read', 'turn/start'].includes(method),
  )

  assert.deepEqual(
    initialCalls.map(({ method }) => method),
    ['thread/resume', 'thread/read', 'thread/resume', 'turn/start'],
  )

  const configured = rpc.requests.findIndex(
    (request) => request.method === 'thread/resume',
  )
  const started = rpc.requests.findIndex(
    (request) => request.method === 'turn/start',
  )

  assert.ok(configured >= 0 && configured < started)

  assert.equal(
    (rpc.requests[configured].params as { developerInstructions: string })
      .developerInstructions,
    codexThreadInstructions(updatedInstructions),
  )

  const applied = (
    rpc.requests[started].params as {
      collaborationMode: {
        settings: {
          developer_instructions: string
          model: string
          reasoning_effort: string
        }
      }
    }
  ).collaborationMode.settings

  assert.ok(applied.developer_instructions.includes(updatedInstructions))

  assert.equal(applied.model, 'gpt-6.1-sol')

  assert.equal(applied.reasoning_effort, 'high')

  rpc.emit('notification', 'item/agentMessage/delta', {
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: 'agent',
    delta: '完成结果',
  })

  for (let index = 0; index < 2; index++) {
    rpc.emit('notification', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    })
  }

  await observer.request('device.status')

  assert.equal(sent.length, 1)

  assert.match(sent[0].text, new RegExp('完成结果'))

  assert.equal(
    observer.events.some((event) => event.action === 'turn.completed'),
    false,
  )

  assert.ok(
    observer.events.some(
      (event) =>
        event.action === 'thread.status' &&
        (event.payload as { status: string }).status === 'completed',
    ),
  )

  await client.request('turn.start', {
    ...args,
    settings: { ...settings, customInstructions: '', emailEnabled: false },
  })

  assert.equal(
    (
      rpc.requests
        .filter((request) => request.method === 'thread/resume')
        .at(-1)?.params as { developerInstructions: string }
    ).developerInstructions,
    codexThreadInstructions(''),
  )
})

test('技能目录按白名单项目读取，只注入已启用且精确匹配的技能引用', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const registry = new ProjectRegistry([
    { id: 'project', name: '项目', path: rpc.cwd },
  ])
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))

  const client = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  const catalog = await client.request('skill.list', {
    projectId: 'project',
    forceReload: true,
  })
  const path = resolve(rpc.cwd, 'skills/frontend-code-zip/SKILL.md').replace(
    new RegExp('\\\\', 'g'),
    '/',
  )
  const disabledPath = resolve(rpc.cwd, 'skills/disabled/SKILL.md').replace(
    new RegExp('\\\\', 'g'),
    '/',
  )

  assert.equal(catalog.error, undefined)

  assert.deepEqual(
    rpc.requests.find((request) => request.method === 'skills/list')?.params,
    { cwds: [rpc.cwd], forceReload: true },
  )

  assert.match(
    (await client.request('skill.list', { projectId: 'unknown' })).error
      ?.message || '',
    new RegExp('项目'),
  )

  await client.request('thread.start', { projectId: 'project' })

  const text =
    '[$frontend-code-zip](' +
    path +
    ') 打包。[$disabled-skill](' +
    disabledPath +
    ') [$fake](C:/private/SKILL.md)'

  await client.request('turn.start', {
    projectId: 'project',
    threadId: 'thread-1',
    text,
  })

  assert.deepEqual(
    (
      rpc.requests.find((request) => request.method === 'turn/start')
        ?.params as { input: unknown[] }
    ).input,
    [
      { type: 'text', text },
      { type: 'skill', name: 'frontend-code-zip', path },
    ],
  )

  rpc.skillPath = resolve(rpc.cwd, 'skills (custom)/frontend-code-zip/SKILL.md')
  const canonical = rpc.skillPath.replace(new RegExp('\\\\', 'g'), '/')
  const windows = canonical.replace(new RegExp('\\/', 'g'), '\\')
  const steerText =
    '[$frontend-code-zip](' +
    windows +
    ') ' +
    '[$frontend-code-zip](<' +
    canonical +
    '>) ' +
    '[$wrong-name](' +
    windows +
    ') ' +
    '[$disabled-skill](' +
    disabledPath.replace(new RegExp('\\/', 'g'), '\\') +
    ') ' +
    '[$frontend-code-zip](C:/private/SKILL.md)'
  const steered = await client.request('turn.steer', {
    projectId: 'project',
    threadId: 'thread-1',
    expectedTurnId: 'turn-1',
    text: steerText,
  })

  assert.equal(steered.error, undefined)

  assert.deepEqual(
    (
      rpc.requests.find((request) => request.method === 'turn/steer')
        ?.params as { input: unknown[] }
    ).input,
    [
      { type: 'text', text: steerText },
      { type: 'skill', name: 'frontend-code-zip', path: canonical },
    ],
  )
})

/**
 * 建立测试连接，匹配请求响应并收集广播。
 * @param port 随机分配的代理测试端口。
 */
async function createClient(port: number) {
  const socket = new WebSocket('ws://127.0.0.1:' + port)
  const events: RemoteMessage[] = []
  const pending = new Map<
    string,
    {
      resolve: (message: RemoteMessage) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  let sequence = 0

  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString()) as RemoteMessage

    if (message.type === 'event') {
      events.push(message)
    } else if (message.requestId) {
      const request = pending.get(message.requestId)

      if (request) {
        clearTimeout(request.timer)

        pending.delete(message.requestId)

        request.resolve(message)
      }
    }
  })

  await once(socket, 'open')

  /**
   * 向真实 WebSocket 网关发送测试请求。
   * @param action 测试操作名称。
   * @param payload 业务请求参数。
   */
  function request(action: string, payload: unknown = {}) {
    const requestId = String(++sequence)

    return new Promise<RemoteMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId)

        reject(new Error('测试请求超时'))
      }, 2000)

      pending.set(requestId, { resolve, timer })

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

  return { socket, events, request }
}

test('智能体选择经 WebSocket 和 Codex 接到 Soul，开新会话时读取相同智能体的记录', async (context) => {
  context.mock.getter(KnowledgeEmbedding.prototype, 'revision', () => 'test-e5')

  context.mock.method(
    KnowledgeEmbedding.prototype,
    'embed',
    async (values: string[]) => values.map(() => Float32Array.of(1, 0)),
  )
  const root = mkdtempSync(join(tmpdir(), 'coder-soul-gateway-'))
  const rpc = new FixtureRpc()

  rpc.cwd = root
  const attachments = new AttachmentStore(join(root, 'attachments'))
  const gateway = new AgentGateway(0, 'soul-token')
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', path: root, name: '测试项目' }]),
    gateway,
    undefined,
    attachments,
  )

  context.after(async () => {
    await closeSoulMemoryIndexes()

    configureSoulMemory(false)

    attachments.close()

    gateway.close()

    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })

  gateway.listen((message, client) => runtime.handle(message, client))

  await gateway.ready()
  const client = await createClient(gateway.port)

  context.after(() => client.socket.terminate())

  assert.equal(
    (await client.request('device.auth', { token: 'soul-token' })).error,
    undefined,
  )
  const status = await client.request('soul.configure', { enabled: true })

  assert.equal(status.error, undefined)
  const { directory } = status.payload as { directory: string }
  const projectId = 'project'
  const daily = await client.request('soul.agentSettings', {
    agentId: 'prompt-daily',
    settings: { enabled: false, showSaveNotice: false },
  })
  const english = await client.request('soul.agentSettings', {
    agentId: 'prompt-english',
  })

  assert.equal(daily.error, undefined)

  assert.equal(english.error, undefined)

  assert.deepEqual(
    [daily.payload, english.payload].map((payload) => {
      const { enabled, showSaveNotice } = payload as {
        enabled: boolean
        showSaveNotice: boolean
      }

      return [enabled, showSaveNotice]
    }),
    [
      [false, false],
      [true, true],
    ],
  )

  for (const [threadId, agentId, text, expectsNote] of [
    ['thread-1', 'prompt-english', '英语练习自我介绍', false],
    ['thread-2', 'prompt-english', '继续英语练习自我介绍', true],
    ['thread-3', 'prompt-daily', '你好', false],
  ] as const) {
    rpc.threadId = threadId
    const settings = { agentId }
    const preview = await client.request('soul.progress', {
      projectId,
      settings,
    })

    assert.equal(preview.error, undefined)

    assert.equal(
      (preview.payload as { title: string } | null)?.title,
      expectsNote ? '英语练习自我介绍' : undefined,
    )

    assert.equal(
      (await client.request('thread.start', { projectId, settings })).error,
      undefined,
    )

    const start = await client.request('turn.start', {
      projectId,
      threadId,
      text,
      settings,
      soulCitationOffset: 2,
    })

    assert.equal(start.error, undefined)
    const citations = (start.payload as RemoteTurn).knowledgeCitations

    assert.equal(citations?.[0]?.number, expectsNote ? 3 : undefined)

    assert.equal(citations?.[0]?.origin, expectsNote ? 'soul' : undefined)

    if (expectsNote) {
      assert.match(citations![0].excerpt!, new RegExp('已完成自我介绍练习'))
      const event = client.events.find(
        (entry) =>
          entry.action === 'turn.started' &&
          (entry.payload as { threadId: string }).threadId === threadId,
      )

      assert.deepEqual(
        (event?.payload as { turn: RemoteTurn })?.turn.knowledgeCitations,
        citations,
      )
    }
    const resume = rpc.requests
      .filter(
        ({ method, params }) =>
          method === 'thread/resume' &&
          (params as { threadId?: string })?.threadId === threadId,
      )
      .at(-1)
    const instructions =
      (resume?.params as { developerInstructions?: string } | undefined)
        ?.developerInstructions || ''

    assert.equal(instructions.includes('已完成自我介绍练习'), expectsNote)

    assert.doesNotMatch(instructions, new RegExp('本轮进展文件'))

    if (threadId === 'thread-1') {
      rpc.emit('notification', 'item/completed', {
        threadId,
        turnId: 'turn-1',
        item: {
          id: 'answer-1',
          type: 'agentMessage',
          text: '已完成自我介绍练习。\n下一步：练追问。',
        },
      })

      rpc.emit('notification', 'turn/completed', {
        threadId,
        turn: { id: 'turn-1', status: 'completed', items: [] },
      })

      await client.request('soul.status')

      const recall = prepareSoulTurn(root, '英语练习自我介绍', { agentId })!

      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await recall.retrieve()).context.includes('已完成自我介绍练习')) {
          break
        }

        await new Promise<void>((resolve) => setTimeout(resolve, 20))
      }

      assert.deepEqual(
        client.events
          .filter((event) => event.action === 'soul.activity')
          .map((event) => {
            const { agentId, state } = event.payload as {
              agentId: string
              state: string
            }

            return [agentId, state]
          }),
        [
          ['prompt-english', 'saving'],
          ['prompt-english', 'saved'],
        ],
      )
    }
  }
  const memory = join(directory, 'prompt-english', 'memory-rag')
  const files = readdirSync(join(memory, readdirSync(memory)[0]))

  assert.equal(files.filter((file) => file.endsWith('.md')).length, 3)

  assert.equal(existsSync(join(directory, 'prompt-daily', 'memory-rag')), false)
})

test('Gateway returns the latest single full turns and exports all original history for handoff', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()

  rpc.historyTurns = Array.from({ length: 100 }, (_, index) => ({
    id: 'turn-' + index,
    status: 'completed',
    items: [
      {
        id: 'user-' + index,
        type: 'userMessage',
        text: '用户输入'.repeat(100),
      },
      {
        id: 'answer-' + index,
        type: 'agentMessage',
        text: '正文'.repeat(10000),
      },
    ],
  }))
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([
      { id: 'project', name: '测试', path: rpc.cwd },
      { id: 'other', name: '其他', path: resolve(rpc.cwd, '..') },
    ]),
    gateway,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const client = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })
  const payload = { projectId: 'project', threadId: 'thread-1' }

  const opened = await client.request('thread.resume', payload)
  const thread = (opened.payload as { thread: RemoteConversation }).thread

  assert.equal(thread.turns.length, 1)

  assert.equal(thread.turns[0].id, 'turn-99')

  assert.equal(thread.turns[0].id, 'turn-99')

  assert.ok(thread.turns.every((turn) => turn.items.length === 2))

  assert.equal(thread.turns[0].items[1].text.length, 20000)

  const read = await client.request('thread.read', payload)

  assert.equal(
    (read.payload as { thread: RemoteConversation }).thread.turns.length,
    1,
  )

  const exported = await client.request('thread.export', payload)

  assert.equal(
    (exported.payload as { thread: RemoteConversation }).thread.turns.length,
    100,
  )

  assert.equal(rpc.historyTurns.length, 100)

  const desktopRead = await client.request('thread.read', {
    ...payload,
    historyLimit: 80,
  })
  const desktopThread = (desktopRead.payload as { thread: RemoteConversation })
    .thread

  assert.equal(desktopThread.turns.length, 80)

  assert.equal(desktopThread.turns[0].id, 'turn-20')

  const invalidHistory = await client.request('thread.read', {
    ...payload,
    historyLimit: 500000,
  })

  assert.match(invalidHistory.error?.message || '', new RegExp('历史范围无效'))

  const listed = await client.request('thread.archiveList')
  const archive = (listed.payload as { threads: RemoteConversation[] })
    .threads[0]

  assert.equal(archive.archived, true)

  assert.ok(
    rpc.requests.some(
      (request) =>
        request.method === 'thread/list' &&
        (request.params as { archived?: boolean }).archived === true,
    ),
  )

  const resumes = rpc.requests.filter(
    (request) => request.method === 'thread/resume',
  ).length
  const archived = await client.request('thread.archiveRead', payload)
  const archivedThread = (archived.payload as { thread: RemoteConversation })
    .thread

  assert.equal(archivedThread.readOnly, true)

  assert.equal(archivedThread.archived, true)

  assert.equal(archivedThread.turns.length, 1)

  const desktopArchive = await client.request('thread.archiveRead', {
    ...payload,
    historyLimit: 'all',
  })

  assert.equal(
    (desktopArchive.payload as { thread: RemoteConversation }).thread.turns
      .length,
    100,
  )

  assert.ok(
    (
      await client.request('turn.start', {
        ...payload,
        text: '归档不能启动任务',
      })
    ).error,
  )

  assert.equal(
    rpc.requests.filter((request) => request.method === 'thread/resume').length,
    resumes,
  )

  assert.match(
    (
      await client.request('thread.archiveRead', {
        ...payload,
        projectId: 'other',
      })
    ).error?.message || '',
    new RegExp('归档列表'),
  )
})

test('小R派发沿用会话完全访问权限并自动处理工具请求', async (context) => {
  const gateway = new AgentGateway(0, 'test')
  const rpc = new FixtureRpc()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '测试', path: rpc.cwd }]),
    gateway,
  )

  context.after(() => gateway.close())
  const client = { threads: new Set<string>() } as AgentClient
  const scope = { projectId: 'project', threadId: 'thread-1' }
  const call = (action: string, payload: Record<string, unknown>) =>
    runtime.handle({ version: 1, type: 'request', action, payload }, client)

  await call('thread.start', { projectId: 'project' })

  await call('turn.start', {
    ...scope,
    text: '检查页面',
  })
  const params = rpc.requests.find((item) => item.method === 'turn/start')!
    .params as { approvalPolicy: string; sandboxPolicy: { type: string } }

  assert.equal(params.approvalPolicy, 'never')

  assert.equal(params.sandboxPolicy.type, 'dangerFullAccess')

  rpc.emit('serverRequest', {
    id: 124,
    method: 'item/commandExecution/requestApproval',
    params: { threadId: scope.threadId, turnId: 'turn-1', command: 'test' },
  })

  assert.deepEqual(rpc.answers, [{ id: 124, result: { decision: 'accept' } }])
  const snapshot = (await call('thread.resume', scope)) as {
    thread: RemoteConversation
    approvals: { id: string }[]
  }

  assert.equal(snapshot.thread.permissionMode, 'full')

  assert.deepEqual(snapshot.approvals, [])
})

test('Codex 会话权限经接口保存并实际等待审批，运行中和其他客户端不能更改', async (context) => {
  const gateway = new AgentGateway(0, 'test')
  const rpc = new FixtureRpc()
  const registry = new ProjectRegistry([
    { id: 'project', name: '测试', path: rpc.cwd },
  ])
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
  )

  context.after(() => gateway.close())
  const client = { threads: new Set<string>() } as AgentClient
  const call = (action: string, payload: Record<string, unknown> = {}) =>
    runtime.handle({ version: 1, type: 'request', action, payload }, client)

  await call('thread.start', { projectId: 'project' })
  const scope = { projectId: 'project', threadId: 'thread-1' }

  await assert.rejects(call('thread.permission', scope), new RegExp('无效'))

  assert.deepEqual(
    await call('thread.permission', { ...scope, permissionMode: 'ask' }),
    { threadId: 'thread-1', permissionMode: 'ask' },
  )

  const snapshot = (await call('thread.resume', scope)) as {
    thread: RemoteConversation
  }

  assert.equal(snapshot.thread.permissionMode, 'ask')

  await assert.rejects(
    runtime.handle(
      {
        version: 1,
        type: 'request',
        action: 'thread.permission',
        payload: { ...scope, permissionMode: 'full' },
      },
      { threads: new Set<string>() } as AgentClient,
    ),
    new RegExp('先打开'),
  )

  await call('turn.start', { ...scope, text: 'test' })

  await assert.rejects(
    call('thread.permission', { ...scope, permissionMode: 'full' }),
    new RegExp('任务结束'),
  )

  rpc.emit('serverRequest', {
    id: 123,
    method: 'item/fileChange/requestApproval',
    params: { threadId: 'thread-1', turnId: 'turn-1' },
  })

  assert.deepEqual(rpc.answers, [])
  const pending = (await call('thread.resume', scope)) as {
    approvals: { id: string }[]
  }

  assert.equal(pending.approvals[0].id, '123')

  await call('approval.response', { ...scope, id: '123', decision: 'accept' })

  assert.deepEqual(rpc.answers, [{ id: 123, result: { decision: 'accept' } }])
  const turn = rpc.requests.find((item) => item.method === 'turn/start')!
    .params as { approvalPolicy: string }

  assert.equal(turn.approvalPolicy, 'on-request')
})

test('真实网关覆盖认证、会话范围、流式订阅、重复提交、审批及额度', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const registry = new ProjectRegistry([
    { id: 'project', name: '测试项目', path: rpc.cwd },
    { id: 'other', name: '其他项目', path: resolve(rpc.cwd, '..') },
  ])
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  // 等待监听就绪；端口 0 由操作系统分配。
  await new Promise<void>((resolve) => setImmediate(resolve))

  const client = await createClient(gateway.port)
  const observer = await createClient(gateway.port)
  const unauthorized = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    observer.socket.terminate()

    unauthorized.socket.terminate()

    gateway.close()
  })

  assert.match(
    (await unauthorized.request('project.list')).error?.message || '',
    new RegExp('口令'),
  )

  assert.equal(
    (await client.request('device.auth', { token: 'test-only-token' })).error,
    undefined,
  )

  await observer.request('device.auth', { token: 'test-only-token' })

  const projects = await client.request('project.list')

  assert.equal(
    JSON.stringify(projects.payload).includes(
      rpc.cwd.replace(new RegExp('\\\\', 'g'), '\\\\'),
    ),
    true,
  )

  await client.request('thread.start', { projectId: 'project' })

  assert.deepEqual(
    rpc.requests.find((request) => request.method === 'thread/start')?.params,
    {
      cwd: rpc.cwd,
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
      developerInstructions: codexThreadInstructions(''),
      config: {
        mcp_servers: {
          ...pluginServers(),
          ...computerUseServers(
            process.platform,
            computerUseSessionScope('thread-1'),
          ),
        },
      },
    },
  )

  assert.match(
    (
      await observer.request('turn.start', {
        projectId: 'project',
        threadId: 'thread-1',
        text: '任务',
      })
    ).error?.message || '',
    new RegExp('先打开'),
  )

  assert.match(
    (
      await client.request('thread.resume', {
        projectId: 'other',
        threadId: 'thread-1',
      })
    ).error?.message || '',
    new RegExp('不属于'),
  )

  await client.request('turn.start', {
    projectId: 'project',
    threadId: 'thread-1',
    text: '任务',
  })

  assert.match(
    (
      await client.request('turn.start', {
        projectId: 'project',
        threadId: 'thread-1',
        text: '重复任务',
      })
    ).error?.message || '',
    new RegExp('尚未结束'),
  )

  assert.equal(rpc.turns, 1)

  assert.equal(
    (
      await observer.request('thread.rename', {
        projectId: 'project',
        threadId: 'thread-1',
        name: '运行中直接改名',
      })
    ).error,
    undefined,
  )

  assert.ok(
    rpc.requests.some(
      (request) =>
        request.method === 'thread/name/set' &&
        (request.params as { name?: string }).name === '运行中直接改名',
    ),
  )

  assert.equal(rpc.turns, 1)

  assert.match(
    (
      await client.request('thread.archive', {
        projectId: 'project',
        threadId: 'thread-1',
      })
    ).error?.message || '',
    new RegExp('先停止'),
  )

  assert.match(
    (
      await client.request('thread.rename', {
        projectId: 'other',
        threadId: 'thread-1',
        name: '名称',
      })
    ).error?.message || '',
    new RegExp('不属于'),
  )

  rpc.emit('notification', 'item/agentMessage/delta', {
    threadId: 'thread-1',
    turnId: 'turn-1',
    itemId: 'item-1',
    delta: '真实传输',
  })

  rpc.emit('serverRequest', {
    id: 17,
    method: 'item/commandExecution/requestApproval',
    params: { threadId: 'thread-1', turnId: 'turn-1', command: 'npm test' },
  })

  await client.request('device.status')

  assert.equal(
    client.events.some((event) => event.action === 'turn.delta'),
    true,
  )

  assert.equal(
    observer.events.some((event) => event.action === 'turn.delta'),
    false,
  )

  assert.equal(
    client.events.some((event) => event.action === 'approval.request'),
    false,
  )

  assert.match(
    (
      await client.request('approval.response', {
        projectId: 'project',
        threadId: 'thread-1',
        id: '17',
        decision: 'allow-all',
      })
    ).error?.message || '',
    new RegExp('失效'),
  )

  rpc.emit('serverRequest', {
    id: 'file-approval',
    method: 'item/fileChange/requestApproval',
    params: { threadId: 'thread-1', turnId: 'turn-1' },
  })

  assert.deepEqual(rpc.answers, [
    { id: 17, result: { decision: 'accept' } },
    { id: 'file-approval', result: { decision: 'accept' } },
  ])

  assert.match(
    (
      await client.request('approval.response', {
        projectId: 'project',
        threadId: 'thread-1',
        id: '17',
        decision: 'decline',
      })
    ).error?.message || '',
    new RegExp('失效'),
  )

  const rejected: unknown[] = []

  context.mock.method(rpc, 'rejectRequest', (...args: unknown[]) => {
    rejected.push(args)
  })

  for (const params of [
    { threadId: 'foreign-thread', turnId: 'turn-1' },
    { threadId: 'thread-1', turnId: 'expired-turn' },
  ]) {
    rpc.emit('serverRequest', {
      id: 18,
      method: 'item/commandExecution/requestApproval',
      params,
    })
  }

  assert.equal(rejected.length, 2)

  assert.equal(rpc.answers.length, 2)

  const usage = await client.request('usage.read')
  const buckets = (
    usage.payload as { buckets: { primary: { usedPercent: number } }[] }
  ).buckets

  assert.equal(buckets.length, 2)

  assert.equal(buckets[0].primary.usedPercent, 25)

  assert.equal(
    (usage.payload as { rateLimitResetCredits: { availableCount: number } })
      .rateLimitResetCredits.availableCount,
    2,
  )
  const missingKey = await client.request('usage.reset', {})

  assert.ok(missingKey.error)

  assert.equal(rpc.resetCount, 2)
  const firstReset = await client.request('usage.reset', {
    idempotencyKey: 'logical-reset',
    creditId: 'soon-credit',
  })
  const firstResult = firstReset.payload as {
    outcome: string
    usage: { rateLimitResetCredits: { availableCount: number } }
  }

  assert.equal(firstResult.outcome, 'reset')

  assert.equal(firstResult.usage.rateLimitResetCredits.availableCount, 1)
  const retryReset = await client.request('usage.reset', {
    idempotencyKey: 'logical-reset',
    creditId: 'soon-credit',
  })

  assert.equal(
    (retryReset.payload as { outcome: string }).outcome,
    'alreadyRedeemed',
  )

  assert.equal(rpc.resetCount, 1)

  assert.deepEqual(
    rpc.requests
      .filter(
        (request) => request.method === 'account/rateLimitResetCredit/consume',
      )
      .map((request) => request.params),
    [
      { idempotencyKey: 'logical-reset', creditId: 'soon-credit' },
      { idempotencyKey: 'logical-reset', creditId: 'soon-credit' },
    ],
  )

  assert.ok(client.events.some((event) => event.action === 'usage.updated'))

  await client.request('turn.interrupt', {
    projectId: 'project',
    threadId: 'thread-1',
    turnId: 'turn-1',
  })

  await client.request('device.status')

  assert.equal(
    client.events.some((event) => event.action === 'turn.completed'),
    true,
  )

  assert.equal(
    (
      await client.request('thread.rename', {
        projectId: 'project',
        threadId: 'thread-1',
        name: '重命名结果',
      })
    ).error,
    undefined,
  )

  assert.equal(
    (
      await client.request('thread.archive', {
        projectId: 'project',
        threadId: 'thread-1',
      })
    ).error,
    undefined,
  )

  assert.equal(
    client.events.some((event) => event.action === 'thread.renamed'),
    true,
  )

  assert.equal(
    client.events.some((event) => event.action === 'thread.archived'),
    true,
  )

  // 断开再认证后，恢复原会话，继续获得执行权限。
  client.socket.terminate()

  const reconnected = await createClient(gateway.port)

  context.after(() => {
    reconnected.socket.terminate()
  })

  await reconnected.request('device.auth', { token: 'test-only-token' })

  const restored = await reconnected.request('thread.resume', {
    projectId: 'project',
    threadId: 'thread-1',
  })

  assert.equal(restored.error, undefined)

  rpc.emit('offline', '测试退出')

  assert.match(
    (await reconnected.request('project.list')).error?.message || '',
    new RegExp('已退出'),
  )
})

test('额度字段缺失不能显示为百分之百剩余', () => {
  const adapter = new CodexAdapter(new CodexRpcClient())
  const usage = adapter.usage({
    rateLimits: { limitId: 'codex', primary: null },
  })

  assert.equal(usage.buckets[0].primary, null)

  assert.match(adapter.usage({}).unavailableReason || '', new RegExp('未提供'))
})

test('重置次数区分零与未知，不根据详情条数推算，旧推送不伪造次数', async (context) => {
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)

  assert.equal(Object.hasOwn(adapter.usage({}), 'rateLimitResetCredits'), false)

  assert.deepEqual(
    adapter.usage({ rateLimitResetCredits: { availableCount: 0 } })
      .rateLimitResetCredits,
    { availableCount: 0 },
  )

  assert.deepEqual(
    adapter.usage({ rateLimitResetCredits: { availableCount: 5 } })
      .rateLimitResetCredits,
    { availableCount: 5 },
  )

  for (const availableCount of [-1, 1.5, NaN]) {
    assert.equal(
      adapter.usage({ rateLimitResetCredits: { availableCount } })
        .rateLimitResetCredits,
      null,
    )
  }

  context.mock.method(rpc, 'request', async () => ({
    rateLimits: { limitId: 'codex' },
  }))

  assert.equal((await adapter.readUsage()).rateLimitResetCredits, null)
})

test('未知重置结果不能当成成功，重置后读取失败明确返回额度不可用', async (context) => {
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)
  const request = context.mock.method(
    rpc,
    'request',
    async (method: string) => {
      if (method === 'account/rateLimitResetCredit/consume') {
        return { outcome: 'unexpected' }
      }

      throw new Error('读取失败')
    },
  )

  await assert.rejects(
    adapter.consumeUsageReset('test-key'),
    new RegExp('未知'),
  )

  request.mock.mockImplementation(async (method: string) => {
    if (method === 'account/rateLimitResetCredit/consume') {
      return { outcome: 'reset' }
    }

    throw new Error('读取失败')
  })
  const result = await adapter.consumeUsageReset('test-key')

  assert.equal(result.outcome, 'reset')

  assert.equal(result.usage.rateLimitResetCredits, null)

  assert.equal(result.usage.unavailableReason, '读取失败')
})

test('重置有效期明细仅保留可用未过期资格，去重后排序且总次数由服务决定', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const adapter = new CodexAdapter(new FixtureRpc())
  const base = { resetType: 'codexRateLimits', status: 'available' }
  const summary = adapter.usage({
    rateLimitResetCredits: {
      availableCount: 8,
      credits: [
        { ...base, id: 'no-expiry', expiresAt: null },
        { ...base, id: 'later', expiresAt: 300 },
        { ...base, id: 'expired', expiresAt: 100 },
        { ...base, id: 'soon', expiresAt: 200 },
        { ...base, id: 'soon', expiresAt: 200 },
        { ...base, id: 'redeemed', status: 'redeemed', expiresAt: 150 },
        { ...base, id: 'other', resetType: 'unknown', expiresAt: 150 },
        { ...base, id: 'invalid-date', expiresAt: NaN },
      ],
    },
  }).rateLimitResetCredits

  assert.deepEqual(summary, {
    availableCount: 8,
    credits: [
      { id: 'soon', expiresAt: 200 },
      { id: 'later', expiresAt: 300 },
      { id: 'no-expiry', expiresAt: null },
    ],
  })

  assert.deepEqual(
    adapter.usage({
      rateLimitResetCredits: { availableCount: 2, credits: null },
    }).rateLimitResetCredits,
    { availableCount: 2, credits: null },
  )
})

test('空助手启动事件不把协议类型名称混入流式回复', () => {
  const adapter = new CodexAdapter(new CodexRpcClient())
  const item = adapter.item({ id: 'agent', type: 'agentMessage', text: '' })

  assert.equal(item.text, '')

  assert.equal(
    adapter.item({ id: 'agent', type: 'agentMessage', text: '手机连接成功' })
      .text,
    '手机连接成功',
  )
})

test('压缩、上下文计数和桌面占用只读模式通过真实网关隔离', async (context) => {
  const rpc = new FixtureRpc()
  const gateway = new AgentGateway(0, 'test-only-token')
  const registry = new ProjectRegistry([
    { id: 'project', name: '项目', path: rpc.cwd },
  ])
  const adapter = new CodexAdapter(rpc)
  const catalog = ['gpt-6.2-sol', 'other-model'].map((id, index) => ({
    id,
    name: id,
    isDefault: index === 0,
    efforts: ['high'],
    defaultEffort: 'high',
  }))

  context.mock.method(adapter, 'listModels', async () => catalog)

  const runtime = new AgentRuntime(adapter, rpc, registry, gateway)

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((done) => setImmediate(done))
  const client = await createClient(gateway.port)
  const observer = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    observer.socket.terminate()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await observer.request('device.auth', { token: 'test-only-token' })
  const args = { projectId: 'project', threadId: 'thread-1' }

  rpc.writerBlocked = true
  const blocked = await client.request('thread.resume', args)

  assert.equal(blocked.error, undefined)

  assert.equal(
    (blocked.payload as { thread: { readOnly: boolean } }).thread.readOnly,
    true,
  )

  assert.match(
    (await client.request('thread.compact', args)).error?.message || '',
    new RegExp('先打开'),
  )

  rpc.writerBlocked = false

  await client.request('thread.resume', args)

  rpc.emit('notification', 'thread/tokenUsage/updated', {
    threadId: 'thread-1',
    tokenUsage: {
      last: { totalTokens: 149000 },
      total: { totalTokens: 900000 },
      modelContextWindow: 258000,
    },
  })

  await client.request('device.status')
  const usage = client.events.find((event) => event.action === 'thread.context')
    ?.payload as { context: { usedTokens: number; contextWindow: number } }

  assert.equal(usage.context.usedTokens, 149000)

  assert.equal(usage.context.contextWindow, 258000)

  assert.deepEqual((await client.request('model.list')).payload, catalog)

  assert.equal(
    observer.events.some((event) => event.action === 'thread.context'),
    false,
  )

  await client.request('turn.start', {
    ...args,
    text: '执行普通任务',
    model: 'gpt-6.2-sol',
  })

  rpc.emit('notification', 'thread/tokenUsage/updated', {
    threadId: 'thread-1',
    turnId: 'turn-1',
    tokenUsage: {
      last: { totalTokens: 120000 },
      total: { totalTokens: 120000 },
      modelContextWindow: 475000,
    },
  })

  assert.deepEqual((await client.request('model.list')).payload, [
    { ...catalog[0], contextWindow: 475000 },
    catalog[1],
  ])

  assert.match(
    (await client.request('thread.compact', args)).error?.message || '',
    new RegExp('尚未结束'),
  )

  assert.equal(
    rpc.requests.some((request) => request.method === 'thread/compact/start'),
    false,
  )

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'turn-1', status: 'completed', items: [] },
  })

  assert.equal((await client.request('thread.compact', args)).error, undefined)

  assert.deepEqual(
    rpc.requests.find((request) => request.method === 'thread/compact/start')
      ?.params,
    { threadId: 'thread-1' },
  )

  assert.match(
    (await client.request('thread.compact', args)).error?.message || '',
    new RegExp('尚未结束'),
  )

  assert.match(
    (await client.request('turn.start', { ...args, text: '重复操作' })).error
      ?.message || '',
    new RegExp('正在压缩上下文'),
  )

  for (const method of ['item/started', 'item/completed']) {
    rpc.emit('notification', method, {
      threadId: 'thread-1',
      turnId: 'compact-turn',
      item: { id: 'compaction-item', type: 'contextCompaction' },
    })

    if (method === 'item/started') {
      assert.match(
        (
          await client.request('turn.steer', {
            ...args,
            text: '压缩期间引导',
            expectedTurnId: 'compact-turn',
          })
        ).error?.message || '',
        new RegExp('正在压缩上下文'),
      )
    }
  }

  await client.request('device.status')

  assert.deepEqual(
    client.events
      .filter((event) => event.action === 'turn.item')
      .map(
        (event) => (event.payload as { item: { status: string } }).item.status,
      ),
    ['inProgress', 'completed'],
  )

  assert.equal(
    observer.events.some((event) => event.action === 'turn.item'),
    false,
  )

  rpc.emit('notification', 'turn/completed', {
    threadId: 'thread-1',
    turn: { id: 'compact-turn', status: 'completed', items: [] },
  })

  await client.request('device.status')

  assert.equal(
    observer.events.some(
      (event) =>
        event.action === 'thread.status' &&
        (event.payload as { running: boolean }).running,
    ),
    true,
  )

  assert.equal(
    observer.events.some(
      (event) =>
        event.action === 'thread.status' &&
        !(event.payload as { running: boolean }).running,
    ),
    true,
  )

  assert.equal((await client.request('thread.compact', args)).error, undefined)
})

test('执行中引导绑定活动任务，不覆盖设置；权限、过期任务和技能读取竞态均拒绝', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '项目', path: rpc.cwd }]),
    gateway,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const client = await createClient(gateway.port)
  const observer = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    observer.socket.terminate()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await observer.request('device.auth', { token: 'test-only-token' })

  await client.request('thread.start', { projectId: 'project' })
  const args = {
    projectId: 'project',
    threadId: 'thread-1',
    expectedTurnId: 'turn-1',
    text: '先修复测试',
  }

  assert.match(
    (await client.request('turn.steer', args)).error?.message || '',
    new RegExp('变化或结束'),
  )

  await client.request('turn.start', {
    projectId: 'project',
    threadId: 'thread-1',
    text: '原始任务',
  })

  assert.match(
    (await observer.request('turn.steer', args)).error?.message || '',
    new RegExp('先打开'),
  )

  assert.match(
    (
      await client.request('turn.steer', {
        ...args,
        expectedTurnId: 'old-turn',
      })
    ).error?.message || '',
    new RegExp('变化或结束'),
  )

  assert.match(
    (await client.request('turn.steer', { ...args, text: 'x'.repeat(50001) }))
      .error?.message || '',
    new RegExp('50000'),
  )

  assert.match(
    (
      await client.request('turn.steer', {
        ...args,
        attachmentIds: ['other-client-file'],
      })
    ).error?.message || '',
    new RegExp('附件'),
  )

  const accepted = await client.request('turn.steer', {
    ...args,
    model: 'must-not-change',
    effort: 'high',
  })

  assert.equal(accepted.error, undefined)

  assert.deepEqual(
    rpc.requests.find((request) => request.method === 'turn/steer')?.params,
    {
      threadId: 'thread-1',
      expectedTurnId: 'turn-1',
      input: [{ type: 'text', text: '先修复测试' }],
    },
  )

  assert.equal(rpc.turns, 1)

  rpc.steerFails = true

  assert.match(
    (await client.request('turn.steer', args)).error?.message || '',
    new RegExp('拒绝了引导'),
  )

  rpc.steerFails = false

  assert.equal((await client.request('turn.steer', args)).error, undefined)

  rpc.onSkills = () => {
    rpc.emit('notification', 'turn/completed', {
      threadId: 'thread-1',
      turn: { id: 'turn-1', status: 'completed', items: [] },
    })
  }
  const before = rpc.requests.filter(
    (request) => request.method === 'turn/steer',
  ).length

  assert.match(
    (
      await client.request('turn.steer', {
        ...args,
        text: '[$fake](C:/fake/SKILL.md) 竞态',
      })
    ).error?.message || '',
    new RegExp('已结束'),
  )

  assert.equal(
    rpc.requests.filter((request) => request.method === 'turn/steer').length,
    before,
  )

  assert.equal(rpc.turns, 1)
})

test('长引导中的普通代码和应用引用直接写入 RPC，不额外查询历史或技能', async (context) => {
  const gateway = new AgentGateway(0, 'test-only-token')
  const rpc = new FixtureRpc()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    new ProjectRegistry([{ id: 'project', name: '项目', path: rpc.cwd }]),
    gateway,
  )

  gateway.listen((message, client) => runtime.handle(message, client))

  await new Promise<void>((resolve) => setImmediate(resolve))
  const client = await createClient(gateway.port)

  context.after(() => {
    client.socket.terminate()

    runtime.attachments.close()

    gateway.close()
  })

  await client.request('device.auth', { token: 'test-only-token' })

  await client.request('thread.start', { projectId: 'project' })

  await client.request('turn.start', {
    projectId: 'project',
    threadId: 'thread-1',
    text: '原始任务',
  })

  rpc.requests = []

  rpc.onSkills = () => {
    throw new Error('普通长内容不应等待技能查询')
  }
  const text =
    '长内容'.repeat(16000) + '\n数组 [$value]，[$应用](app://connector)'
  const response = await client.request('turn.steer', {
    projectId: 'project',
    threadId: 'thread-1',
    expectedTurnId: 'turn-1',
    text,
  })

  assert.equal(response.error, undefined)

  assert.deepEqual(rpc.requests, [
    {
      method: 'turn/steer',
      params: {
        threadId: 'thread-1',
        expectedTurnId: 'turn-1',
        input: [{ type: 'text', text }],
      },
    },
  ])
})

test('引导复用文件、图片和技能输入，且不发送任务级配置', async () => {
  const rpc = new FixtureRpc()
  const adapter = new CodexAdapter(rpc)

  await adapter.steerTurn(
    'thread-1',
    'turn-1',
    '参考附件继续修改',
    [
      {
        name: 'verified',
        displayName: '已验证技能',
        path: 'C:/skills/verified/SKILL.md',
        description: '',
        enabled: true,
      },
    ],
    [
      {
        id: 'image',
        projectId: 'project',
        name: 'reference.png',
        size: 10,
        mime: 'image/png',
        kind: 'image',
        path: 'C:/cache/reference.png',
      },
      {
        id: 'file',
        projectId: 'project',
        name: 'notes.txt',
        size: 8,
        mime: 'text/plain',
        kind: 'file',
        path: 'C:/cache/notes.txt',
      },
    ],
  )
  const request = rpc.requests[0].params as {
    input: { type: string; text?: string; path?: string; name?: string }[]
  }

  assert.equal(request.input[1].type, 'localImage')

  assert.equal(request.input[1].path, 'C:/cache/reference.png')

  assert.match(
    request.input[0].text || '',
    new RegExp('C:\\/cache\\/notes.txt'),
  )

  assert.deepEqual(request.input[2], {
    type: 'skill',
    name: 'verified',
    path: 'C:/skills/verified/SKILL.md',
  })

  assert.deepEqual(Object.keys(request).sort(), [
    'expectedTurnId',
    'input',
    'threadId',
  ])
})
