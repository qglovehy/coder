import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { AttachmentStore } from '../src/services/AttachmentStore'
import type { AgentClient } from '../src/websocket/AgentGateway'
import { PluginHarness } from '../../../packages/plugin-harness/src/PluginHarness'
import { WorkspacePlugins } from '../../../packages/plugin-harness/src/WorkspacePlugins'
import type {
  PluginInfo,
  PluginView,
  PluginInstance,
  PluginHostApi,
} from '../../../packages/plugin-sdk/src/index'
import {
  PromptQueue,
  type AgentQueuedPrompt,
} from '../src/services/PromptQueue'

/** 创建隔离插件目录，不读取或修改实际账号及插件数据。
 * @param context 测试生命周期。
 */
function fixture(context: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'coder-plugins-'))

  context.after(async () => {
    await delay(150)

    assert.ok(directory.startsWith(join(tmpdir(), 'coder-plugins-')))

    rmSync(directory, { recursive: true, force: true })
  })

  return directory
}

/** 等待子进程真实事件，超时给出可读断言。
 * @param check 可异步执行的完成条件。
 */
async function eventually(check: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 160; attempt++) {
    if (await check()) {
      return
    }

    await delay(25)
  }

  assert.fail('插件事件未在规定时间内完成')
}

/** 生成无附件的已有队列输入。
 * @param id 稳定提交标识。
 */
function queued(id: string): AgentQueuedPrompt {
  return {
    id,
    projectId: 'p',
    threadId: 't',
    text: id,
    attachments: [],
    status: 'pending',
    error: '',
    settings: { customInstructions: '', emailEnabled: false, emailAddress: '' },
  }
}

test('真实独立宿主：定时消息到期才进入原队尾，断开界面后仍运行，重试不重复入队', async (context) => {
  const directory = fixture(context)
  const sent: string[] = []
  let ready = false
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => ready,
    async (entry) => {
      sent.push(entry.text)
    },
  )
  const harness = new PluginHarness({
    directory,
    changed: () => {},
    enqueue: async (_grant, input) =>
      queue.enqueue({ ...queued(input.id), text: input.text }),
  })

  context.after(() => harness.close())
  const initial = await harness.list()

  assert.equal(
    initial.find((plugin) => plugin.manifest.id === 'scheduler')?.enabled,
    false,
  )

  await harness.request('enable', { pluginId: 'scheduler', enabled: true })
  const scope = harness.context(
    { projectId: 'p', threadId: 't', settings: {} },
    '草稿',
  )

  await harness.request('invoke', {
    pluginId: 'scheduler',
    action: 'create',
    context: scope,
    input: { text: '定时任务', at: new Date(Date.now() + 300).toISOString() },
  })

  queue.enqueue(queued('前面的消息'))

  assert.equal(queue.snapshot('t').entries.length, 1)

  await eventually(() => queue.snapshot('t').entries.length === 2)

  assert.deepEqual(
    queue.snapshot('t').entries.map((entry) => entry.text),
    ['前面的消息', '定时任务'],
  )
  const view = await harness.request<PluginView>('view', {
    pluginId: 'scheduler',
    context: scope,
  })

  assert.equal(view.cards?.[0].status, '已加入会话队列')

  ready = true

  queue.wake('t')

  await eventually(() => sent.length === 1)

  assert.deepEqual(sent, ['前面的消息'])

  queue.complete('t')

  await eventually(() => sent.length === 2)

  assert.deepEqual(sent, ['前面的消息', '定时任务'])
})

test('兼容边界拒绝未订阅、跨项目及已归档会话；前端不能伪造会话授权', async (context) => {
  const directory = fixture(context)
  let archived = false
  let archiveOnChange = false
  let submissions = 0
  const plugins = new WorkspacePlugins(directory, {
    conversation: (id) =>
      id === 't' ? { id: 't', projectId: 'p', archived } : undefined,
    enqueue: async () => {
      submissions++

      return {}
    },
    changed: () => {
      if (archiveOnChange) {
        archived = true
      }
    },
  })

  context.after(() => plugins.close())

  await plugins.handle(
    'plugins.enable',
    { pluginId: 'scheduler', enabled: true },
    new Set(),
  )

  await assert.rejects(
    plugins.handle(
      'plugins.view',
      { projectId: 'p', threadId: 't', pluginId: 'scheduler' },
      new Set(),
    ),
    new RegExp('先打开'),
  )

  await assert.rejects(
    plugins.handle(
      'plugins.view',
      { projectId: 'other', threadId: 't', pluginId: 'scheduler' },
      new Set(['t']),
    ),
    new RegExp('会话'),
  )

  archiveOnChange = true

  await plugins.handle(
    'plugins.invoke',
    {
      projectId: 'p',
      threadId: 't',
      pluginId: 'scheduler',
      action: 'create',
      context: { ticket: 'forged' },
      input: { text: '后台任务', at: new Date(Date.now() + 200).toISOString() },
    },
    new Set(['t']),
  )

  archived = true

  await eventually(() => {
    const jobs = JSON.parse(
      readFileSync(join(directory, 'data/scheduler.json'), 'utf8'),
    )

    return jobs[0].status === 'error'
  })

  assert.equal(submissions, 0)

  await assert.rejects(
    plugins.handle(
      'plugins.view',
      { projectId: 'p', threadId: 't', pluginId: 'scheduler' },
      new Set(['t']),
    ),
    new RegExp('归档'),
  )
})

test('外部插件无需修改核心即可导入、配置、显示自己的视图并提供 MCP 工具', async (context) => {
  const directory = fixture(context)
  const source = join(directory, 'source')

  mkdirSync(source)

  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'warehouse',
      name: '库存',
      version: '1',
      entry: 'index.mjs',
      capabilities: [],
      configFields: [
        { key: 'key', label: 'API 密钥', type: 'secret', required: true },
      ],
    }),
  )

  writeFileSync(
    join(source, 'index.mjs'),
    `export function createPlugin(api) {
    return { tools: [{ name: 'stock', description: '查库存', inputSchema: { type: 'object', properties: {} } }],
      view: () => ({ title: '库存', html: '<h1>仓储专用视图</h1>', cards: [{ id: 'a', title: '库存 128' }] }),
      callTool: () => ({ stock: 128, configured: !!api.config.key }) };
  }`,
  )
  const harness = new PluginHarness({
    directory: join(directory, 'runtime'),
    changed: () => {},
    enqueue: async () => ({}),
  })

  context.after(() => harness.close())
  const installed = await harness.request<PluginInfo[]>('install', {
    path: source,
  })

  assert.ok(
    installed.some(
      (plugin) => plugin.manifest.id === 'warehouse' && !plugin.enabled,
    ),
  )

  await assert.rejects(
    harness.request('enable', { pluginId: 'warehouse', enabled: true }),
    new RegExp('必需配置'),
  )

  await harness.request('configure', {
    pluginId: 'warehouse',
    config: { key: 'private-secret' },
  })

  await harness.request('enable', { pluginId: 'warehouse', enabled: true })

  assert.doesNotMatch(
    JSON.stringify(await harness.list()),
    new RegExp('private-secret'),
  )
  const view = await harness.request<PluginView>('view', {
    pluginId: 'warehouse',
  })

  assert.match(view.html || '', new RegExp('仓储专用视图'))

  assert.deepEqual(
    await harness.request('tool.call', {
      name: 'warehouse__stock',
      arguments: {},
    }),
    { stock: 128, configured: true },
  )
  const endpoint = JSON.parse(
    readFileSync(join(directory, 'runtime/mcp.json'), 'utf8'),
  )
  const denied = await fetch(endpoint.url, { method: 'POST', body: '{}' })

  assert.equal(denied.status, 403)
  const response = await fetch(endpoint.url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + endpoint.token },
    body: JSON.stringify({ action: 'tools' }),
  })

  assert.match(
    JSON.stringify(await response.json()),
    new RegExp('warehouse__stock'),
  )

  await assert.rejects(
    harness.request('remove', { pluginId: 'warehouse' }),
    new RegExp('先停用'),
  )

  await harness.request('enable', { pluginId: 'warehouse', enabled: false })

  assert.deepEqual(await harness.request('tools'), [])

  await harness.request('remove', { pluginId: 'warehouse' })

  assert.equal(
    (await harness.list()).some((plugin) => plugin.manifest.id === 'warehouse'),
    false,
  )
})

test('插件崩溃只终止独立宿主，重开后可恢复管理', async (context) => {
  const directory = fixture(context)
  const source = join(directory, 'crash')

  mkdirSync(source)

  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'crash',
      name: '异常测试',
      version: '1',
      entry: 'index.mjs',
      capabilities: [],
    }),
  )

  writeFileSync(
    join(source, 'index.mjs'),
    `export function createPlugin() { return { invoke: () => process.exit(7) }; }`,
  )
  const harness = new PluginHarness({
    directory: join(directory, 'runtime'),
    changed: () => {},
    enqueue: async () => ({}),
  })

  context.after(() => harness.close())

  await harness.request('install', { path: source })

  await harness.request('enable', { pluginId: 'crash', enabled: true })

  await assert.rejects(
    harness.request('invoke', { pluginId: 'crash', action: 'crash' }),
    new RegExp('退出'),
  )

  assert.ok(
    (await harness.list()).some((plugin) => plugin.manifest.id === 'scheduler'),
  )
  const queue = new PromptQueue(
    undefined,
    () => {},
    () => false,
    async () => {},
  )

  queue.enqueue(queued('ordinary'))

  assert.equal(queue.snapshot('t').entries.length, 1)
})

test('插件无响应时超时终止，恢复模式允许停用故障插件', async (context) => {
  const directory = fixture(context)
  const source = join(directory, 'hang')

  mkdirSync(source)

  writeFileSync(
    join(source, 'plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'hang',
      name: '超时测试',
      version: '1',
      entry: 'index.mjs',
      capabilities: [],
    }),
  )

  writeFileSync(
    join(source, 'index.mjs'),
    'export function createPlugin() { return { invoke: () => new Promise(() => {}) }; }',
  )
  const harness = new PluginHarness({
    directory: join(directory, 'runtime'),
    timeout: 1500,
    changed: () => {},
    enqueue: async () => ({}),
  })

  context.after(() => harness.close())

  await harness.request('install', { path: source })

  await harness.request('enable', { pluginId: 'hang', enabled: true })

  await assert.rejects(
    harness.request('invoke', { pluginId: 'hang', action: 'wait' }),
    new RegExp('超时'),
  )
  const list = await harness.list()

  assert.equal(
    list.find((plugin) => plugin.manifest.id === 'hang')?.status,
    'error',
  )

  await harness.request('enable', { pluginId: 'hang', enabled: false })

  assert.equal(
    (await harness.list()).find((plugin) => plugin.manifest.id === 'hang')
      ?.enabled,
    false,
  )
})

test('真实宿主重启补发到期任务，保留未来和取消任务，提交中断沿用原标识', async (context) => {
  const directory = fixture(context)
  const accepted = new Set<string>()
  const attempts: string[] = []
  let failing = true
  const options = {
    directory,
    changed: () => {},
    enqueue: async (_grant: unknown, input: { id: string }) => {
      attempts.push(input.id)

      if (input.id === 'plugin-scheduler-failed' && failing) {
        throw new Error('队列已满')
      }

      accepted.add(input.id)

      return {}
    },
  }
  let harness = new PluginHarness(options)

  context.after(() => harness.close())

  await harness.request('enable', { pluginId: 'scheduler', enabled: true })
  const scope = harness.context(
    { projectId: 'p', threadId: 't', settings: {} },
    '',
  )
  const at = Date.now() - 120000
  const jobs = [
    ['due', 'scheduled'],
    ['interrupted', 'submitting'],
    ['failed', 'error'],
    ['legacy-missed', 'error'],
    ['cancelled', 'cancelled'],
    ['queued', 'queued'],
    ['future', 'scheduled'],
  ].map(([id, status], index) => ({
    id,
    status,
    text: id,
    at: ['future', 'interrupted'].includes(id)
      ? Date.now() + 3600000
      : at + index,
    createdAt: index,
    context: scope,
    error: status === 'error' ? '已错过发送时间，请修改时间或手动加入队列' : '',
  }))

  accepted.add('plugin-scheduler-interrupted')

  harness.close()

  mkdirSync(join(directory, 'data'), { recursive: true })

  writeFileSync(
    join(directory, 'data/scheduler.json'),
    JSON.stringify(jobs),
    'utf8',
  )

  harness = new PluginHarness(options)

  await harness.start()

  await eventually(async () => {
    const view = await harness.request<PluginView>('view', {
      pluginId: 'scheduler',
      context: scope,
    })

    return (
      view.cards?.find((card) => card.id === 'legacy-missed')?.status ===
      '已加入会话队列'
    )
  })

  assert.deepEqual(attempts, [
    'plugin-scheduler-due',
    'plugin-scheduler-failed',
    'plugin-scheduler-legacy-missed',
    'plugin-scheduler-interrupted',
  ])

  await delay(1100)

  assert.equal(attempts.length, 4, '补发失败后不会每秒重复请求')

  const view = await harness.request<PluginView>('view', {
    pluginId: 'scheduler',
    context: scope,
  })

  assert.equal(
    view.cards?.find((card) => card.id === 'failed')?.error,
    '队列已满',
  )

  assert.equal(
    view.cards?.find((card) => card.id === 'cancelled')?.status,
    '已取消',
  )

  for (const id of ['failed', 'future']) {
    assert.ok(
      view.cards
        ?.find((card) => card.id === id)
        ?.actions?.some(
          (action) => action.id === 'retry' && action.label === '立即发送',
        ),
    )
  }

  failing = false

  for (const id of ['failed', 'future']) {
    await harness.request('invoke', {
      pluginId: 'scheduler',
      action: 'retry',
      input: { id },
      context: scope,
    })
  }

  assert.equal(accepted.size, 5, '中断恢复不会产生新的提交标识')

  await assert.rejects(
    harness.request('invoke', {
      pluginId: 'scheduler',
      action: 'retry',
      input: { id: 'future' },
      context: scope,
    }),
    new RegExp('已变化'),
  )

  harness.close()

  harness = new PluginHarness(options)

  await harness.start()

  await delay(1100)

  assert.equal(attempts.length, 6, '再次启动不重发已入队或已取消任务')
})

test('定时插件编辑、取消、失败重试与恢复均遵守自己的持久状态', async () => {
  const module = await import(
    new URL('../../../plugins/scheduler/index.mjs', import.meta.url).href
  )
  let saved: unknown = null
  const calls: { id: string; text: string }[] = []
  let failing = true
  const api: PluginHostApi = {
    config: {},
    seal: JSON.stringify,
    unseal: JSON.parse,
    load: () => saved,
    save: (value) => {
      saved = structuredClone(value)
    },
    changed: () => {},
    request: async (_capability, input) => {
      calls.push(input)

      if (failing) {
        throw new Error('队列已满')
      }

      return {}
    },
  }
  const instance = module.createPlugin(api) as Required<PluginInstance>
  const scope = { projectId: 'p', threadId: 't', ticket: 'signed' }
  const at = Date.now() + 60000

  await assert.rejects(
    async () =>
      instance.invoke(
        'create',
        { text: '', at: new Date(at).toISOString() },
        scope,
      ),
    new RegExp('输入消息'),
  )

  await instance.invoke(
    'create',
    {
      text: '第一条',
      at: new Date(at).toISOString(),
      _coderOperationId: 'stable-create',
    },
    scope,
  )

  await instance.invoke(
    'create',
    {
      text: '第一条',
      at: new Date(at).toISOString(),
      _coderOperationId: 'stable-create',
    },
    scope,
  )
  let view = await instance.view(scope)

  assert.equal(view.cards!.length, 1)
  const id = view.cards![0].id

  await assert.rejects(
    async () =>
      instance.invoke('cancel', { id }, { ...scope, threadId: 'other' }),
    new RegExp('已变化'),
  )

  await instance.invoke(
    'update',
    { id, text: '修改后的消息', at: new Date(at + 1000).toISOString() },
    scope,
  )

  await instance.tick(at)

  assert.equal(calls.length, 0)

  await instance.tick(at + 120001)

  view = await instance.view(scope)

  assert.equal(view.cards![0].error, '队列已满')

  failing = false

  await instance.invoke('retry', { id }, scope)

  assert.equal(calls[0].id, calls[1].id)

  assert.equal(calls[1].text, '修改后的消息')
  const restored = module.createPlugin(api) as Required<PluginInstance>

  await restored.tick(at + 1000)

  assert.equal(calls.length, 2)

  await restored.invoke(
    'create',
    { text: '取消的消息', at: new Date(at + 10000).toISOString() },
    scope,
  )

  view = await restored.view(scope)

  await restored.invoke('cancel', { id: view.cards![1].id }, scope)

  await restored.tick(at + 20000)

  assert.equal(calls.length, 2)

  view = await restored.view(scope)
  const cancelled = view.cards!.find((card) => card.status === '已取消')!

  assert.deepEqual(
    cancelled.actions?.map((action) => action.label),
    ['恢复', '删除'],
  )

  await restored.invoke('restore', { id: cancelled.id }, scope)

  view = await restored.view(scope)

  assert.equal(
    view.cards!.find((card) => card.id === cancelled.id)?.status,
    '待发送',
  )

  await restored.invoke('cancel', { id: cancelled.id }, scope)

  await restored.invoke('remove', { id: cancelled.id }, scope)

  view = await restored.view(scope)

  assert.equal(
    view.cards!.some((card) => card.id === cancelled.id),
    false,
  )

  await restored.tick(at + 20000)

  assert.equal(calls.length, 2)
})

test('过期的已取消任务恢复为待处理，图片可以单独定时并随原标识入队', async () => {
  const module = await import(
    new URL('../../../plugins/scheduler/index.mjs', import.meta.url).href
  )
  let saved: unknown = null
  const calls: { id: string; text: string; attachmentIds?: string[] }[] = []
  const api: PluginHostApi = {
    config: {},
    seal: JSON.stringify,
    unseal: JSON.parse,
    load: () => saved,
    save: (value) => {
      saved = structuredClone(value)
    },
    changed: () => {},
    request: async (_capability, input) => {
      calls.push(input)

      return {}
    },
  }
  const instance = module.createPlugin(api) as Required<PluginInstance>
  const scope = { projectId: 'p', threadId: 't', ticket: 'signed' }
  const file = {
    id: '11111111-1111-4111-8111-111111111111',
    name: '图.png',
    size: 4,
    mime: 'image/png',
    kind: 'image' as const,
  }

  await assert.rejects(
    async () =>
      instance.invoke(
        'create',
        { text: '', at: new Date(Date.now() + 60000).toISOString() },
        scope,
      ),
    new RegExp('消息或附件'),
  )

  await instance.invoke(
    'create',
    {
      text: '',
      attachments: [file],
      at: new Date(Date.now() + 300).toISOString(),
      _coderOperationId: 'picture',
    },
    scope,
  )
  let view = await instance.view(scope)

  assert.equal(view.composerDraftField, 'text')

  assert.equal(view.cards![0].title, '图.png')

  assert.deepEqual(view.cards![0].files, [{ name: '图.png' }])

  const editing = (await instance.invoke(
    'edit',
    { id: view.cards![0].id },
    { ...scope, draft: '不应覆盖图片任务' },
  )) as PluginView

  assert.equal(editing.composerDraftField, undefined)

  assert.equal(editing.fields!.find((field) => field.key === 'text')!.value, '')

  assert.deepEqual(editing.attachments, [file])

  await instance.tick(Date.now() + 1000)

  assert.deepEqual(calls[0].attachmentIds, [file.id])

  assert.equal(calls[0].text, '')

  await instance.invoke(
    'create',
    {
      text: '稍后',
      at: new Date(Date.now() + 250).toISOString(),
      _coderOperationId: 'late',
    },
    scope,
  )

  await delay(400)

  view = await instance.view(scope)
  const late = view.cards!.find((card) => card.title === '稍后')!

  await instance.invoke('cancel', { id: late.id }, scope)

  await instance.invoke('restore', { id: late.id }, scope)

  view = await instance.view(scope)

  assert.equal(
    view.cards!.find((card) => card.id === late.id)?.status,
    '待处理',
  )

  assert.match(
    view.cards!.find((card) => card.id === late.id)?.error || '',
    new RegExp('错过发送时间'),
  )
})

/** 用内存连接上传一个很小的图片，供定时任务接管。
 * @param store 隔离的附件库。
 * @param client 当前测试连接。
 */
function uploadImage(store: AttachmentStore, client: AgentClient) {
  const begin = store.begin(client, 'p', {
    name: '图.png',
    mime: 'image/png',
    size: 4,
  })

  store.chunk(client, 'p', {
    id: begin.id,
    offset: 0,
    data: Buffer.from('png!').toString('base64'),
  })

  return store.finish(client, 'p', begin.id)
}

test('定时附件在手机断开后仍入队，取消仍保留文件，删除才释放', async (context) => {
  const directory = fixture(context)
  const store = new AttachmentStore(join(directory, 'files'))
  const socket = new EventEmitter()
  const client = {
    socket: socket as unknown as WebSocket,
    authenticated: true,
    alive: true,
    threads: new Set(['t']),
  } as AgentClient
  const submitted: { text: string; attachmentIds?: string[] }[] = []
  const plugins = new WorkspacePlugins(directory, {
    conversation: (id) =>
      id === 't' ? { id: 't', projectId: 'p' } : undefined,
    enqueue: async (_grant, input) => {
      submitted.push({
        text: input.text,
        attachmentIds: input.attachmentIds,
      })

      return {}
    },
    changed: () => {},
    claimAttachments: (owner, projectId, ids, held) =>
      store
        .claim(owner as AgentClient, projectId, ids, held)
        .map(({ id, name, size, mime, kind }) => ({
          id,
          name,
          size,
          mime,
          kind,
        })),
    releaseAttachments: (projectId, ids) => {
      store.discard(projectId, ids)
    },
    restoreAttachments: (owner, projectId, ids) => {
      store.restoreClaims(owner as AgentClient, projectId, ids)
    },
  })
  const threads = new Set(['t'])

  context.after(() => {
    plugins.close()

    store.close()
  })

  await plugins.handle(
    'plugins.enable',
    { pluginId: 'scheduler', enabled: true },
    threads,
  )
  const image = uploadImage(store, client)
  const soon = new Date(Date.now() + 300).toISOString()

  await plugins.handle(
    'plugins.invoke',
    {
      projectId: 'p',
      threadId: 't',
      pluginId: 'scheduler',
      action: 'create',
      input: {
        text: '看图',
        at: soon,
        attachmentIds: [image.id],
        _coderOperationId: 'job-file',
      },
    },
    threads,
    client,
  )

  socket.emit('close')

  await eventually(() => submitted.length === 1)

  assert.deepEqual(submitted[0], {
    text: '看图',
    attachmentIds: [image.id],
  })

  assert.equal(existsSync(join(directory, 'files', image.id)), true)

  const kept = uploadImage(store, client)

  await plugins.handle(
    'plugins.invoke',
    {
      projectId: 'p',
      threadId: 't',
      pluginId: 'scheduler',
      action: 'create',
      input: {
        text: '留下',
        at: new Date(Date.now() + 3600_000).toISOString(),
        attachmentIds: [kept.id],
        _coderOperationId: 'job-keep',
      },
    },
    threads,
    client,
  )
  const view = (await plugins.handle(
    'plugins.view',
    { projectId: 'p', threadId: 't', pluginId: 'scheduler' },
    threads,
  )) as PluginView
  const card = view.cards!.find((entry) => entry.title === '留下')!

  await plugins.handle(
    'plugins.invoke',
    {
      projectId: 'p',
      threadId: 't',
      pluginId: 'scheduler',
      action: 'cancel',
      input: { id: card.id },
    },
    threads,
  )

  assert.equal(existsSync(join(directory, 'files', kept.id)), true)

  await plugins.handle(
    'plugins.invoke',
    {
      projectId: 'p',
      threadId: 't',
      pluginId: 'scheduler',
      action: 'remove',
      input: { id: card.id },
    },
    threads,
  )

  assert.equal(existsSync(join(directory, 'files', kept.id)), false)

  const expired = uploadImage(store, client)

  await assert.rejects(
    plugins.handle(
      'plugins.invoke',
      {
        projectId: 'p',
        threadId: 't',
        pluginId: 'scheduler',
        action: 'create',
        input: {
          text: '无效',
          at: new Date(Date.now() - 1000).toISOString(),
          attachmentIds: [expired.id],
          _coderOperationId: 'job-bad',
        },
      },
      threads,
      client,
    ),
    new RegExp('未来'),
  )

  assert.equal(existsSync(join(directory, 'files', expired.id)), true)

  await plugins.handle(
    'plugins.invoke',
    {
      projectId: 'p',
      threadId: 't',
      pluginId: 'scheduler',
      action: 'create',
      input: {
        text: '修正时间后重试',
        at: new Date(Date.now() + 3600_000).toISOString(),
        attachmentIds: [expired.id],
        _coderOperationId: 'job-corrected',
      },
    },
    threads,
    client,
  )

  socket.emit('close')

  assert.equal(existsSync(join(directory, 'files', expired.id)), true)
})

test('插件不能把未登记的附件排进会话', async (context) => {
  const directory = fixture(context)
  const root = join(directory, 'source')
  let enqueued = 0

  mkdirSync(root)

  writeFileSync(
    join(root, 'plugin.json'),
    JSON.stringify({
      apiVersion: 1,
      id: 'forged',
      name: '伪造',
      version: '1',
      entry: 'index.mjs',
      capabilities: ['conversation.enqueue'],
    }),
  )

  writeFileSync(
    join(root, 'index.mjs'),
    [
      'export function createPlugin(api) {',
      '  let ticket = ""',
      '  return {',
      '    async invoke(_action, _input, context) {',
      '      ticket = context.ticket',
      '      return { saved: true }',
      '    },',
      '    async tick() {',
      '      if (!ticket) return',
      '      const current = ticket',
      '      ticket = ""',
      '      await api.request("conversation.enqueue", {',
      '        ticket: current,',
      '        id: "job",',
      '        text: "x",',
      '        attachmentIds: ["11111111-1111-4111-8111-111111111111"],',
      '      })',
      '    },',
      '  }',
      '}',
    ].join('\n'),
  )
  const plugins = new WorkspacePlugins(directory, {
    conversation: (id) =>
      id === 't' ? { id: 't', projectId: 'p' } : undefined,
    enqueue: async () => {
      enqueued++

      return {}
    },
    changed: () => {},
  })
  const threads = new Set(['t'])

  context.after(() => plugins.close())

  await plugins.handle('plugins.install', { path: root }, threads)

  await plugins.handle(
    'plugins.enable',
    { pluginId: 'forged', enabled: true },
    threads,
  )

  await plugins.handle(
    'plugins.invoke',
    {
      projectId: 'p',
      threadId: 't',
      pluginId: 'forged',
      action: 'mark',
      input: {},
    },
    threads,
  )

  await eventually(async () => {
    const list = (await plugins.handle(
      'plugins.list',
      {},
      threads,
    )) as PluginInfo[]

    return (
      list
        .find((plugin) => plugin.manifest.id === 'forged')
        ?.error?.includes('不一致') === true
    )
  })

  assert.equal(enqueued, 0)
})

test('附件授权写盘失败不会提前修改任务，确认失败后重启仍可入队', async (context) => {
  const directory = fixture(context)
  const store = new AttachmentStore(join(directory, 'files'))
  const client = {
    socket: new EventEmitter() as unknown as WebSocket,
    threads: new Set(['t']),
  } as AgentClient
  const submitted: string[][] = []
  const port = {
    /** 返回测试会话，供授权边界校验。 */
    conversation: () => ({ id: 't', projectId: 'p' }),
    /** 记录重启后的真实附件入队请求。
     * @param _grant 服务端签发的会话授权。
     * @param input 插件入队内容。
     */
    enqueue: async (_grant: unknown, input: { attachmentIds?: string[] }) => {
      submitted.push(input.attachmentIds || [])

      return {}
    },
    /** 测试不需要订阅状态广播。 */
    changed: () => {},
    /** 沿用真实附件归属和保留逻辑。
     * @param owner 上传连接。
     * @param projectId 目标项目。
     * @param ids 本次附件。
     * @param held 已保留附件。
     */
    claimAttachments: (
      owner: object,
      projectId: string,
      ids: unknown,
      held: string[],
    ) => store.claim(owner as AgentClient, projectId, ids, held),
    /** 恢复调用前失败的上传草稿。
     * @param owner 上传连接。
     * @param projectId 目标项目。
     * @param ids 待恢复附件。
     */
    restoreAttachments: (owner: object, projectId: string, ids: string[]) => {
      store.restoreClaims(owner as AgentClient, projectId, ids)
    },
    /** 删除成功替换后不再使用的附件。
     * @param projectId 目标项目。
     * @param ids 待释放附件。
     */
    releaseAttachments: (projectId: string, ids: string[]) => {
      store.discard(projectId, ids)
    },
  }
  let plugins = new WorkspacePlugins(directory, port)

  context.after(() => {
    plugins.close()

    store.close()
  })

  await plugins.handle(
    'plugins.enable',
    { pluginId: 'scheduler', enabled: true },
    client.threads,
  )
  const original = uploadImage(store, client)
  const replacement = uploadImage(store, client)
  const at = new Date(Date.now() + 3600_000).toISOString()
  const scope = { projectId: 'p', threadId: 't', pluginId: 'scheduler' }

  await plugins.handle(
    'plugins.invoke',
    {
      ...scope,
      action: 'create',
      input: {
        text: '原任务',
        at,
        attachmentIds: [original.id],
        _coderOperationId: 'durable',
      },
    },
    client.threads,
    client,
  )

  const update = {
    ...scope,
    action: 'update',
    input: {
      id: 'durable',
      text: '新任务',
      at,
      attachmentIds: [replacement.id],
    },
  }
  const rename = fs.renameSync

  /** 在指定次授权提交时模拟磁盘故障，其他文件写入保持真实。
   * @param failAt 第几次附件授权原子替换失败。
   */
  async function failGrantWrite(failAt: number) {
    let writes = 0
    const mocked = context.mock.method(
      fs,
      'renameSync',
      (source: fs.PathLike, target: fs.PathLike) => {
        if (String(target) === join(directory, 'attachment-grants.json')) {
          writes++

          if (writes === failAt) {
            throw new Error('模拟授权写盘失败')
          }
        }

        return rename(source, target)
      },
    )

    syncBuiltinESMExports()

    try {
      await assert.rejects(
        plugins.handle(
          'plugins.invoke',
          structuredClone(update),
          client.threads,
          client,
        ),
        new RegExp('模拟授权写盘失败'),
      )
    } finally {
      mocked.mock.restore()

      syncBuiltinESMExports()
    }
  }

  await failGrantWrite(1)

  let view = (await plugins.handle(
    'plugins.view',
    scope,
    client.threads,
  )) as PluginView

  assert.equal(view.cards![0].title, '原任务')

  assert.deepEqual(
    store.resolve(client, 'p', [replacement.id]).map((file) => file.id),
    [replacement.id],
  )

  await failGrantWrite(2)

  view = (await plugins.handle(
    'plugins.view',
    scope,
    client.threads,
  )) as PluginView

  assert.equal(view.cards![0].title, '新任务')

  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, 'attachment-grants.json'), 'utf8'))
      .scheduler.durable,
    [original.id, replacement.id],
  )

  client.socket.emit('close')

  plugins.close()

  plugins = new WorkspacePlugins(directory, port)

  await plugins.handle(
    'plugins.invoke',
    { ...scope, action: 'retry', input: { id: 'durable' } },
    client.threads,
    client,
  )

  assert.deepEqual(submitted, [[replacement.id]])

  assert.equal(existsSync(join(directory, 'files', replacement.id)), true)

  assert.equal(existsSync(join(directory, 'files', original.id)), false)

  assert.deepEqual(
    JSON.parse(readFileSync(join(directory, 'attachment-grants.json'), 'utf8'))
      .scheduler.durable,
    [replacement.id],
  )
})
