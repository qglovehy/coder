import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import { createPinia, setActivePinia } from 'pinia'
import {
  effectScope,
  h,
  nextTick,
  ref,
  watchEffect,
  renderSlot,
  type SetupContext,
} from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import { message } from '../src/services/message'
import { useMessageError } from '../src/composables/useMessageError'
import { messageNotice } from '../src/services/message'
import { useProjectStore } from '../src/store/project'
import { useThreadStore } from '../src/store/thread'
import { useUsageStore } from '../src/store/usage'
import { usePreferencesStore } from '../src/store/preferences'
import { composerContext } from '../src/services/composerDrafts'
import { transport } from '../src/services/transport'
import { applicationLocked } from '../src/services/platform'
import type { useWorkspace } from '../src/composables/useWorkspace'
import type { useComposerDrafts } from '../src/composables/useComposerDrafts'
import type { useAttachments } from '../src/composables/useAttachments'
import type { createTurnCompletionNotifier } from '../src/services/turnNotifications'
import type {
  RemoteConversation,
  RemoteExecution,
  RemoteMessage,
  RemoteModel,
  RemoteModelCatalogEntry,
  RemotePromptQueue,
} from '../src/types/protocol'
import type { AttachmentDraft } from '../src/composables/useAttachments'
import { attachmentDraft } from '../src/composables/useAttachments'
import { useModelSettings } from '../src/composables/useModelSettings'
import { useProjectPicker } from '../src/composables/useProjectPicker'
import { normalizePromptCategories } from '../src/services/promptCategories'

for (const outcome of ['success', 'failure', 'turn-changed'] as const) {
  test(`批量引导按顺序处理电脑和本地队列，保留未确认条目（${outcome}）`, async (context) => {
    setActivePinia(createPinia())
    const scope = effectScope()
    const threads = useThreadStore()
    const preferences = usePreferencesStore()

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '会话',
      updatedAt: 0,
      turns: [{ id: 'turn', status: 'inProgress', items: [] }],
    }

    threads.activeTurnId = 'turn'
    const remote = {
      id: 'remote',
      threadId: 'thread',
      projectId: 'project',
      text: '电脑引导',
      attachments: [],
      status: 'pending' as const,
      error: '',
    }
    const compact = { ...remote, id: 'compact', kind: 'compact' as const }

    threads.promptQueue = {
      threadId: 'thread',
      revision: 1,
      acceptedIds: [remote.id, compact.id],
      entries: [remote, compact],
    }
    const calls: string[] = []
    let finishRemote!: () => void
    const ack = new Promise<void>((resolve) => {
      finishRemote = resolve
    })

    context.mock.method(transport, 'request', async (action, payload) => {
      const request = payload as { expectedTurnId: string; text?: string }

      assert.equal(request.expectedTurnId, 'turn')

      if (action === 'promptQueue.steer') {
        calls.push('电脑引导')

        await ack

        if (outcome === 'turn-changed') {
          threads.activeTurnId = 'next-turn'
        }

        return { ...threads.promptQueue, revision: 2, entries: [compact] }
      }

      assert.equal(action, 'turn.steer')

      calls.push(request.text!)

      if (outcome === 'failure') {
        throw new Error('引导响应中断')
      }

      return { turnId: 'turn' }
    })
    const workspace = scope.run(() =>
      workspaceFixture({
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>),
    )!

    workspace.cliCapabilities.value = ['turn.steer']

    for (const text of ['第一条本地引导', '第二条本地引导']) {
      workspace.promptQueue.enqueue({
        context: composerContext(preferences.agentContext, 'project', 'thread'),
        text,
        attachments: [],
        model: '',
        effort: '',
      })
    }

    try {
      const send = workspace.steerAllQueuedPrompts()

      assert.equal(await workspace.steerAllQueuedPrompts(), false)

      assert.deepEqual(calls, ['电脑引导'])

      finishRemote()

      assert.equal(await send, outcome === 'success')

      assert.deepEqual(calls, [
        '电脑引导',
        ...(outcome === 'turn-changed' ? [] : ['第一条本地引导']),
        ...(outcome === 'success' ? ['第二条本地引导'] : []),
      ])

      assert.deepEqual(
        threads.promptQueue?.entries.map(({ id }) => id),
        ['compact'],
      )

      assert.deepEqual(
        workspace.promptQueue.current.value.map(({ text }) => text),
        outcome === 'success' ? [] : ['第一条本地引导', '第二条本地引导'],
      )

      if (outcome === 'failure') {
        assert.equal(workspace.promptQueue.current.value[0].status, 'error')
      }
    } finally {
      finishRemote()

      scope.stop()
    }
  })
}

test('工作区额度推送从 12% 跳到 9% 时弹出提醒，无需打开会话且锁定时延后', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const warning = context.mock.method(message, 'warning', () => {})
  let listener!: (event: RemoteMessage) => void
  const cycle = Math.floor(Date.now() / 1000) + 18000

  scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
      },
    ),
  )

  /** 模拟电脑端推送实际的账号额度。
   * @param remaining 本次事件的剩余比例。
   * @param fetchedAt 递增的快照时间。
   */
  function push(remaining: number, fetchedAt: number) {
    listener({
      version: 1,
      type: 'event',
      action: 'usage.updated',
      payload: {
        fetchedAt,
        buckets: [
          {
            id: 'codex',
            name: 'Codex',
            primary: {
              usedPercent: 100 - remaining,
              windowDurationMins: 300,
              resetsAt: cycle,
            },
            secondary: null,
          },
        ],
      },
    })
  }

  try {
    push(12, 1)

    await nextTick()

    assert.equal(warning.mock.callCount(), 0)

    applicationLocked.value = true

    push(9, 2)

    await nextTick()

    assert.equal(warning.mock.callCount(), 0)

    applicationLocked.value = false

    await nextTick()

    assert.equal(useThreadStore().current, null)

    assert.equal(warning.mock.callCount(), 1)

    assert.equal(warning.mock.calls[0].arguments[0], 'Codex 5 小时额度仅剩 9%')

    push(5, 3)

    await nextTick()

    assert.equal(warning.mock.callCount(), 1)
  } finally {
    scope.stop()

    applicationLocked.value = false
  }
})

test('未登录可打开独立聊天草稿，重复点击只请求一次，发送仍需登录', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const projects = useProjectStore()
  const threads = useThreadStore()
  const requests: string[] = []
  let finish!: (value: unknown) => void

  context.mock.method(projects, 'load', async () => {})
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        projectPicker: useProjectPicker,
        subscribe: () => {},
        request: async (action) => {
          requests.push(action)

          return new Promise((resolve) => {
            finish = resolve
          })
        },
      } as Parameters<typeof workspaceFixture>[1],
    ),
  )!

  try {
    projects.currentProjectId = 'repository'

    threads.current = {
      id: 'previous-project-thread',
      projectId: 'repository',
      name: '之前打开的项目会话',
      updatedAt: 0,
      turns: [],
    }

    workspace.authentication.state.value = { state: 'required' }
    const pending = workspace.newThread()

    await workspace.newThread()

    assert.deepEqual(requests, ['project.chat'])

    assert.equal(projects.currentProjectId, 'repository')

    finish({ id: 'general-chat', name: '聊天', path: 'C:/isolated/chats' })

    await pending

    assert.equal(projects.currentProjectId, 'general-chat')

    assert.equal(
      threads.current,
      null,
      '新聊天进入独立草稿，不继续之前的项目会话',
    )

    assert.ok(projects.groups.some((group) => group.id === 'general-chat'))

    workspace.draft.value = '登录后发送'

    assert.equal(await workspace.send(), undefined)

    assert.equal(workspace.draft.value, '登录后发送')

    await workspace.newThread('repository')

    assert.equal(projects.currentProjectId, 'general-chat')

    assert.deepEqual(requests, ['project.chat'])

    workspace.authentication.state.value = { state: 'authenticated' }

    await workspace.newThread('repository')

    assert.equal(projects.currentProjectId, 'repository')

    assert.deepEqual(requests, ['project.chat'])

    workspace.projectPicker.open()

    assert.equal(workspace.projectPicker.visible.value, true)

    workspace.projectPicker.select('selected-repository')

    assert.equal(projects.currentProjectId, 'selected-repository')

    assert.equal(workspace.projectPicker.visible.value, false)

    assert.deepEqual(
      requests,
      ['project.chat'],
      '项目选择进入草稿，不创建独立聊天或空会话',
    )

    const rejected = workspace.newThread()

    workspace.removeProject('repository')

    projects.currentProjectId = 'another-project'

    const currentProjectId = projects.currentProjectId

    finish({ id: 'general-chat', name: '聊天', path: 'C:/isolated/chats' })

    await rejected

    assert.equal(
      projects.currentProjectId,
      currentProjectId,
      '期间切换工作区后旧响应不覆盖选择',
    )
  } finally {
    scope.stop()
  }
})

test('已有 APP 列表缓存时连接恢复不遮挡列表，点击过期会话提示归档或删除并同步代理列表', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const projects = useProjectStore()
  const threads = useThreadStore()

  projects.cached = true

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      threads: [],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]
  const refreshed = context.mock.method(projects, 'refresh', async () => {})
  let failure = '会话归档状态已变化，请刷新列表'

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'thread.resume')

    throw new Error(failure)
  })
  const workspace = scope.run(() => {
    const result = workspaceFixture({
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>)

    useMessageError(result.visibleThreadError)

    return result
  })!

  try {
    workspace.connecting.value = true

    assert.equal(workspace.sidebarLoading.value, false)

    workspace.connecting.value = false

    for (const error of [
      '会话归档状态已变化，请刷新列表',
      '会话不存在或不属于当前项目',
    ]) {
      failure = error

      assert.equal(
        await workspace.selectThread('project', 'cached-thread'),
        false,
      )

      await nextTick()

      assert.equal(messageNotice.value?.text, error)

      assert.equal(threads.error, error)
    }

    assert.equal(refreshed.mock.callCount(), 2)
  } finally {
    scope.stop()

    message.close()
  }
})

for (const saved of [false, true]) {
  test(`App 启动${saved ? '有' : '无'}连接配置时不弹窗，后台失败后仍等待用户打开`, async (context) => {
    context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

    setActivePinia(createPinia())
    const preferences = usePreferencesStore()

    preferences.$patch({
      agentUrl: saved ? 'ws://pc:8787' : '',
      agentToken: saved ? 'fixture' : '',
    })
    const scope = effectScope()
    let mounted = () => {}
    let attempts = 0
    let rejectConnection!: (cause: Error) => void
    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref([]),
          uploading: ref(false),
          picking: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: () => {},
          mounted: (callback) => {
            mounted = callback
          },
          connect: (url, token) => {
            attempts++

            assert.equal(url, 'ws://pc:8787')

            assert.equal(token, 'fixture')

            return new Promise<void>((_, reject) => {
              rejectConnection = reject
            })
          },
        },
      ),
    )!

    try {
      assert.equal(workspace.connectionVisible.value, false)

      mounted()

      assert.equal(attempts, saved ? 1 : 0)

      assert.equal(workspace.connecting.value, saved)

      assert.equal(workspace.connectionVisible.value, false)

      if (saved) {
        rejectConnection(new Error('电脑离线'))

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(workspace.connectionVisible.value, false)

        assert.equal(workspace.connecting.value, false)

        assert.equal(workspace.connectionError.value, '电脑离线')
      }

      workspace.connectionVisible.value = true
      const manualConnection = workspace.connect('ws://pc:8787', 'fixture')

      rejectConnection(new Error('口令错误'))

      await manualConnection

      assert.equal(workspace.connectionVisible.value, true)

      assert.equal(workspace.connectionError.value, '口令错误')

      assert.deepEqual(usePreferencesStore().connectionHistory, [])

      const closedConnection = workspace.connect('ws://pc:8787', 'fixture')

      workspace.connectionVisible.value = false

      rejectConnection(new Error('连接超时'))

      await closedConnection

      assert.equal(workspace.connectionVisible.value, false)
    } finally {
      scope.stop()
    }
  })
}

test('开启全能模式时读取尚未查询的 API Key 额度，首页重进和等待不重复查询', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const provider = 'api-0123456789abcdef0123456789abcdef'
  const omni = ref(false)
  const local = ref(true)
  const usage = useUsageStore()
  let listener!: (event: RemoteMessage) => void
  let finishProjects!: () => void
  const projectsPending = new Promise<void>((resolve) => {
    finishProjects = resolve
  })
  const snapshot = { buckets: [], fetchedAt: 123 }
  const reads = context.mock.method(transport, 'request', async (action) => {
    if (action === 'usage.read') {
      return snapshot
    }

    assert.equal(action, 'model.list')

    return []
  })

  usePreferencesStore().activateCli(provider)

  context.mock.method(useProjectStore(), 'refresh', () => projectsPending)

  context.mock.method(useThreadStore(), 'refresh', async () => true)

  scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        omniMode: () => omni.value,
        isLocalConnection: (id) => local.value && id === provider,
        request: async () => ({
          cliProvider: provider,
          cliProviders: [provider],
          capabilities: ['workspace.unified', 'usage.read', 'thread.read'],
        }),
      },
    ),
  )

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))
    const usageReads = () =>
      reads.mock.calls.filter(
        ({ arguments: [action] }) => action === 'usage.read',
      )

    assert.equal(usageReads().length, 0)

    omni.value = true

    await nextTick()

    assert.equal(usageReads().length, 0, '本地接入无需查询')

    local.value = false

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(useThreadStore().current, null)

    assert.equal(usageReads().length, 1)

    assert.equal(usage.snapshot.fetchedAt, snapshot.fetchedAt)

    omni.value = false

    await nextTick()

    omni.value = true

    await nextTick()

    context.mock.timers.tick(300000)

    assert.equal(usageReads().length, 1)
  } finally {
    finishProjects()

    scope.stop()
  }
})

test('API Key 进入会话获取额度后每五分钟自动刷新，保留手动刷新且切换时重置计时', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  const usage = useUsageStore()
  const provider = 'api-0123456789abcdef0123456789abcdef'
  const local = ref(false)
  let listener!: (event: RemoteMessage) => void
  const catalog = ['first', 'second'].map((id) => ({
    id,
    name: id,
    isDefault: id === 'first',
    efforts: [],
  }))

  preferences.activateCli(provider)

  preferences.unifiedWorkspace = true

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(threads, 'refresh', async () => true)

  context.mock.method(
    threads,
    'open',
    async (projectId: string, threadId: string) => {
      threads.current = {
        id: threadId,
        projectId,
        name: threadId,
        turns: [],
        updatedAt: 1,
        execution: { provider, model: 'first' },
      }

      return true
    },
  )
  const reads = context.mock.method(usage, 'refresh', async () => {})

  context.mock.method(transport, 'request', async () => catalog)
  const settings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: { handle: async () => {} } as unknown as ReturnType<
          typeof createTurnCompletionNotifier
        >,
        modelSettings: settings,
        isLocalConnection: (id) => local.value && id === provider,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action, payload) => {
          if (action === 'thread.execution') {
            return {
              ...threads.current,
              execution: (payload as { execution: RemoteExecution }).execution,
            }
          }

          return {
            cliProvider: provider,
            cliProviders: [provider],
            capabilities: ['workspace.unified', 'usage.read', 'thread.read'],
          }
        },
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(reads.mock.callCount(), 0, '未进入会话时不查询 API 额度')

    await workspace.selectThread('project', 'one')

    assert.equal(reads.mock.callCount(), 1)

    await workspace.selectThread('project', 'one')

    listener({
      version: 1,
      type: 'event',
      action: 'turn.completed',
      payload: {
        threadId: 'one',
        turn: { id: 'turn', status: 'completed', items: [] },
      },
    })

    context.mock.timers.tick(299999)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(reads.mock.callCount(), 1)

    context.mock.timers.tick(1)

    assert.equal(reads.mock.callCount(), 2, '五分钟到期自动查询')

    context.mock.timers.tick(300000)

    assert.equal(reads.mock.callCount(), 3, '继续每五分钟查询一次')

    usage.snapshot = { buckets: [], fetchedAt: 123 }

    settings.selectModel('second')

    context.mock.timers.tick(200)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(reads.mock.callCount(), 3)

    assert.equal(usage.snapshot.fetchedAt, 123, '换模型保留已获取的额度')

    await usage.refresh(true)

    assert.equal(reads.mock.callCount(), 4, '手动刷新仍可请求')

    await workspace.selectThread('project', 'two')

    assert.equal(reads.mock.callCount(), 5)

    context.mock.timers.tick(299999)

    assert.equal(reads.mock.callCount(), 5, '切换会话后重新计时')

    context.mock.timers.tick(1)

    assert.equal(reads.mock.callCount(), 6)

    await workspace.selectThread('project', 'one')

    assert.equal(reads.mock.callCount(), 7, '离开后重新进入会话再自动读取一次')

    local.value = true

    await workspace.selectThread('project', 'local')

    assert.equal(workspace.localModel.value, true)

    assert.equal(workspace.usageAvailable.value, true)

    context.mock.timers.tick(300000)

    assert.equal(reads.mock.callCount(), 7, '本地接入跳过会话查询和自动刷新')

    listener({
      version: 1,
      type: 'event',
      action: 'transport.disconnected',
      payload: null,
    })

    context.mock.timers.tick(300000)

    assert.equal(reads.mock.callCount(), 7, '断线后停止轮询')
  } finally {
    scope.stop()
  }
})

test('统一项目列表挂起时，额度和模型独立加载，不等待全量项目会话', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  let listener!: (event: RemoteMessage) => void
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const projectRequest = context.mock.method(
    useProjectStore(),
    'refresh',
    () => pending,
  )
  const usageRequest = context.mock.method(
    useUsageStore(),
    'refresh',
    async () => {},
  )
  const bodyRequest = context.mock.method(
    useThreadStore(),
    'refresh',
    async () => true,
  )
  const models = context.mock.method(transport, 'request', async () => [])
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async () => ({
          cliProvider: 'codex',
          cliProviders: ['codex'],
          capabilities: ['workspace.unified', 'usage.read', 'thread.read'],
        }),
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(projectRequest.mock.callCount(), 1)

    assert.equal(usageRequest.mock.callCount(), 1)

    assert.ok(
      models.mock.calls.some((call) => call.arguments[0] === 'model.list'),
    )

    assert.equal(bodyRequest.mock.callCount(), 1)

    assert.equal(workspace.connectionVisible.value, false)
  } finally {
    release()

    await new Promise<void>((resolve) => setImmediate(resolve))

    scope.stop()
  }
})

test('WS 已认证后状态查询连续失败不主动断线，自动重试后恢复项目和模型', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  let reads = 0
  let disconnects = 0
  const projects = context.mock.method(
    useProjectStore(),
    'refresh',
    async () => {},
  )

  context.mock.method(useThreadStore(), 'refresh', async () => true)

  context.mock.method(useUsageStore(), 'refresh', async () => {})
  const models = context.mock.method(transport, 'request', async () => [])
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        connect: async () => {},
        disconnect: () => {
          disconnects++
        },
        request: async () => {
          reads++

          if (reads <= 2) {
            throw new Error('电脑状态查询超时')
          }

          return {
            cliProvider: 'codex',
            cliProviders: ['codex'],
            capabilities: ['thread.read'],
          }
        },
      },
    ),
  )!

  try {
    await workspace.connect('ws://pc:8787', 'fixture')

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(usePreferencesStore().connectionHistory, [
      { url: 'ws://pc:8787', token: 'fixture' },
    ])

    assert.equal(disconnects, 0)

    assert.equal(workspace.connectionVisible.value, false)

    assert.equal(reads, 2)

    context.mock.timers.tick(3000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(reads, 3)

    assert.equal(projects.mock.callCount(), 1)

    assert.ok(
      models.mock.calls.some((call) => call.arguments[0] === 'model.list'),
    )

    assert.equal(disconnects, 0)

    assert.equal(workspace.connectionError.value, '')
  } finally {
    scope.stop()
  }
})

test('重连先获取项目、模型和额度，正文挂起不阻塞轻量信息', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const calls: string[] = []
  let listener!: (event: RemoteMessage) => void
  let finish!: (value: boolean) => void

  context.mock.method(useProjectStore(), 'refresh', async () => {
    calls.push('projects')
  })

  context.mock.method(useUsageStore(), 'refresh', async () => {
    calls.push('usage')
  })

  context.mock.method(useThreadStore(), 'refresh', () => {
    calls.push('body')

    return new Promise<boolean>((resolve) => {
      finish = resolve
    })
  })

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'model.list') {
      calls.push('models')
    }

    return []
  })

  scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async () => ({
          cliProvider: 'codex',
          cliProviders: ['codex'],
          capabilities: ['usage.read', 'thread.read'],
        }),
      },
    ),
  )

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    for (const name of ['projects', 'models', 'usage']) {
      assert.ok(calls.indexOf(name) >= 0)

      assert.ok(calls.indexOf(name) < calls.indexOf('body'))
    }

    finish(true)

    await new Promise<void>((resolve) => setImmediate(resolve))
  } finally {
    scope.stop()
  }
})

for (const target of [
  'codex2',
  'api-0123456789abcdef0123456789abcdef',
] as const) {
  for (const existing of [true, false]) {
    test(`${target} 跨接入选择 GPT 模型默认高档位：${existing ? '已有会话' : '新会话'}`, async (context) => {
      setActivePinia(createPinia())
      const scope = effectScope()
      const preferences = usePreferencesStore()
      const threads = useThreadStore()
      const projectRefresh = context.mock.method(
        useProjectStore(),
        'refresh',
        async () => {},
      )
      const sidebarStates: boolean[] = []
      const catalog = [
        {
          id: 'gpt-target',
          name: 'GPT Target',
          isDefault: true,
          defaultEffort: 'medium',
          efforts: ['low', 'medium', 'high', 'ultra'],
        },
      ]

      preferences.unifiedWorkspace = true

      if (existing) {
        threads.current = {
          id: 'thread',
          projectId: 'project',
          name: '聊天',
          updatedAt: 1,
          turns: [],
          execution: { provider: 'codex' },
          executionRevision: 0,
        }
      }

      const settings = scope.run(() =>
        useModelSettings(() => threads.current?.id || ''),
      )!

      context.mock.method(transport, 'request', async (action) => {
        assert.equal(action, 'model.list')

        return catalog
      })

      const workspace = scope.run(() =>
        workspaceFixture(
          {
            files: ref([]),
            uploading: ref(false),
            picking: ref(false),
          } as unknown as ReturnType<typeof useAttachments>,
          {
            notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
            subscribe: () => {},
            modelSettings: settings,
            request: async (action, payload) => {
              if (action === 'device.modelCatalog') {
                return [
                  {
                    provider: target,
                    models: catalog,
                    authentication: 'authenticated',
                  },
                ]
              }

              if (action === 'thread.execution') {
                sidebarStates.push(workspace.sidebarLoading.value)
                const execution = (payload as { execution: RemoteExecution })
                  .execution

                assert.deepEqual(JSON.parse(JSON.stringify(execution)), {
                  provider: target,
                  model: 'gpt-target',
                  effort: 'high',
                })

                return { ...threads.current, execution, executionRevision: 1 }
              }

              if (action === 'device.switchCli') {
                sidebarStates.push(workspace.sidebarLoading.value)

                return { cliProvider: target }
              }

              assert.equal(action, 'device.status')

              return {
                cliProvider: target,
                capabilities: ['workspace.unified', 'device.modelCatalog'],
              }
            },
          },
        ),
      )!

      workspace.cliCapabilities.value = [
        'workspace.unified',
        'device.modelCatalog',
      ]

      workspace.cliProviders.value = ['codex', target]

      try {
        await workspace.refreshModelCatalog()

        await workspace.selectCatalogModel(target, 'gpt-target')

        assert.equal(workspace.connectionError.value, '')

        assert.equal(workspace.model.value, 'gpt-target')

        assert.equal(workspace.effort.value, 'high')

        assert.equal(preferences.cliProvider, target)

        assert.ok(sidebarStates.length > 0)

        assert.ok(
          sidebarStates.every((loading) => !loading),
          '切模型期间不遮住左侧会话',
        )

        assert.equal(
          projectRefresh.mock.callCount(),
          0,
          '切模型不重新读取项目及会话列表',
        )
      } finally {
        scope.stop()
      }
    })
  }
}

test('穿透模型查询挂起或失败时，已返回的会话立即完成项目、草稿和抽屉切换', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const projects = useProjectStore()
  let rejectStatus!: (reason: Error) => void
  const pendingStatus = new Promise<never>((_resolve, reject) => {
    rejectStatus = reject
  })
  const selected: RemoteConversation = {
    id: 'selected-thread',
    projectId: 'selected-project',
    name: '会话内容',
    updatedAt: 1,
    turns: [
      {
        id: 'turn',
        status: 'completed',
        items: [{ id: 'reply', type: 'agentMessage', text: '完整历史' }],
      },
    ],
    execution: { provider: 'grok' },
  }
  const modelSettings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        modelSettings,
        request: async (action) => {
          assert.equal(action, 'device.status')

          return pendingStatus
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = ['workspace.unified']

  workspace.sidebarVisible.value = true

  context.mock.method(threads, 'open', async () => {
    threads.current = selected

    return true
  })

  try {
    const opening = workspace.selectThread(selected.projectId, selected.id)

    await new Promise<void>((done) => setImmediate(done))

    assert.equal(threads.current?.turns[0].items[0].text, '完整历史')

    assert.equal(projects.currentProjectId, selected.projectId)

    assert.equal(workspace.sidebarVisible.value, false)

    assert.equal(workspace.executionLoading.value, true)

    rejectStatus(new Error('模型查询超时'))

    assert.equal(await opening, true)

    assert.equal(workspace.executionLoading.value, false)

    assert.match(workspace.connectionError.value, new RegExp('模型查询超时'))
  } finally {
    scope.stop()
  }
})

for (const outcome of [
  '回填主输入框和附件',
  '取回失败保留队列',
  '响应超时后继续取回且保留当前模型',
] as const) {
  test(`电脑队列编辑${outcome}`, async () => {
    const fail = outcome === '取回失败保留队列'
    const timeout = outcome === '响应超时后继续取回且保留当前模型'

    setActivePinia(createPinia())
    const scope = effectScope()
    const threads = useThreadStore()

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '测试',
      updatedAt: 0,
      turns: [],
    }
    const entry = {
      id: 'remote',
      threadId: 'thread',
      projectId: 'project',
      text: '修改我',
      model: 'saved',
      effort: 'high',
      fast: true,
      attachments: [
        {
          id: 'photo',
          name: '图.png',
          size: 1,
          mime: 'image/png',
          kind: 'image' as const,
        },
      ],
      status: 'pending' as const,
      error: '',
    }

    threads.promptQueue = {
      threadId: 'thread',
      revision: 0,
      entries: [entry],
      acceptedIds: ['remote'],
    }
    const files = ref<AttachmentDraft[]>([])
    let disposed = 0
    const source = {
      name: '图.png',
      size: 1,
      mime: 'image/png',
      preview: 'local-preview',
      read: async () => 'AA==',
      dispose: () => disposed++,
    }
    const calls: string[] = []
    const attachments = {
      files,
      uploading: ref(false),
      picking: ref(false),
      add: (selected: (typeof source)[]) =>
        files.value.push(...selected.map(attachmentDraft)),
    } as unknown as ReturnType<typeof useAttachments>
    const workspace = scope.run(() =>
      workspaceFixture(attachments, {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        restoreAttachments: async (projectId, selected) => {
          assert.equal(projectId, 'project')

          assert.deepEqual(selected, entry.attachments)

          return [source]
        },
        request: async (action) => {
          calls.push(action)

          if (action === 'device.status') {
            return { capabilities: ['promptQueue.take'] }
          }

          if (fail) {
            throw new Error('取回被拒绝')
          }

          if (timeout && calls.length === 1) {
            throw new Error('请求超时，请刷新会话确认执行状态')
          }

          return {
            entry,
            queue: {
              threadId: 'thread',
              revision: 1,
              entries: [],
              acceptedIds: ['remote'],
            },
          }
        },
      }),
    )!

    if (timeout) {
      workspace.model.value = 'selected-model'

      workspace.cliCapabilities.value = ['workspace.unified']
    }

    try {
      assert.equal(await workspace.editRemotePrompt('remote'), !fail)

      assert.deepEqual(
        calls,
        timeout
          ? ['promptQueue.take', 'promptQueue.take']
          : ['promptQueue.take'],
      )

      assert.equal(workspace.draft.value, fail ? '' : '修改我')

      assert.equal(threads.promptQueue?.entries.length, fail ? 1 : 0)

      assert.equal(disposed, fail ? 1 : 0)

      if (!fail) {
        assert.equal(files.value[0].preview, 'local-preview')

        assert.equal(
          workspace.model.value,
          timeout ? 'selected-model' : 'saved',
        )

        assert.equal(workspace.effort.value, timeout ? '' : 'high')

        assert.equal(workspace.fast.value, !timeout)
      }

      workspace.draft.value = '已有草稿'

      assert.equal(await workspace.editRemotePrompt('remote'), false)
    } finally {
      scope.stop()
    }
  })
}

for (const action of [
  'edit',
  'edit-expired',
  'edit-switched',
  'sent',
  'background-sent',
  'reconnected-sent',
  'remove',
  'take-failure',
]) {
  test(`手机提交的引导优先复用本地附件，执行或删除后释放：${action}`, async (context) => {
    setActivePinia(createPinia())
    const scope = effectScope()
    const threads = useThreadStore()
    let disposed = 0
    let downloads = 0
    let remoteId = ''
    let listener!: (event: RemoteMessage) => void
    let sent = false
    let cachedQueue: Parameters<typeof useComposerDrafts>[0]['remoteQueue']
    const expired = action === 'edit-expired'
    const editing = action === 'edit' || expired
    const remoteFile = {
      id: 'uploaded',
      name: '截图.png',
      size: 3,
      mime: 'image/png',
      kind: 'image' as const,
    }
    const file = attachmentDraft({
      name: remoteFile.name,
      size: remoteFile.size,
      mime: remoteFile.mime,
      preview: 'local-preview',
      read: async () => 'YWJj',
      readRange: async () => {
        if (expired) {
          throw new Error('文件路径已失效（错误码 14）')
        }

        return 'YQ=='
      },
      dispose: () => disposed++,
    })
    const files = ref([file])
    const calls: string[] = []

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '测试',
      updatedAt: 0,
      turns: [{ id: 'turn', status: 'inProgress', items: [] }],
    }

    threads.activeTurnId = 'turn'
    const attachments = {
      files,
      uploading: ref(false),
      picking: ref(false),
      prepare: async () => [remoteFile],
      add: (sources: AttachmentDraft['source'][]) =>
        files.value.push(...sources.map(attachmentDraft)),
      take: () => {
        const previous = files.value

        files.value = []

        return previous
      },
      restore: (selected: AttachmentDraft[]) => {
        files.value = [...selected]
      },
    } as unknown as ReturnType<typeof useAttachments>
    const workspace = scope.run(() =>
      workspaceFixture(attachments, {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        observeDrafts: (options) => {
          cachedQueue = options.remoteQueue
        },
        restoreAttachments: async () => {
          downloads++

          if (expired) {
            return [
              {
                ...file.source,
                preview: 'downloaded-preview',
                readRange: undefined,
                dispose: () => {},
              },
            ]
          }

          throw new Error('本机已有附件，不应下载')
        },
        request: async (method, value) => {
          calls.push(method)

          if (method === 'device.status') {
            return {
              capabilities: ['promptQueue.enqueue'],
              pendingPromptIds: sent ? [] : [remoteId],
            }
          }
          const payload = value as { id: string; text: string }

          if (method === 'promptQueue.read') {
            return {
              threadId: 'thread',
              revision: 0,
              entries: [],
              acceptedIds: [],
            }
          }

          if (method === 'promptQueue.enqueue') {
            remoteId = payload.id

            return {
              threadId: 'thread',
              revision: 1,
              acceptedIds: [remoteId],
              entries: [
                {
                  id: remoteId,
                  projectId: 'project',
                  threadId: 'thread',
                  text: payload.text,
                  model: 'saved',
                  effort: 'high',
                  fast: true,
                  attachments: [remoteFile],
                  status: 'pending',
                  error: '',
                },
              ],
            }
          }

          if (method === 'promptQueue.remove') {
            return {
              threadId: 'thread',
              revision: 2,
              entries: [],
              acceptedIds: [remoteId],
            }
          }

          assert.equal(method, 'promptQueue.take')

          assert.equal(disposed, 0)

          await nextTick()

          assert.equal(cachedQueue?.value[0]?.attachments[0]?.key, file.key)

          if (action === 'take-failure') {
            throw new Error('已开始发送，取回失败')
          }
          const entry = threads.promptQueue!.entries[0]
          const queue = {
            threadId: 'thread',
            revision: 2,
            entries: [],
            acceptedIds: [remoteId],
          }

          threads.updatePromptQueue(queue)

          await nextTick()

          assert.equal(disposed, 0)

          if (action === 'edit-switched') {
            threads.current = {
              id: 'other',
              projectId: 'other-project',
              name: '切换后的会话',
              updatedAt: 0,
              turns: [],
            }

            listener({
              version: 1,
              type: 'event',
              action: 'promptQueue.changed',
              payload: { projectId: 'project', threadId: 'thread', ids: [] },
            })

            await nextTick()

            assert.equal(cachedQueue?.value[0]?.attachments[0]?.key, file.key)
          }

          return { entry, queue }
        },
      }),
    )!

    try {
      workspace.draft.value = '修改这张截图'

      await workspace.send()

      await nextTick()

      assert.equal(disposed, 0)

      assert.equal(files.value.length, 0)

      assert.equal(workspace.promptQueue.current.value.length, 0)

      assert.equal(threads.promptQueue?.entries.length, 1)

      calls.length = 0

      if (action === 'sent') {
        threads.updatePromptQueue({
          threadId: 'thread',
          revision: 2,
          entries: [],
          acceptedIds: [remoteId],
        })
      } else if (
        action === 'background-sent' ||
        action === 'reconnected-sent'
      ) {
        threads.current = {
          id: 'other-thread',
          projectId: 'other-project',
          name: '另一会话',
          updatedAt: 0,
          turns: [],
        }

        threads.promptQueue = null

        if (action === 'background-sent') {
          listener({
            version: 1,
            type: 'event',
            action: 'promptQueue.changed',
            payload: { projectId: 'project', threadId: 'thread', ids: [] },
          })
        } else {
          sent = true

          context.mock.method(threads, 'refresh', async () => true)

          context.mock.method(useProjectStore(), 'refresh', async () => {})

          context.mock.method(useProjectStore(), 'loadArchives', async () => {})

          context.mock.method(useUsageStore(), 'refresh', async () => {})

          context.mock.method(transport, 'request', async () => [])

          listener({
            version: 1,
            type: 'event',
            action: 'transport.resumed',
            payload: null,
          })

          await new Promise<void>((resolve) => setImmediate(resolve))

          assert.deepEqual(calls, ['device.status'])
        }
      } else if (action === 'remove') {
        assert.equal(
          await workspace.updateRemotePrompt(remoteId, 'remove'),
          true,
        )
      } else {
        assert.equal(
          await workspace.editRemotePrompt(remoteId),
          editing,
        )

        assert.deepEqual(calls, ['promptQueue.take'])

        assert.equal(
          workspace.draft.value,
          editing ? '修改这张截图' : '',
        )

        assert.equal(files.value.length, editing ? 1 : 0)

        if (action === 'edit') {
          assert.equal(files.value[0].key, file.key)

          assert.equal(files.value[0].preview, 'local-preview')
        }

        if (expired) {
          assert.equal(files.value[0].preview, 'downloaded-preview')

          assert.equal(await files.value[0].source.read(), 'YWJj')
        }

        if (action === 'edit-switched') {
          const recovered = workspace.promptQueue.entries.value[0]

          assert.equal(
            recovered.context,
            composerContext(usePreferencesStore().agentContext, 'project', 'thread'),
          )

          assert.equal(recovered.text, '修改这张截图')

          assert.equal(await recovered.attachments[0].source.read(), 'YWJj')
        }
      }

      await nextTick()

      assert.equal(downloads, expired ? 1 : 0)

      assert.equal(
        disposed,
        [
          'sent',
          'background-sent',
          'reconnected-sent',
          'remove',
          'edit-expired',
        ].includes(action)
          ? 1
          : 0,
      )
    } finally {
      scope.stop()

      message.close()
    }
  })
}

for (const action of ['queue', 'steer', 'send']) {
  test(`截图中的选项通过实际会话组件提交：${action}，保留草稿和附件`, async (context) => {
    setActivePinia(createPinia())
    const preferences = usePreferencesStore()
    const scope = effectScope()
    const threads = useThreadStore()
    const label = '只移除列表项，保留文件和会话（推荐）'
    const files = ref([{ key: 'draft-file' }] as AttachmentDraft[])
    const calls: { action: string; payload: unknown }[] = []

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '截图会话',
      updatedAt: 0,
      turns: [
        {
          id: 'turn',
          status: action === 'send' ? 'completed' : 'inProgress',
          items: [
            {
              id: 'user',
              type: 'userMessage',
              text: '左侧项目目录 看看能否支持删除',
            },
            {
              id: 'question',
              type: 'agentMessage',
              status: 'completed',
              text:
                '删除左侧项目时，是否只从项目列表移除，保留电脑上的文件和历史会话？\n\n- ' +
                label +
                '\n- 同时删除电脑上的实际目录',
            },
            {
              id: 'command',
              type: 'commandExecution',
              text: '继续检查项目目录',
            },
          ],
        },
      ],
    }

    threads.activeTurnId = action === 'send' ? '' : 'turn'
    const request = async (action: string, payload?: unknown) => {
      calls.push({ action, payload })

      if (action === 'knowledge.chatTurnList') {
        return { saved: [], legacy: [] }
      }

      if (action === 'device.status') {
        return { capabilities: ['promptQueue.enqueue'] }
      }

      if (action === 'promptQueue.read' || action === 'promptQueue.enqueue') {
        const entry = payload as { id: string; text: string }

        return {
          threadId: 'thread',
          revision: action === 'promptQueue.enqueue' ? 2 : 1,
          acceptedIds: action === 'promptQueue.enqueue' ? [entry.id] : [],
          entries: [],
        }
      }

      return { id: 'next-turn', status: 'inProgress', items: [] }
    }

    context.mock.method(transport, 'request', request)
    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files,
          uploading: ref(false),
          picking: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {
            handle: async () => {},
            observe: async () => {},
            reset: () => {},
          },
          subscribe: () => {},
          request,
        },
      ),
    )!

    workspace.draft.value = '尚未提交的用户草稿'
    const stub = { render: () => null }
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/chat/ChatStream.vue',
        import.meta.url,
      ),
      {
        './ChatScroll.vue': {
          props: ['rows'],
          setup:
            (props: { rows: unknown[] }, { slots }: SetupContext) =>
            () =>
              h(
                'view',
                props.rows.map((row) => renderSlot(slots, 'default', { row })),
              ),
        },
        './MessageContent.vue': stub,
        './ActivityGroup.vue': stub,
        './TurnDuration.vue': stub,
        './FileChangesSummary.vue': stub,
        './MessageNavigator.vue': stub,
      },
      {},
      'app',
    )
    const root = node('root')
    const pending: Promise<void>[] = []
    const app = renderer().createApp({
      render: () =>
        h(component, {
          thread: threads.current,
          busy: threads.busy,
          opening: false,
          diff: '',
          revision: threads.contentRevision,
          interactionDisabled: threads.compacting,
          onChoose: (text: string, id: string) =>
            pending.push(workspace.sendChoice(text, id)),
          onQueueChoice: (text: string, id: string) =>
            pending.push(workspace.queueChoice(text, id)),
        }),
    })

    app.mount(root)

    try {
      const initialCalls = calls.splice(0)

      assert.deepEqual(
        initialCalls.map((call) => call.action),
        action === 'send' ? ['knowledge.chatTurnList'] : [],
      )

      if (action === 'send') {
        assert.equal(
          (initialCalls[0].payload as { threadId: string }).threadId,
          'thread',
        )
      }

      const button = find(root, (element) =>
        action === 'queue'
          ? element.props['aria-label'] === '加入引导队列：' + label
          : element.type === 'button' &&
            Boolean(find(element, (child) => child.text === label)),
      )!

      assert.ok(button)

      assert.equal(button.props.disabled, false)

      threads.compacting = true

      await nextTick()

      assert.equal(button.props.disabled, true)

      ;(
        button.props.onClick as (event: { stopPropagation: () => void }) => void
      )({ stopPropagation: () => {} })

      assert.deepEqual(calls, [])

      threads.compacting = false

      preferences.conciseAnswerEnabled = true

      await nextTick()

      ;(
        button.props.onClick as (event: { stopPropagation: () => void }) => void
      )({ stopPropagation: () => {} })

      await Promise.all(pending)

      await nextTick()

      const submission = calls.find(
        (call) =>
          call.action ===
          (action === 'queue'
            ? 'promptQueue.enqueue'
            : action === 'steer'
              ? 'turn.steer'
              : 'turn.start'),
      )!

      assert.ok(submission)

      assert.equal((submission.payload as { text: string }).text, label)

      assert.equal(
        (submission.payload as { conciseAnswer?: boolean }).conciseAnswer,
        true,
      )

      assert.equal(
        (submission.payload as { threadId: string }).threadId,
        'thread',
      )

      assert.equal(
        calls.some((call) => call.action === 'input.response'),
        false,
      )

      assert.equal(workspace.draft.value, '尚未提交的用户草稿')

      assert.equal(files.value[0].key, 'draft-file')

      assert.equal(workspace.promptQueue.current.value.length, 0)
    } finally {
      app.unmount()

      scope.stop()

      message.close()
    }
  })
}

test('移除当前项目切换剩余项目，移除其他项目保留当前会话，最后一个项目清空选择', () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const projects = useProjectStore()
  const threads = useThreadStore()
  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  projects.groups = ['first', 'second', 'third'].map((id) => ({
    id,
    name: id,
    threads: [],
    nextCursor: null,
    loading: false,
    loaded: true,
    collapsed: true,
    error: '',
  }))

  projects.currentProjectId = 'first'

  threads.current = {
    id: 'thread',
    projectId: 'first',
    name: '保留历史',
    updatedAt: 0,
    turns: [],
  }

  try {
    workspace.removeProject('third')

    assert.equal(threads.current?.id, 'thread')

    assert.equal(projects.currentProjectId, 'first')

    workspace.removeProject('first')

    assert.equal(threads.current, null)

    assert.equal(projects.currentProjectId, 'second')

    workspace.removeProject('second')

    assert.equal(projects.currentProjectId, '')

    assert.deepEqual(projects.groups, [])
  } finally {
    scope.stop()
  }
})

test('普通选择不获取桌面历史，手动按钮才覆盖；获取中防重复且运行中禁用', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const preferences = usePreferencesStore()
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
  } as unknown as ReturnType<typeof useAttachments>
  const workspace = scope.run(() => workspaceFixture(attachments))!
  const thread = {
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    turns: [],
    desktopAvailable: true,
  }
  const calls: { forceReload: boolean; archived: boolean }[] = []
  let release!: () => void
  const fetching = new Promise<void>((resolve) => {
    release = resolve
  })

  context.mock.method(
    threads,
    'open',
    async (_projectId, _id, archived = false, forceReload = false) => {
      calls.push({ forceReload, archived })

      if (forceReload) {
        await fetching
      }

      threads.current = structuredClone(thread)

      return true
    },
  )
  const success = context.mock.method(message, 'success', () => {})
  const warning = context.mock.method(message, 'warning', () => {})

  try {
    await workspace.selectThread('project', 'thread')

    assert.deepEqual(calls, [{ forceReload: false, archived: false }])

    const pending = workspace.fetchDesktopThread(thread)

    assert.equal(workspace.fetchingDesktopThreadId.value, 'thread')

    await workspace.fetchDesktopThread(thread)

    assert.equal(calls.length, 2)

    release()

    await pending

    assert.deepEqual(calls[1], { forceReload: true, archived: false })

    assert.equal(workspace.fetchingDesktopThreadId.value, '')

    assert.equal(success.mock.callCount(), 1)

    threads.activeTurnId = 'running'

    await workspace.fetchDesktopThread(thread)

    assert.equal(calls.length, 2)

    assert.equal(warning.mock.callCount(), 1)

    threads.activeTurnId = ''

    await workspace.fetchDesktopThread({ ...thread, desktopAvailable: false })

    await workspace.fetchDesktopThread({
      ...thread,
      desktopAvailable: undefined,
    })

    assert.equal(calls.length, 2)

    preferences.cliProvider = 'grok'

    await workspace.fetchDesktopThread(thread)

    assert.equal(calls.length, 2)
  } finally {
    release()

    scope.stop()
  }
})

/** 运行实际 App 提交逻辑，隔离生命周期、系统 API 和网络附件上传。
 * @param attachments 当前输入框的附件接口。
 * @param notifications 通知处理器与传输订阅的测试观察接口。
 */
function workspaceFixture(
  attachments: ReturnType<typeof useAttachments>,
  notifications?: {
    notifier: ReturnType<typeof createTurnCompletionNotifier>
    subscribe: (listener: (event: RemoteMessage) => void) => void
    request?: (action: string, payload?: unknown) => Promise<unknown>
    connect?: (url: string, token: string) => Promise<void>
    mounted?: (callback: () => void) => void
    disconnect?: () => void
    refreshSkills?: () => Promise<void>
    modelSettings?: ReturnType<typeof useModelSettings>
    isLocalConnection?: Parameters<typeof useWorkspace>[1]
    omniMode?: Parameters<typeof useWorkspace>[2]
    projectPicker?: typeof useProjectPicker
    restoreAttachments?: (
      projectId: string,
      files: unknown[],
    ) => Promise<unknown[]>
    observeDrafts?: (options: Parameters<typeof useComposerDrafts>[0]) => void
    platform?: 'h5' | 'app'
  },
) {
  const path = new URL('../src/composables/useWorkspace.ts', import.meta.url)
  const originalRequire = createRequire(path)
  const { initPreContext, preJs } = originalRequire(
    '@dcloudio/uni-cli-shared/dist/preprocess',
  )

  initPreContext(notifications?.platform || 'app')
  const source = preJs(readFileSync(path, 'utf8'), path.pathname)
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const lifecycle = () => {}
  const mocks: Record<string, unknown> = {
    vue: {
      ...originalRequire('vue'),
      onMounted: notifications?.mounted ?? lifecycle,
      onBeforeUnmount: lifecycle,
    },
    '@dcloudio/uni-app': { onShow: lifecycle, onHide: lifecycle },
    '../services/platform': {
      applicationVisible: ref(true),
      applicationLocked,
      pageVisible: () => true,
    },
    '../services/transport': {
      transport: {
        status: ref('connected'),
        subscribe: (listener: (event: RemoteMessage) => void) => {
          notifications?.subscribe(listener)

          return lifecycle
        },
        request: notifications?.request ?? (async () => ({})),
        connect: notifications?.connect ?? (async () => {}),
        disconnect: notifications?.disconnect ?? lifecycle,
      },
    },
    '../services/turnNotifications': {
      createTurnCompletionNotifier: () => ({
        ...notifications?.notifier,
        observe: notifications?.notifier.observe ?? (async () => {}),
        reset: notifications?.notifier.reset ?? (() => {}),
      }),
    },
    '../services/incomingShares': {
      sharedFiles: ref([]),
      sharedText: ref(''),
      sharedError: ref(''),
      takeSharedFiles: () => [],
    },
    './useAttachments': {
      ...originalRequire('./useAttachments'),
      useAttachments: () => attachments,
    },
    '../services/remoteDraftAttachments': {
      restoreRemoteAttachments:
        notifications?.restoreAttachments ?? (async () => []),
    },
    './useComposerDrafts': {
      useComposerDrafts: (options: Parameters<typeof useComposerDrafts>[0]) => {
        notifications?.observeDrafts?.(options)

        return {
          select: lifecycle,
          promote: (action: () => Promise<void>) => action(),
        }
      },
    },
    './useProjectPicker': {
      useProjectPicker:
        notifications?.projectPicker ?? (() => ({ visible: ref(false) })),
    },
    './useSkills': {
      useSkills: () => ({
        invalidate: lifecycle,
        refresh: notifications?.refreshSkills ?? (async () => {}),
      }),
    },
    './useCodexStream': {
      useCodexStream: () => ({
        flush: lifecycle,
        dispose: lifecycle,
        recentOutput: () => false,
      }),
    },
    './useModelSettings': {
      useModelSettings: () =>
        notifications?.modelSettings ?? {
          models: ref([]),
          model: ref(''),
          effort: ref(''),
          fast: ref(false),
          selectModel: lifecycle,
          resetModelSettings: lifecycle,
          setModels: lifecycle,
          clearModels: lifecycle,
        },
    },
  }
  const result = { exports: {} as { useWorkspace: typeof useWorkspace } }

  new Script(compiled).runInNewContext({
    exports: result.exports,
    module: result,
    require: (id: string) => mocks[id] ?? originalRequire(id),
    document: { addEventListener: lifecycle, removeEventListener: lifecycle },
    Error,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  })

  return result.exports.useWorkspace(
    false,
    notifications?.isLocalConnection,
    notifications?.omniMode,
  )
}

test('模型报错并暂停电脑队列后，输入继续可重新发送，拒绝时保留草稿和暂停内容', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const project = useProjectStore()

  project.currentProjectId = 'project'

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '原聊天',
    updatedAt: 0,
    turns: [
      {
        id: 'failed',
        status: 'failed',
        error: 'Selected model is at capacity.',
        items: [],
      },
    ],
  }

  threads.promptQueue = {
    threadId: 'thread',
    revision: 1,
    acceptedIds: [],
    entries: [
      {
        id: 'paused',
        threadId: 'thread',
        projectId: 'project',
        text: '暂停内容',
        status: 'error',
        error: '上一任务已停止或失败，请确认后继续队列',
        attachments: [],
      },
    ],
  }
  const paused = structuredClone(
    JSON.parse(JSON.stringify(threads.promptQueue)),
  )
  let rejected = true
  const calls: string[] = []

  context.mock.method(transport, 'request', async (action, payload) => {
    calls.push(action)

    assert.equal(action, 'turn.start')

    assert.equal((payload as { text: string }).text, '继续')

    if (rejected) {
      throw new Error('当前模型繁忙，请切换模型或稍后重新发送。')
    }

    return { id: 'next', status: 'inProgress', items: [] }
  })
  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  try {
    workspace.draft.value = '继续'

    assert.equal(await workspace.send(), undefined)

    assert.equal(workspace.draft.value, '继续')

    assert.equal(threads.busy, false)

    assert.deepEqual(JSON.parse(JSON.stringify(threads.promptQueue)), paused)

    rejected = false

    assert.equal(await workspace.send(), 'thread')

    assert.equal(workspace.draft.value, '')

    assert.deepEqual(calls, ['turn.start', 'turn.start'])

    assert.deepEqual(JSON.parse(JSON.stringify(threads.promptQueue)), paused)
  } finally {
    scope.stop()
  }
})

test('退出当前账号清理模型与额度但保留会话，其他账号退出不切换接入，失败可重试', async (context) => {
  setActivePinia(createPinia())

  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  const usage = useUsageStore()
  const settings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!
  const resets = context.mock.method(usage, 'reset')
  const calls: { action: string; payload?: unknown }[] = []
  let fail = false
  let listener!: (event: RemoteMessage) => void
  let release!: (value: unknown) => void

  preferences.activateCli('codex')

  threads.current = {
    id: 'kept-chat',
    projectId: 'project',
    name: '保留聊天',
    updatedAt: 1,
    turns: [],
  }

  settings.setModels([
    {
      id: 'fixture-model',
      name: 'Fixture',
      isDefault: true,
      efforts: [],
      defaultEffort: '',
    },
  ])

  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        modelSettings: settings,
        subscribe: (handler) => {
          listener = handler
        },
        request: async (action, payload) => {
          calls.push({ action, payload })

          assert.equal(action, 'device.logoutCli')

          if (fail) {
            throw new Error('账号退出失败')
          }

          return new Promise((resolve) => {
            release = resolve
          })
        },
      },
    ),
  )!

  workspace.authentication.state.value = { state: 'authenticated' }

  try {
    const other = workspace.logoutCli('grok')

    assert.equal(workspace.loggingOutCli.value, 'grok')

    await workspace.logoutCli('codex')

    assert.equal(calls.length, 1)

    release({ state: 'required' })

    await other

    assert.equal(preferences.cliProvider, 'codex')

    assert.equal(workspace.cliAuthentication.value.grok, 'required')

    assert.equal(settings.models.value.length, 1)

    fail = true

    await workspace.logoutCli('codex')

    assert.equal(workspace.authentication.state.value?.state, 'authenticated')

    assert.equal(workspace.loggingOutCli.value, null)

    fail = false

    const current = workspace.logoutCli('codex')

    listener({
      version: 1,
      type: 'event',
      action: 'auth.changed',
      payload: { provider: 'codex', authentication: { state: 'required' } },
    })

    release({ state: 'required' })

    await current

    assert.equal(workspace.authentication.state.value?.state, 'required')

    assert.equal(workspace.authentication.visible.value, true)

    assert.equal(settings.models.value.length, 0)

    assert.equal(resets.mock.callCount(), 1)

    assert.equal(threads.current?.id, 'kept-chat')

    assert.deepEqual(
      JSON.parse(JSON.stringify(calls.map((call) => call.payload))),
      [{ provider: 'grok' }, { provider: 'codex' }, { provider: 'codex' }],
    )

    workspace.authentication.state.value = { state: 'authenticated' }

    listener({
      version: 1,
      type: 'event',
      action: 'auth.changed',
      payload: { provider: 'codex', authentication: { state: 'required' } },
    })

    assert.equal(workspace.authentication.state.value?.state, 'required')
  } finally {
    message.close()

    scope.stop()
  }
})

test('退出请求遇到断线不回填旧连接状态，有运行任务时不发送退出请求', async () => {
  setActivePinia(createPinia())

  const scope = effectScope()
  const preferences = usePreferencesStore()
  let listener!: (event: RemoteMessage) => void
  let release!: (value: unknown) => void
  let requests = 0

  preferences.activateCli('codex')

  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (handler) => {
          listener = handler
        },
        request: async () => {
          requests++

          return new Promise((resolve) => {
            release = resolve
          })
        },
      },
    ),
  )!

  try {
    workspace.cliRunningProviders.value = ['codex']

    await workspace.logoutCli('codex')

    assert.equal(requests, 0)

    workspace.cliRunningProviders.value = []

    const pending = workspace.logoutCli('codex')

    listener({
      version: 1,
      type: 'event',
      action: 'transport.disconnected',
      payload: {},
    })

    release({ state: 'required' })

    await pending

    assert.equal(workspace.authentication.state.value, null)

    assert.equal(workspace.loggingOutCli.value, null)
  } finally {
    message.close()

    scope.stop()
  }
})

test('更新后 Codex 退出时统一工作区仍恢复项目和会话，额度停止等待并给出重启入口', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const projects = useProjectStore()
  const threads = useThreadStore()
  const usage = useUsageStore()
  let listener!: (event: RemoteMessage) => void
  let projectReads = 0
  let threadReads = 0
  let quotaReads = 0
  let modelReads = 0
  let online = false

  context.mock.method(projects, 'refresh', async () => {
    projectReads++
  })

  context.mock.method(threads, 'refresh', async () => {
    threadReads++

    return true
  })

  context.mock.method(usage, 'refresh', async () => {
    quotaReads++
  })

  context.mock.method(transport, 'request', async () => {
    modelReads++

    return []
  })

  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action) => {
          assert.equal(action, 'device.status')

          return {
            online,
            cliProvider: 'codex',
            cliProviders: ['codex', 'grok'],
            capabilities: ['workspace.unified', 'device.restart'],
          }
        },
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    for (let attempt = 0; attempt < 5 && !threadReads; attempt++) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    assert.equal(projectReads, 1)

    assert.equal(threadReads, 1)

    assert.equal(quotaReads, 0)

    assert.equal(modelReads, 0)

    assert.equal(workspace.usageAvailable.value, false)

    assert.equal(workspace.cliRestartAvailable.value, true)

    assert.equal(
      workspace.visibleConnectionError.value,
      'Codex 未运行，请重启电脑代理',
    )

    listener({
      version: 1,
      type: 'event',
      action: 'device.offline',
      payload: { message: 'Codex 进程已退出：null' },
    })

    assert.equal(
      workspace.visibleConnectionError.value,
      'Codex 进程已退出，请重启电脑代理',
    )

    listener({
      version: 1,
      type: 'event',
      action: 'device.offline',
      payload: { message: 'CLI 暂不可用，请重新检查' },
    })

    assert.equal(workspace.visibleThreadError.value, '')

    assert.equal(
      workspace.visibleConnectionError.value,
      'CLI 暂不可用，请重新检查',
    )

    threads.error = '文件保存失败'

    online = true

    listener({
      version: 1,
      type: 'event',
      action: 'device.online',
      payload: {},
    })

    assert.equal(workspace.visibleConnectionError.value, '')

    assert.equal(workspace.visibleThreadError.value, '文件保存失败')

    assert.equal(workspace.cliRestartAvailable.value, false)

    threads.error = ''

    assert.equal(workspace.visibleThreadError.value, '')
  } finally {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.disconnected',
      payload: null,
    })

    scope.stop()
  }
})

test('同一运行会话的旧列表摘要不重复点亮接入，按当前轮实际执行接入显示', () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const projects = useProjectStore()
  const threads = useThreadStore()
  const api = 'api-0123456789abcdef0123456789abcdef' as const

  usePreferencesStore().unifiedWorkspace = true

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      path: '/fixture',
      collapsed: false,
      loaded: true,
      loading: false,
      nextCursor: null,
      error: '',
      threads: [
        {
          id: 'same-thread',
          projectId: 'project',
          name: '旧摘要',
          updatedAt: 0,
          turns: [],
          running: true,
          sourceProvider: 'codex',
          execution: { provider: 'codex' },
        },
      ],
    },
  ]

  threads.current = {
    id: 'same-thread',
    projectId: 'project',
    name: '当前会话',
    updatedAt: 1,
    running: true,
    sourceProvider: api,
    execution: { provider: api },
    turns: [
      {
        id: 'turn',
        status: 'inProgress',
        execution: { provider: api },
        items: [],
      },
    ],
  }
  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  try {
    assert.deepEqual([...workspace.runningCliProviders.value], [api])

    // 来源标记和下一轮选择均可能仍是 Codex，运行图标必须跟随当前轮。
    threads.current.sourceProvider = 'codex'

    threads.current.execution = { provider: 'codex' }

    assert.deepEqual([...workspace.runningCliProviders.value], [api])

    projects.groups[0].threads.push({
      id: 'another-thread',
      projectId: 'project',
      name: '另一个真实任务',
      updatedAt: 1,
      turns: [],
      running: true,
      sourceProvider: 'codex',
    })

    assert.deepEqual(
      new Set(workspace.runningCliProviders.value),
      new Set([api, 'codex']),
    )

    projects.setRunning('same-thread', false)

    threads.current.running = false

    threads.current.turns[0].status = 'completed'

    assert.deepEqual([...workspace.runningCliProviders.value], ['codex'])

    projects.setRunning('another-thread', false)

    assert.deepEqual([...workspace.runningCliProviders.value], [])
  } finally {
    scope.stop()
  }
})

test('后台运行标识按会话实际接入聚合，警告只显示当前接入并可关闭和恢复', () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const projects = useProjectStore()
  let listener!: (event: RemoteMessage) => void

  preferences.unifiedWorkspace = true

  preferences.activateCli('codex')

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      path: '/fixture',
      threads: [
        {
          id: 'background',
          projectId: 'project',
          name: '后台',
          updatedAt: 0,
          turns: [],
          running: true,
          execution: { provider: 'grok' },
        },
      ],
      nextCursor: null,
      loading: false,
      loaded: true,
      collapsed: false,
      error: '',
    },
  ]

  projects.runningIds = ['background']
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (handler) => {
          listener = handler
        },
      },
    ),
  )!

  try {
    assert.deepEqual([...workspace.runningCliProviders.value], ['grok'])

    workspace.cliRunningProviders.value = ['deepseek']

    assert.deepEqual(
      [...workspace.runningCliProviders.value],
      ['deepseek', 'grok'],
    )

    listener({
      version: 1,
      type: 'event',
      action: 'workspace.sourceOffline',
      payload: { provider: 'grok', message: '子进程已退出' },
    })

    assert.equal(workspace.workspaceWarning.value, '')

    preferences.activateCli('grok')

    assert.match(
      workspace.workspaceWarning.value,
      new RegExp('Grok.*子进程已退出'),
    )

    workspace.clearErrors()

    assert.equal(workspace.workspaceWarning.value, '')

    preferences.activateCli('codex')

    listener({
      version: 1,
      type: 'event',
      action: 'workspace.warnings',
      payload: { codex: '历史发现失败' },
    })

    assert.match(
      workspace.workspaceWarning.value,
      new RegExp('Codex.*历史发现失败'),
    )

    listener({
      version: 1,
      type: 'event',
      action: 'workspace.warnings',
      payload: {},
    })

    assert.equal(workspace.workspaceWarning.value, '')
  } finally {
    scope.stop()
  }
})

test('当前 API 接入没有登录状态时，初始化警告和错误不显示横条，实际失败仍显示', () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  let listener!: (event: RemoteMessage) => void

  usePreferencesStore().activateCli('api-0123456789abcdef0123456789abcdef')
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
      },
    ),
  )!

  try {
    assert.equal(workspace.authentication.state.value, null)

    listener({
      version: 1,
      type: 'event',
      action: 'workspace.warnings',
      payload: {
        'api-0123456789abcdef0123456789abcdef': 'Deep Code CLI 正在初始化',
      },
    })

    assert.equal(workspace.workspaceWarning.value, '')

    assert.equal(workspace.visibleConnectionError.value, '')

    workspace.connectionError.value = 'Deep Code CLI 正在初始化'

    threads.error = 'Deep Code CLI 正在初始化'

    assert.equal(workspace.visibleConnectionError.value, '')

    assert.equal(workspace.visibleThreadError.value, '')

    workspace.connectionError.value = 'API Key 无效'

    threads.error = '文件保存失败'

    assert.equal(workspace.visibleConnectionError.value, 'API Key 无效')

    assert.equal(workspace.visibleThreadError.value, '文件保存失败')
  } finally {
    scope.stop()
  }
})

test('打开跨接入模型目录时，其他接入未登录与初始化通知不进入当前正常会话', async () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  let listener!: (event: RemoteMessage) => void
  let authenticated = true

  preferences.activateCli('codex')

  preferences.unifiedWorkspace = true
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action) => {
          if (action === 'auth.status') {
            return { state: authenticated ? 'authenticated' : 'required' }
          }

          if (action === 'model.list') {
            return [
              {
                id: 'codex-model',
                name: 'Codex',
                efforts: [],
                defaultEffort: '',
                isDefault: true,
              },
            ]
          }

          assert.equal(action, 'device.modelCatalog')

          listener({
            version: 1,
            type: 'event',
            action: 'workspace.sourceOffline',
            payload: { provider: 'grok', message: '请登录 Grok' },
          })

          listener({
            version: 1,
            type: 'event',
            action: 'workspace.warnings',
            payload: {
              grok: 'Grok CLI 未就绪，请检查电脑端配置并重启 Grok 代理',
              deepseek: '请先登录 Deep Code',
              'api:fixture': 'Deep Code CLI 正在初始化',
              codex: 'Codex CLI 正在初始化',
            },
          })

          return [
            { provider: 'codex', authentication: 'authenticated', models: [] },
            { provider: 'grok', authentication: 'required', models: [] },
          ]
        },
      },
    ),
  )!

  try {
    workspace.cliCapabilities.value = [
      'auth.status',
      'workspace.unified',
      'device.modelCatalog',
    ]

    workspace.cliProviders.value = ['codex', 'grok']

    await workspace.authentication.refresh()

    for (let count = 0; count < 2; count++) {
      await workspace.refreshModelCatalog()

      assert.equal(workspace.workspaceWarning.value, '')

      assert.equal(workspace.visibleConnectionError.value, '')

      assert.equal(workspace.visibleThreadError.value, '')

      assert.equal(workspace.cliAuthentication.value.grok, 'required')
    }

    listener({
      version: 1,
      type: 'event',
      action: 'workspace.warnings',
      payload: { codex: '历史文件读取失败' },
    })

    assert.match(
      workspace.visibleConnectionError.value,
      new RegExp('Codex.*历史文件读取失败'),
    )

    authenticated = false

    listener({
      version: 1,
      type: 'event',
      action: 'workspace.sourceOffline',
      payload: { provider: 'codex', message: '请登录 Codex' },
    })

    await nextTick()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.visible.value, true)

    assert.equal(workspace.authentication.state.value?.state, 'required')

    assert.equal(workspace.visibleConnectionError.value, '')
  } finally {
    scope.stop()
  }
})

test('Grok 登录页不重复显示上下授权错误，暂停会话轮询，登录恢复清理旧提示但保留实际失败', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())

  usePreferencesStore().activateCli('grok')
  const threads = useThreadStore()
  const scope = effectScope()
  let listener!: (event: RemoteMessage) => void
  let state = 'required'
  const refreshThreads = context.mock.method(
    threads,
    'refresh',
    async () => true,
  )

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async () => [])

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '会话',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'turn'

  message.close()
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action) => {
          if (action === 'auth.login') {
            state = 'pending'
          }

          if (action === 'auth.status' || action === 'auth.login') {
            return {
              state,
              ...(state === 'pending' ? { loginTarget: 'computer' } : {}),
            }
          }

          if (action === 'model.list') {
            return [
              {
                id: 'grok-model',
                name: 'Grok',
                efforts: [],
                defaultEffort: '',
                isDefault: true,
              },
            ]
          }

          return {
            cliProvider: 'grok',
            cliProviders: ['codex', 'grok'],
            online: state === 'authenticated',
            capabilities: ['auth.status', 'thread.read'],
          }
        },
      },
    ),
  )!

  scope.run(() =>
    useMessageError(
      workspace.visibleThreadError,
      '会话操作失败，请查看错误详情后重试',
    ),
  )

  try {
    threads.error = '请登录 Grok'

    workspace.connectionError.value = '请先登录 Grok'

    await nextTick()

    assert.match(messageNotice.value?.text || '', new RegExp('会话操作失败'))

    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.visible.value, true)

    threads.error = '请登录 Grok'

    workspace.connectionError.value = '请先登录 Grok'

    await nextTick()

    assert.equal(workspace.visibleThreadError.value, '')

    assert.equal(workspace.visibleConnectionError.value, '')

    assert.equal(messageNotice.value, null)

    context.mock.timers.tick(30000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(refreshThreads.mock.callCount(), 0)

    threads.error = '文件保存失败'

    await nextTick()

    assert.equal(workspace.visibleThreadError.value, '文件保存失败')

    assert.match(messageNotice.value?.text || '', new RegExp('会话操作失败'))

    threads.error = '请登录 Grok'

    await nextTick()

    assert.equal(messageNotice.value, null)

    await workspace.authentication.login()

    assert.equal(workspace.visibleThreadError.value, '')

    state = 'authenticated'

    await workspace.authentication.refresh()

    await new Promise<void>((resolve) => setImmediate(resolve))

    await nextTick()

    assert.equal(workspace.authentication.visible.value, false)

    assert.equal(threads.error, '')

    assert.equal(workspace.visibleThreadError.value, '')

    assert.equal(workspace.visibleConnectionError.value, '')

    assert.equal(messageNotice.value, null)

    assert.equal(refreshThreads.mock.callCount(), 1)
  } finally {
    scope.stop()

    message.close()
  }
})

for (const running of [false, true]) {
  for (const action of ['edit', 'move', 'remove', 'retry'] as const) {
    test(`电脑引导${action}在${running ? '运行' : '空闲'}时不携带无关任务标识，确认后更新队列`, async () => {
      setActivePinia(createPinia())
      const scope = effectScope()
      const threads = useThreadStore()
      const calls: Record<string, unknown>[] = []

      threads.current = {
        id: 'thread',
        projectId: 'project',
        name: '测试',
        updatedAt: 0,
        turns: [],
      }

      threads.activeTurnId = running ? 'binding_turn' : ''
      const workspace = scope.run(() =>
        workspaceFixture(
          {
            files: ref([]),
            uploading: ref(false),
            picking: ref(false),
          } as unknown as ReturnType<typeof useAttachments>,
          {
            notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
            subscribe: () => {},
            request: async (method, value) => {
              if (method === 'device.status') {
                return {
                  capabilities: ['promptQueue.edit', 'promptQueue.move'],
                }
              }

              assert.equal(method, 'promptQueue.' + action)
              const payload = value as Record<string, unknown>

              calls.push(payload)

              assert.equal('expectedTurnId' in payload, false)

              assert.equal('turnId' in payload, false)

              return {
                threadId: 'thread',
                revision: 2,
                entries: [],
                acceptedIds: ['entry'],
              }
            },
          },
        ),
      )!

      try {
        const accepted =
          action === 'move'
            ? await workspace.moveRemotePrompt('entry', 'previous')
            : await workspace.updateRemotePrompt(
                'entry',
                action,
                '编辑后的内容',
                '原内容',
              )

        assert.equal(accepted, true)

        assert.equal(calls.length, 1)

        assert.equal(calls[0].threadId, 'thread')

        assert.equal(calls[0].projectId, 'project')

        if (action === 'move') {
          assert.equal(calls[0].targetId, 'previous')
        }

        assert.equal(threads.promptQueue?.revision, 2)
      } finally {
        scope.stop()
      }
    })
  }
}

test('停止 DeepSeek API 会话后切换 Codex，迟到只读快照不锁住输入，新任务使用 Codex 模型', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  const api = 'api-0123456789abcdef0123456789abcdef'
  const catalog = [
    {
      id: 'codex-model',
      name: 'Codex',
      isDefault: true,
      defaultEffort: 'high',
      efforts: ['low', 'high'],
    },
  ]

  preferences.activateCli(api)

  preferences.unifiedWorkspace = true

  useProjectStore().currentProjectId = 'project'

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '会话',
    updatedAt: 1,
    running: true,
    execution: { provider: api, model: 'deepseek-model' },
    executionRevision: 0,
    turns: [{ id: 'old-turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'old-turn'
  const thread = threads.current
  const settings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!
  let finish!: (value: unknown) => void
  let sends = 0

  context.mock.method(useUsageStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async (action, value) => {
    if (action === 'turn.interrupt') {
      threads.applyEvent({
        version: 1,
        type: 'event',
        action: 'turn.completed',
        payload: {
          threadId: 'thread',
          turn: { id: 'old-turn', status: 'interrupted', items: [] },
        },
      })

      return { interrupted: true }
    }

    if (action === 'thread.resume') {
      return new Promise((resolve) => {
        finish = resolve
      })
    }

    if (action === 'model.list') {
      return catalog
    }

    assert.equal(action, 'turn.start')

    assert.equal((value as { model: string }).model, 'codex-model')

    sends++

    return { id: 'codex-turn', status: 'inProgress', items: [] }
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        modelSettings: settings,
        request: async (action) => {
          if (action === 'thread.execution') {
            return {
              ...thread,
              readOnly: false,
              execution: { provider: 'codex', model: 'codex-model' },
              executionRevision: 1,
            }
          }

          assert.equal(action, 'device.status')

          return { capabilities: ['workspace.unified'] }
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = ['workspace.unified']

  try {
    await threads.stop()

    assert.equal(threads.busy, false)
    const snapshot = JSON.parse(JSON.stringify(thread))

    snapshot.readOnly = true
    const pending = threads.refresh()

    workspace.draft.value = '换 Codex 继续工作'

    await workspace.switchCli('codex', 'codex-model')

    finish({ thread: snapshot, activeTurnId: '', approvals: [] })

    assert.equal(await pending, false)

    assert.equal(threads.current, thread)

    assert.equal(thread.readOnly, false)

    assert.equal(workspace.draft.value, '换 Codex 继续工作')

    assert.equal(await workspace.send(), 'thread')

    assert.equal(sends, 1)

    assert.equal(threads.activeTurnId, 'codex-turn')

    assert.equal(workspace.draft.value, '')
  } finally {
    scope.stop()
  }
})

test('统一会话切换保留项目、聊天、草稿及附件，额度与真实推理档位跟随接入，旧额度响应被丢弃', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  const usage = useUsageStore()

  preferences.agentUrl = 'ws://fixture:8787'

  preferences.unifiedWorkspace = true

  threads.current = {
    id: 'unified-thread',
    projectId: 'project',
    name: '统一聊天',
    readOnly: true,
    executionError: '原引擎离线',
    updatedAt: 1,
    turns: [
      {
        id: 'old-turn',
        status: 'completed',
        items: [{ id: 'reply', type: 'agentMessage', text: '原有回复' }],
      },
    ],
    execution: {
      provider: 'codex',
      model: 'codex-model',
      effort: 'medium',
      fast: true,
    },
    executionRevision: 0,
  }

  useProjectStore().currentProjectId = 'project'
  const thread = threads.current
  const files = ref([{ key: 'keep-attachment' }])
  const settings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!
  const catalog = [
    {
      id: 'grok-model',
      name: 'Grok',
      isDefault: true,
      defaultEffort: 'high',
      efforts: ['low', 'high'],
    },
  ]
  let provider = 'codex'
  let releaseOld!: (value: unknown) => void
  let old = true

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'model.list') {
      return catalog
    }

    if (action === 'usage.read') {
      if (old) {
        old = false

        return new Promise((resolve) => {
          releaseOld = resolve
        })
      }

      return { buckets: [{ id: provider, name: provider }], fetchedAt: 10 }
    }

    throw new Error('未模拟请求：' + action)
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files,
        picking: ref(false),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        modelSettings: settings,
        request: async (action, payload) => {
          if (action === 'device.modelCatalog') {
            return [
              {
                provider: 'grok',
                authentication: 'authenticated',
                models: catalog,
              },
            ]
          }

          if (action === 'thread.execution') {
            assert.deepEqual(
              JSON.parse(
                JSON.stringify(
                  (payload as { execution: RemoteExecution }).execution,
                ),
              ),
              { provider: 'grok', model: 'grok-model' },
              '跨接入模型选择必须在同一次提交中指定真实模型',
            )

            provider = 'grok'

            return {
              ...thread,
              readOnly: false,
              execution: {
                provider: 'grok',
                model: 'grok-model',
                effort: 'high',
                fast: false,
              },
              executionRevision: 1,
            }
          }

          if (action === 'device.status') {
            return {
              cliProvider: provider,
              capabilities: ['workspace.unified', 'usage.read', 'thread.read'],
            }
          }

          throw new Error('未模拟工作区请求：' + action)
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = [
    'workspace.unified',
    'usage.read',
    'device.modelCatalog',
  ]

  workspace.cliProviders.value = ['codex', 'grok']

  workspace.draft.value = '继续当前工作'
  const oldRefresh = usage.refresh()

  try {
    await workspace.refreshModelCatalog()

    await workspace.selectCatalogModel('grok', 'grok-model')

    releaseOld({ buckets: [{ id: 'old-codex' }], fetchedAt: 99999 })

    await oldRefresh

    assert.equal(threads.current?.id, thread.id)

    assert.equal(threads.current?.readOnly, false)

    assert.equal(threads.current?.executionError, undefined)

    assert.equal(threads.current?.turns[0].items[0].text, '原有回复')

    assert.equal(useProjectStore().currentProjectId, 'project')

    assert.equal(workspace.draft.value, '继续当前工作')

    assert.equal(files.value[0].key, 'keep-attachment')

    assert.equal(preferences.agentContext, 'ws://fixture:8787')

    assert.equal(preferences.modelContext, 'ws://fixture:8787#grok')

    assert.equal(workspace.model.value, 'grok-model')

    assert.equal(workspace.effort.value, 'high')

    assert.equal(workspace.fast.value, false)

    assert.deepEqual(workspace.models.value[0].efforts, ['low', 'high'])

    assert.equal(usage.snapshot.buckets[0].id, 'grok')

    assert.equal(workspace.connectionError.value, '')
  } finally {
    scope.stop()
  }
})

for (const unified of [false, true]) {
  for (const failed of [false, true]) {
    test(`${unified ? '统一' : '旧版'}工作区销毁后迟到的切换${failed ? '失败' : '成功'}不覆盖新工作区状态`, async () => {
      setActivePinia(createPinia())
      const scope = effectScope()
      const preferences = usePreferencesStore()
      const threads = useThreadStore()

      preferences.unifiedWorkspace = unified

      threads.current = {
        id: 'same-thread',
        projectId: 'project',
        name: '原会话',
        updatedAt: 0,
        turns: [],
        execution: { provider: 'codex' },
        executionRevision: 0,
      }
      let resolveSwitch!: (value: unknown) => void
      let rejectSwitch!: (cause: Error) => void
      let started!: () => void
      const requested = new Promise<void>((resolve) => {
        started = resolve
      })
      const workspace = scope.run(() =>
        workspaceFixture(
          {
            files: ref([]),
            picking: ref(false),
            uploading: ref(false),
          } as unknown as ReturnType<typeof useAttachments>,
          {
            notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
            subscribe: () => {},
            request: async (action) => {
              if (action === 'device.status') {
                return {
                  capabilities: ['device.switchCli'],
                  cliProviders: ['codex', 'grok'],
                }
              }

              assert.equal(
                action,
                unified ? 'thread.execution' : 'device.switchCli',
              )

              started()

              return new Promise((resolve, reject) => {
                resolveSwitch = resolve

                rejectSwitch = reject
              })
            },
          },
        ),
      )!

      workspace.cliCapabilities.value = unified ? ['workspace.unified'] : []

      const switching = workspace.switchCli('grok')

      await requested

      scope.stop()

      assert.equal(workspace.connecting.value, false)

      assert.equal(workspace.executionLoading.value, false)

      workspace.connecting.value = true

      workspace.connectionError.value = '新连接状态'

      workspace.draft.value = '新工作区草稿'

      if (failed) {
        rejectSwitch(new Error('旧连接失败'))
      } else {
        resolveSwitch({
          cliProvider: 'grok',
          execution: { provider: 'grok' },
          executionRevision: 1,
        })
      }

      await switching

      assert.equal(workspace.connecting.value, true)

      assert.equal(workspace.connectionError.value, '新连接状态')

      assert.equal(workspace.draft.value, '新工作区草稿')

      assert.equal(preferences.cliProvider, 'codex')

      assert.equal(threads.current?.execution?.provider, 'codex')

      assert.equal(threads.current?.executionRevision, 0)
    })
  }
}

test('统一会话运行或有电脑队列时可选择下一轮模型，目录失败保留原聊天与草稿', async () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '原聊天',
    updatedAt: 0,
    turns: [],
    execution: { provider: 'codex' },
    executionRevision: 0,
  }
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        picking: ref(false),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        request: async () => {
          throw new Error('目标模型目录不可用')
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = ['workspace.unified']

  workspace.draft.value = '保留草稿'

  try {
    threads.activeTurnId = 'running'

    assert.equal(workspace.canSwitchExecution.value, true)

    threads.activeTurnId = ''

    threads.promptQueue = {
      threadId: 'thread',
      revision: 0,
      entries: [{ id: 'pending' } as never],
      acceptedIds: [],
    }

    assert.equal(workspace.canSwitchExecution.value, true)

    threads.promptQueue = null

    await workspace.switchCli('grok')

    assert.equal(threads.current?.id, 'thread')

    assert.equal(workspace.draft.value, '保留草稿')

    assert.equal(usePreferencesStore().cliProvider, 'codex')

    assert.match(
      workspace.connectionError.value,
      new RegExp('目标模型目录不可用'),
    )
  } finally {
    scope.stop()
  }
})

test('统一会话运行中保存同接入模型、强度和 Fast，当前轮次不变且下一次发送使用新值', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const sent: Record<string, unknown>[] = []
  let saved = 0

  usePreferencesStore().unifiedWorkspace = true

  useProjectStore().currentProjectId = 'project'

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '当前任务',
    updatedAt: 0,
    sourceProvider: 'codex',
    execution: {
      provider: 'codex',
      model: 'old',
      effort: 'medium',
      fast: false,
    },
    executionRevision: 0,
    turns: [
      {
        id: 'running',
        status: 'inProgress',
        items: [],
        execution: { provider: 'codex', model: 'old' },
      },
    ],
  }

  threads.activeTurnId = 'running'
  const settings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!

  settings.setModels([
    {
      id: 'old',
      name: '旧模型',
      isDefault: true,
      defaultEffort: 'medium',
      efforts: ['medium'],
    },
    {
      id: 'new',
      name: '新模型',
      isDefault: false,
      defaultEffort: 'high',
      efforts: ['high'],
      fastServiceTier: 'priority',
    },
  ])

  settings.restoreExecution(threads.current.execution!)

  context.mock.method(transport, 'request', async (action, input) => {
    if (action === 'usage.read') {
      return { buckets: [], fetchedAt: 1 }
    }

    assert.equal(action, 'turn.start')

    sent.push(input as Record<string, unknown>)

    return {
      id: 'next',
      status: 'inProgress',
      items: [],
      execution: { provider: 'codex', model: 'new' },
    }
  })

  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        picking: ref(false),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        modelSettings: settings,
        request: async (action, input) => {
          assert.equal(action, 'thread.execution')
          const payload = input as { execution: RemoteExecution }

          assert.deepEqual(JSON.parse(JSON.stringify(payload.execution)), {
            provider: 'codex',
            model: 'new',
            effort: 'high',
            fast: true,
          })

          saved += 1

          return {
            ...threads.current,
            execution: payload.execution,
            executionRevision: 1,
          }
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = ['workspace.unified']

  try {
    workspace.selectModel('new')

    workspace.fast.value = true

    context.mock.timers.tick(180)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(saved, 1)

    assert.equal(threads.activeTurnId, 'running')

    assert.equal(threads.current.turns[0].execution?.model, 'old')

    assert.equal(threads.current.execution?.model, 'new')

    assert.equal(sent.length, 0)

    threads.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.completed',
      payload: {
        threadId: 'thread',
        turn: { id: 'running', status: 'completed', items: [] },
      },
    })

    workspace.draft.value = '下一次发送'

    await workspace.send()

    assert.equal(sent[0].model, 'new')

    assert.equal(sent[0].effort, 'high')

    assert.equal(sent[0].fast, true)
  } finally {
    scope.stop()
  }
})

for (const status of ['completed', 'interrupted', 'edit'] as const) {
  test(`运行中跨接入选择保留原任务事件，新队列保存接入快照并在${status}后正确等待或发送`, async (context) => {
    setActivePinia(createPinia())
    const scope = effectScope()
    const preferences = usePreferencesStore()
    const threads = useThreadStore()
    const catalog: Record<string, RemoteModel[]> = {
      codex: [
        {
          id: 'codex-model',
          name: 'Codex',
          isDefault: true,
          defaultEffort: 'medium',
          efforts: ['medium'],
        },
      ],
      grok: [
        {
          id: 'grok-model',
          name: 'Grok',
          isDefault: true,
          defaultEffort: 'high',
          efforts: ['high'],
        },
      ],
    }
    let provider = 'codex'
    let listener!: (event: RemoteMessage) => void
    const enqueued: Record<string, unknown>[] = []

    preferences.unifiedWorkspace = true

    preferences.agentUrl = 'ws://model-fixture'

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '当前任务',
      updatedAt: 0,
      sourceProvider: 'codex',
      execution: {
        provider: 'codex',
        model: 'codex-model',
        effort: 'medium',
        fast: false,
      },
      executionRevision: 0,
      turns: [
        {
          id: 'running',
          status: 'inProgress',
          items: [],
          execution: { provider: 'codex', model: 'codex-model' },
        },
      ],
    }

    threads.activeTurnId = 'running'

    threads.promptQueue = {
      threadId: 'thread',
      revision: 0,
      instanceId: 'old',
      entries: [{ id: 'old-pending' } as never],
      acceptedIds: [],
    }

    useProjectStore().currentProjectId = 'project'
    const settings = scope.run(() =>
      useModelSettings(() => threads.current?.id || ''),
    )!

    settings.setModels(catalog.codex)

    settings.restoreExecution(threads.current.execution!)

    context.mock.method(transport, 'request', async (action) => {
      if (action === 'model.list') {
        return catalog[provider]
      }

      assert.equal(action, 'usage.read')

      return { buckets: [], fetchedAt: 1 }
    })

    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref([]),
          uploading: ref(false),
          picking: ref(false),
          take: () => [],
          restore: () => {},
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {
            handle: async () => {},
            observe: async () => {},
            reset: () => {},
          },
          subscribe: (handler) => {
            listener = handler
          },
          modelSettings: settings,
          request: async (action, input) => {
            const payload = (input || {}) as Record<string, unknown>

            if (action === 'device.modelCatalog') {
              return Object.entries(catalog).map(([provider, models]) => ({
                provider,
                models,
                authentication: 'authenticated',
              }))
            }

            if (action === 'thread.execution') {
              const execution = payload.execution as RemoteExecution

              provider = execution.provider

              listener({
                version: 1,
                type: 'event',
                action: 'turn.item',
                payload: {
                  threadId: 'thread',
                  turnId: 'running',
                  item: {
                    id: 'live',
                    type: 'agentMessage',
                    text: '切换期间仍在输出',
                  },
                },
              })

              return {
                ...threads.current,
                execution: {
                  ...execution,
                  model: execution.model || catalog[provider][0].id,
                  effort: catalog[provider][0].defaultEffort,
                  fast: false,
                },
                executionRevision: Number(payload.executionRevision) + 1,
              }
            }

            if (action === 'thread.capabilities') {
              return { capabilities: ['turn.steer', 'promptQueue.enqueue'] }
            }

            if (action === 'device.status') {
              return {
                cliProvider: provider,
                capabilities: [
                  'workspace.unified',
                  'device.modelCatalog',
                  'promptQueue.enqueue',
                  'usage.read',
                ],
              }
            }

            if (action === 'promptQueue.read') {
              return {
                threadId: 'thread',
                revision: 2,
                instanceId: 'old',
                entries: [],
                acceptedIds: [],
              }
            }

            if (action === 'promptQueue.enqueue') {
              enqueued.push(payload)

              return {
                threadId: 'thread',
                revision: 3,
                instanceId: 'new',
                entries: [],
                acceptedIds: [payload.id],
                acceptedId: payload.id,
              }
            }

            throw new Error('未模拟的模型操作：' + action)
          },
        },
      ),
    )!

    workspace.cliCapabilities.value = [
      'workspace.unified',
      'device.modelCatalog',
      'promptQueue.enqueue',
    ]

    workspace.cliProviders.value = ['codex', 'grok']

    try {
      await workspace.refreshModelCatalog()

      await workspace.selectCatalogModel('grok', 'grok-model')

      assert.equal(threads.activeTurnId, 'running')

      assert.equal(threads.current.turns[0].execution?.model, 'codex-model')

      assert.equal(threads.current.turns[0].items[0].text, '切换期间仍在输出')

      assert.equal(threads.current.execution?.provider, 'grok')

      assert.equal(workspace.supports('turn.steer'), true)

      workspace.draft.value = '交给下一轮'

      await workspace.send()

      assert.equal(enqueued.length, 0)
      const entry = workspace.promptQueue.current.value[0]

      assert.equal(entry.provider, 'grok')

      assert.equal(entry.model, 'grok-model')

      assert.equal(entry.status, 'pending')

      await workspace.switchCli('codex')

      if (status === 'edit') {
        assert.equal(workspace.editQueuedPrompt(entry.id), true)

        assert.equal(workspace.draft.value, '交给下一轮')

        assert.equal(
          workspace.model.value,
          'codex-model',
          '跨接入取回内容使用当前选择，不把旧接入模型写入新接入',
        )

        return
      }

      listener({
        version: 1,
        type: 'event',
        action: 'turn.completed',
        payload: {
          threadId: 'thread',
          turn: { id: 'running', status, items: [] },
        },
      })

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(enqueued.length, 0, '原电脑队列尚未结束时不能向新接入发送')

      threads.updatePromptQueue({
        threadId: 'thread',
        revision: 1,
        instanceId: 'old',
        entries: [],
        acceptedIds: [],
      })

      await new Promise<void>((resolve) => setImmediate(resolve))

      if (status === 'interrupted') {
        assert.equal(enqueued.length, 0, '主动停止后需要手动发送下一条')

        await workspace.promptQueue.dispatch(entry.id, false)
      }

      assert.equal(enqueued.length, 1)

      assert.equal(enqueued[0].provider, 'grok')

      assert.equal(enqueued[0].model, 'grok-model')

      assert.equal(
        preferences.cliProvider,
        'codex',
        '发送已保存的队列不改写最新选择',
      )
    } finally {
      scope.stop()
    }
  })
}

for (const scenario of [
  '新聊天',
  '立即切换',
  '等待保存',
  '运行时调整',
  '保存失败',
] as const) {
  test(`档位持久化：${scenario}后往返切换 CLI 保留各自档位与 Fast`, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })

    setActivePinia(createPinia())
    const preferences = usePreferencesStore()
    const threads = useThreadStore()
    const scope = effectScope()
    const selections: Record<string, RemoteExecution> = {
      codex: {
        provider: 'codex',
        model: 'codex-model',
        effort: 'medium',
        fast: false,
      },
      grok: {
        provider: 'grok',
        model: 'grok-model',
        effort: 'high',
        fast: false,
      },
    }
    let provider = 'codex'
    let revision = 0
    let savedCount = 0
    const catalog: Record<string, RemoteModel[]> = {
      codex: [
        {
          id: 'codex-model',
          name: 'Codex',
          isDefault: true,
          defaultEffort: 'medium',
          efforts: ['low', 'medium', 'high', 'ultra'],
          fastServiceTier: 'priority',
        },
      ],
      grok: [
        {
          id: 'grok-model',
          name: 'Grok',
          isDefault: true,
          defaultEffort: 'high',
          efforts: ['low', 'high'],
        },
      ],
    }

    preferences.agentUrl = 'ws://fixture:8787'

    preferences.unifiedWorkspace = true

    if (scenario !== '新聊天') {
      threads.current = {
        id: 'same-chat',
        projectId: 'project',
        name: '连续会话',
        updatedAt: 0,
        turns: [],
        execution: { ...selections.codex },
        executionRevision: 0,
      }
    }
    const settings = scope.run(() =>
      useModelSettings(() => threads.current?.id || ''),
    )!

    settings.setModels(catalog.codex)

    settings.restoreExecution(selections.codex)

    context.mock.method(transport, 'request', async (action) => {
      if (action === 'model.list') {
        return catalog[provider]
      }

      assert.equal(action, 'usage.read')

      return { buckets: [], fetchedAt: 1 }
    })
    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref([]),
          picking: ref(false),
          uploading: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: () => {},
          modelSettings: settings,
          request: async (action, value) => {
            const payload = value as {
              execution?: RemoteExecution
              executionRevision?: number
              cliProvider?: string
            }

            if (action === 'thread.execution') {
              assert.equal(payload.executionRevision, revision)

              const selected = payload.execution!

              if (selected.provider === provider) {
                savedCount++

                if (scenario === '保存失败') {
                  throw new Error('档位保存失败')
                }
              }

              provider = selected.provider

              selections[provider] = { ...selections[provider], ...selected }

              revision++

              return {
                ...threads.current,
                execution: { ...selections[provider] },
                executionRevision: revision,
              } as RemoteConversation
            }

            if (action === 'device.switchCli') {
              provider = payload.cliProvider!
            } else {
              assert.equal(action, 'device.status')
            }

            return {
              cliProvider: provider,
              capabilities: ['workspace.unified', 'usage.read'],
            }
          },
        },
      ),
    )!

    workspace.cliCapabilities.value = ['workspace.unified', 'usage.read']

    try {
      if (scenario === '运行时调整') {
        threads.activeTurnId = 'running'
      }

      workspace.effort.value = 'ultra'

      workspace.fast.value = true

      if (scenario !== '立即切换') {
        await nextTick()
      }

      if (scenario === '等待保存') {
        context.mock.timers.tick(180)

        await new Promise<void>((done) => setImmediate(done))
      }

      threads.activeTurnId = ''

      await workspace.switchCli('grok')

      if (scenario === '保存失败') {
        assert.equal(preferences.cliProvider, 'codex')

        assert.equal(provider, 'codex')

        assert.equal(threads.current?.executionRevision, 0)

        assert.match(threads.error, new RegExp('档位保存失败'))

        assert.equal(savedCount, 1)

        assert.equal(workspace.connecting.value, false)

        assert.equal(workspace.executionLoading.value, false)

        return
      }

      assert.equal(preferences.cliProvider, 'grok')

      workspace.effort.value = 'low'

      await workspace.switchCli('codex')

      assert.equal(workspace.effort.value, 'ultra')

      assert.equal(workspace.fast.value, true)

      await workspace.switchCli('grok')

      assert.equal(workspace.effort.value, 'low')

      assert.equal(workspace.fast.value, false)

      if (scenario !== '新聊天') {
        assert.equal(selections.codex.effort, 'ultra')

        assert.equal(selections.grok.effort, 'low')

        assert.equal(savedCount, 2, '各接入编辑只保存一次，切回不重复写入')
      }
    } finally {
      scope.stop()
    }
  })
}

for (const scenario of ['旧事件', '连续选择', '上传期间旧快照'] as const) {
  test(`停止后切换模型的第一条消息使用新选择：${scenario}`, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })

    setActivePinia(createPinia())
    const scope = effectScope()
    const threads = useThreadStore()

    usePreferencesStore().unifiedWorkspace = true

    useProjectStore().currentProjectId = 'project'

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '会话',
      updatedAt: 0,
      execution: {
        provider: 'codex',
        model: 'old',
        effort: 'high',
        fast: false,
      },
      executionRevision: 1,
      turns: [
        {
          id: 'stopped',
          status: 'interrupted',
          items: [],
          execution: { provider: 'codex', model: 'old' },
        },
      ],
    }
    const settings = scope.run(() =>
      useModelSettings(() => threads.current?.id || ''),
    )!

    settings.setModels(
      ['old', 'new', 'latest'].map((id) => ({
        id,
        name: id,
        isDefault: id === 'old',
        efforts: ['high'],
        defaultEffort: 'high',
      })),
    )

    settings.restoreExecution(threads.current.execution!)
    let listener!: (event: RemoteMessage) => void
    let finish!: (value: unknown) => void
    const requests: RemoteExecution[] = []
    const sent: unknown[][] = []

    context.mock.method(threads, 'send', async (...args) => {
      sent.push(args)

      return true
    })
    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref(
            scenario === '上传期间旧快照'
              ? [attachmentDraft('file.txt', 'text/plain', 1, 'data:')]
              : [],
          ),
          picking: ref(false),
          uploading: ref(false),
          prepare: async () => {
            settings.restoreExecution({
              provider: 'codex',
              model: 'old',
              effort: 'high',
            })

            return []
          },
          remove: () => {},
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: (callback) => {
            listener = callback
          },
          modelSettings: settings,
          request: async (action, value) => {
            assert.equal(action, 'thread.execution')

            requests.push((value as { execution: RemoteExecution }).execution)

            return new Promise((resolve) => {
              finish = resolve
            })
          },
        },
      ),
    )!

    workspace.cliCapabilities.value = ['workspace.unified']

    try {
      workspace.selectModel('new')

      if (scenario === '旧事件') {
        listener({
          version: 1,
          type: 'event',
          action: 'thread.execution',
          payload: {
            threadId: 'thread',
            execution: { provider: 'codex', model: 'old', effort: 'high' },
            executionRevision: 1,
          },
        })

        assert.equal(workspace.model.value, 'new')
      }

      if (scenario === '连续选择') {
        context.mock.timers.tick(180)

        assert.equal(requests.length, 1)

        workspace.selectModel('latest')

        finish({
          ...threads.current,
          execution: requests[0],
          executionRevision: 2,
        })

        await new Promise<void>((resolve) => setImmediate(resolve))

        context.mock.timers.tick(180)

        assert.equal(requests.length, 2)

        assert.equal(requests[1].model, 'latest')

        finish({
          ...threads.current,
          execution: requests[1],
          executionRevision: 3,
        })

        await new Promise<void>((resolve) => setImmediate(resolve))
      }

      workspace.draft.value = '继续'

      await workspace.send()

      assert.equal(sent.length, 1)

      assert.equal(sent[0][1], scenario === '连续选择' ? 'latest' : 'new')

      assert.equal(threads.current.turns[0].execution?.model, 'old')
    } finally {
      scope.stop()
    }
  })
}

test('同一 CLI 切换模型后按真实目录清除无效档位和 Fast，执行选择保存到电脑并刷新额度', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const preferences = usePreferencesStore()

  preferences.unifiedWorkspace = true

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '聊天',
    updatedAt: 0,
    turns: [],
    execution: {
      provider: 'codex',
      model: 'fast-model',
      effort: 'high',
      fast: true,
    },
    executionRevision: 3,
  }
  const settings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!

  settings.setModels([
    {
      id: 'fast-model',
      name: 'Fast',
      isDefault: true,
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high'],
      fastServiceTier: 'priority',
    },
    {
      id: 'plain-model',
      name: 'Plain',
      isDefault: false,
      defaultEffort: '',
      efforts: [],
    },
  ])

  settings.restoreExecution(threads.current.execution!)
  const requests: Record<string, unknown>[] = []
  let quotaReads = 0

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'usage.read')

    quotaReads++

    return { buckets: [], fetchedAt: 1 }
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        picking: ref(false),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        modelSettings: settings,
        request: async (action, value) => {
          assert.equal(action, 'thread.execution')
          const payload = value as Record<string, unknown>

          requests.push(payload)

          return {
            ...threads.current,
            execution: payload.execution,
            executionRevision: 4,
          }
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = ['workspace.unified', 'usage.read']

  try {
    workspace.selectModel('plain-model')

    await nextTick()

    context.mock.timers.tick(180)

    await new Promise<void>((done) => setImmediate(done))

    assert.equal(requests.length, 1)

    assert.deepEqual(JSON.parse(JSON.stringify(requests[0].execution)), {
      provider: 'codex',
      model: 'plain-model',
      effort: '',
      fast: false,
    })

    assert.equal(threads.current.execution?.model, 'plain-model')

    assert.equal(threads.current.executionRevision, 4)

    assert.equal(quotaReads, 1)
  } finally {
    scope.stop()
  }
})

for (const outcome of ['completed', 'failed', 'upload-failed'] as const) {
  test(`提交${outcome}后品牌切换入口立即恢复，不缓存提交中的禁用状态`, async (context) => {
    setActivePinia(createPinia())
    const scope = effectScope()
    const threads = useThreadStore()

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '测试',
      updatedAt: 0,
      turns: [],
    }
    const attachments = {
      files: ref(outcome === 'upload-failed' ? [{ key: 'file' }] : []),
      uploading: ref(false),
      picking: ref(false),
      prepare: async () => {
        throw new Error('上传失败')
      },
    } as unknown as ReturnType<typeof useAttachments>
    const workspace = scope.run(() => workspaceFixture(attachments))!
    const availability: boolean[] = []

    scope.run(() =>
      watchEffect(() => availability.push(workspace.canSwitchCli.value), {
        flush: 'sync',
      }),
    )

    context.mock.method(transport, 'request', async (action) => {
      assert.equal(action, 'turn.start')

      assert.equal(workspace.canSwitchCli.value, false)

      if (outcome === 'failed') {
        throw new Error('提交失败')
      }

      return { id: 'turn', status: 'inProgress', items: [] }
    })

    try {
      workspace.draft.value = '执行任务'

      await workspace.send()

      if (outcome === 'completed') {
        threads.applyEvent({
          version: 1,
          type: 'event',
          action: 'turn.completed',
          payload: {
            threadId: 'thread',
            turn: { id: 'turn', status: 'completed', items: [] },
          },
        })
      }

      assert.equal(workspace.canSwitchCli.value, true)

      assert.deepEqual(availability, [true, false, true])

      assert.equal(
        workspace.draft.value,
        outcome === 'completed' ? '' : '执行任务',
      )
    } finally {
      scope.stop()
    }
  })
}

test('后台刷新项目保留已有会话且不触发侧栏 loading，响应后更新列表，失败保留数据', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const projects = useProjectStore()
  const thread = {
    id: 'thread',
    projectId: 'project',
    name: '已有会话',
    updatedAt: 0,
    turns: [],
  }

  projects.groups = [
    {
      id: 'project',
      name: '项目',
      path: 'D:/project',
      threads: [thread],
      loading: false,
      loaded: true,
      collapsed: false,
      nextCursor: null,
      error: '',
    },
  ]
  let finish!: (value: unknown) => void
  let fail = false

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'project.list') {
      if (fail) {
        throw new Error('刷新失败')
      }

      return new Promise((resolve) => {
        finish = resolve
      })
    }

    return {
      threads: [{ ...thread, name: '更新后的会话' }],
      nextCursor: null,
    }
  })
  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  try {
    const pending = projects.refresh(false)

    assert.equal(projects.refreshing, true)

    assert.equal(workspace.sidebarLoading.value, false)

    assert.equal(projects.groups[0].threads[0].name, '已有会话')

    finish([{ id: 'project', name: '项目', path: 'D:/project' }])

    await pending

    assert.equal(projects.groups[0].threads[0].name, '更新后的会话')

    assert.equal(projects.refreshing, false)

    assert.equal(workspace.sidebarLoading.value, false)

    fail = true

    await projects.refresh(false)

    assert.equal(projects.groups[0].threads[0].name, '更新后的会话')

    assert.equal(projects.error, '刷新失败')

    assert.equal(workspace.sidebarLoading.value, false)

    workspace.connecting.value = true

    assert.equal(workspace.sidebarLoading.value, true)
  } finally {
    scope.stop()
  }
})

for (const scenario of [
  'online-event',
  'poll',
  'legacy',
  'failure',
  'project-failure',
  'switch-away',
  'dispose',
] as const) {
  test(`切换 CLI 初始化显示 loading，等待就绪后自动加载：${scenario}`, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })

    setActivePinia(createPinia())
    const scope = effectScope()
    const projects = useProjectStore()
    let listener!: (event: RemoteMessage) => void
    let backend = 'codex'
    let ready = false
    let failed = false
    let finishProjects!: (value: unknown) => void
    const actions: string[] = []
    const dataRequests: string[] = []

    context.mock.method(useThreadStore(), 'refresh', async () => true)

    context.mock.method(useUsageStore(), 'refresh', async () => {})

    context.mock.method(transport, 'request', async (action) => {
      dataRequests.push(action)

      if (action === 'project.list') {
        if (scenario === 'project-failure') {
          throw new Error('项目目录不可读')
        }

        return new Promise((resolve) => {
          finishProjects = resolve
        })
      }

      return action === 'thread.list' ? { threads: [], nextCursor: null } : []
    })
    const workspace = scope.run(() => {
      useMessageError(() => projects.error, '项目读取失败，请重试')

      return workspaceFixture(
        {
          files: ref([]),
          uploading: ref(false),
          picking: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: (callback) => {
            listener = callback
          },
          request: async (action, payload) => {
            actions.push(action)

            if (action === 'device.switchCli') {
              backend = (payload as { cliProvider: string }).cliProvider
            }

            const initializing = backend === 'deepseek' && !ready && !failed

            return {
              cliProvider: backend,
              cliProviders: ['codex', 'deepseek'],
              online: backend === 'codex' || ready,
              ...(scenario === 'legacy' ? {} : { initializing }),
              message: failed
                ? 'Deep Code 初始化失败：CLI 不可用'
                : initializing
                  ? 'Deep Code CLI 正在初始化'
                  : '',
              capabilities: ['device.switchCli', 'usage.read'],
            }
          },
        },
      )
    })!

    try {
      await workspace.switchCli('deepseek')

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(workspace.sidebarLoading.value, true)

      assert.equal(workspace.cliLoading.value, true)

      assert.equal(projects.error, '')

      assert.equal(workspace.connectionError.value, '')

      assert.equal(messageNotice.value, null)

      assert.deepEqual(dataRequests, [])

      listener({
        version: 1,
        type: 'event',
        action: 'projects.changed',
        payload: {},
      })

      assert.deepEqual(dataRequests, [])

      if (scenario === 'dispose') {
        scope.stop()

        const count = actions.length

        context.mock.timers.tick(2000)

        assert.equal(actions.length, count)

        return
      }

      if (scenario === 'switch-away') {
        await workspace.switchCli('codex')
      } else {
        failed = scenario === 'failure'

        ready = !failed

        if (scenario === 'online-event') {
          listener({
            version: 1,
            type: 'event',
            action: 'device.online',
            payload: {},
          })
        } else {
          context.mock.timers.tick(3000)
        }
      }

      await new Promise<void>((resolve) => setImmediate(resolve))

      if (scenario === 'failure') {
        assert.match(workspace.connectionError.value, new RegExp('初始化失败'))

        assert.equal(workspace.cliLoading.value, false)

        assert.equal(workspace.sidebarLoading.value, false)

        assert.deepEqual(dataRequests, [])
      } else if (scenario === 'project-failure') {
        assert.equal(projects.error, '项目目录不可读')

        assert.equal(messageNotice.value?.text, '项目读取失败，请重试')

        assert.equal(workspace.sidebarLoading.value, false)
      } else {
        assert.equal(projects.refreshing, true)

        assert.equal(workspace.sidebarLoading.value, true)

        finishProjects([{ id: 'project', name: '项目', path: 'D:/project' }])

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(projects.groups[0]?.id, 'project')

        assert.equal(workspace.cliLoading.value, false)

        assert.equal(workspace.sidebarLoading.value, false)

        assert.equal(messageNotice.value, null)
      }

      const count = actions.length

      context.mock.timers.tick(2000)

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(actions.length, count)
    } finally {
      scope.stop()

      message.close()
    }
  })
}

test('手机按代理声明切换三个 CLI，Deep Code 使用独立设置和真实能力', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  let backend = 'codex'

  context.mock.method(useThreadStore(), 'refresh', async () => true)

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(useUsageStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async () => [])
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        connect: async () => {
          assert.fail('选择 CLI 不应重新连接')
        },
        disconnect: () => {
          assert.fail('选择 CLI 不应断开连接')
        },
        request: async (action, payload) => {
          if (action === 'device.switchCli') {
            backend = (payload as { cliProvider: string }).cliProvider
          }

          return {
            cliProvider: backend,
            cliProviders: ['codex', 'grok', 'deepseek'],
            capabilities: ['device.switchCli', 'attachment.upload'],
          }
        },
      },
    ),
  )!

  try {
    await workspace.switchCli()

    assert.equal(preferences.cliProvider, 'grok')

    await workspace.switchCli()

    assert.equal(preferences.cliProvider, 'deepseek')

    assert.equal(preferences.modelId, 'default')

    assert.equal(preferences.effort, '')

    assert.equal(preferences.fast, false)

    assert.equal(workspace.supports('turn.steer'), false)

    assert.equal(workspace.usageAvailable.value, false)

    assert.match(workspace.cliSwitchLabel.value, new RegExp('Deep Code'))

    await workspace.switchCli()

    assert.equal(preferences.cliProvider, 'codex')

    await workspace.switchCli('deepseek')

    assert.equal(preferences.cliProvider, 'deepseek')

    await workspace.switchCli('grok')

    assert.equal(preferences.cliProvider, 'grok')
  } finally {
    scope.stop()
  }
})

test('修改当前 API 接入后保留会话与草稿，重读模型和订阅，迟到的旧目录不能覆盖新配置', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const provider = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const
  const other = 'api-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as const
  const threads = useThreadStore()
  let listener!: (event: RemoteMessage) => void
  let refreshed = 0
  let modelRequests = 0
  let releaseOld!: (models: unknown[]) => void

  preferences.activateCli(provider)

  threads.current = {
    id: 'kept-thread',
    projectId: 'kept-project',
    name: '保留的会话',
    updatedAt: 0,
    turns: [],
  }
  const thread = threads.current
  const modelSettings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!
  const oldModels = [
    {
      id: 'old-model',
      name: 'Old',
      isDefault: true,
      defaultEffort: '',
      efforts: [],
    },
  ]
  const newModels = [{ ...oldModels[0], id: 'new-model', name: 'New' }]

  modelSettings.setModels(oldModels)

  context.mock.method(threads, 'refresh', async () => {
    refreshed++

    return true
  })

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'model.list')

    modelRequests++

    return modelRequests === 1
      ? new Promise<unknown[]>((resolve) => {
          releaseOld = resolve
        })
      : newModels
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async () => ({
          online: true,
          cliProvider: provider,
          cliProviders: ['codex', provider, other],
          capabilities: [],
        }),
        modelSettings,
      },
    ),
  )!

  try {
    workspace.draft.value = '保留输入草稿'

    listener({
      version: 1,
      type: 'event',
      action: 'device.online',
      payload: { cliProvider: provider },
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(modelRequests, 1)

    listener({
      version: 1,
      type: 'event',
      action: 'device.online',
      payload: { cliProvider: provider, updatedProvider: provider },
    })

    assert.equal(modelSettings.models.value.length, 0, '立即清除旧模型目录')

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(preferences.cliProvider, provider)

    assert.equal(threads.current, thread)

    assert.equal(workspace.draft.value, '保留输入草稿')

    assert.equal(refreshed, 2, '重建当前会话订阅')

    assert.equal(workspace.model.value, 'new-model')

    releaseOld(oldModels)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.model.value, 'new-model')

    assert.deepEqual(modelSettings.models.value, newModels)
  } finally {
    scope.stop()
  }
})

test('删除当前 API 接入后退出旧会话及模型，刷新入口并恢复内置 CLI，其他接入不受影响', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const removed = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as const
  const other = 'api-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' as const
  const threads = useThreadStore()
  let listener!: (event: RemoteMessage) => void
  const models = ref([{ id: 'grok-old-model' }])
  let cleared = 0

  preferences.activateCli(removed)

  preferences.modelId = 'grok-old-model'

  threads.current = {
    id: 'old-thread',
    projectId: 'old-project',
    name: '旧会话',
    updatedAt: 0,
    turns: [],
  }

  context.mock.method(threads, 'refresh', async () => true)

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async () => [])
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async () => ({
          cliProvider: 'codex',
          cliProviders: ['codex', other],
          capabilities: [],
        }),
        modelSettings: {
          models,
          model: ref('grok-old-model'),
          effort: ref(''),
          fast: ref(false),
          clearModels: () => {
            models.value = []

            cleared++
          },
          setModels: () => {},
        } as unknown as ReturnType<typeof useModelSettings>,
      },
    ),
  )!

  try {
    workspace.cliProviders.value = ['codex', removed, other]

    listener({
      version: 1,
      type: 'event',
      action: 'api.connections.changed',
      payload: { revision: 2, connections: [{ id: other }] },
    })

    assert.deepEqual([...workspace.cliProviders.value], ['codex', other])

    listener({
      version: 1,
      type: 'event',
      action: 'device.online',
      payload: { cliProvider: 'codex', removedProvider: removed },
    })

    assert.equal(preferences.cliProvider, 'codex')

    assert.equal(threads.current, null)

    assert.equal(models.value.length, 0)

    assert.equal(cleared, 1)

    await new Promise<void>((ready) => setImmediate(ready))

    assert.deepEqual([...workspace.cliProviders.value], ['codex', other])

    assert.equal(preferences.cliProfiles[removed].modelId, 'grok-old-model')
  } finally {
    scope.stop()
  }
})

for (const provider of ['deepseek', 'codex2'] as const) {
  test(
    provider +
      ' 手机直连独立 ACP 入口时采用对应偏好，运行中保留草稿且不创建队列',
    async (context) => {
      setActivePinia(createPinia())
      const scope = effectScope()
      const preferences = usePreferencesStore()

      context.mock.method(useThreadStore(), 'refresh', async () => true)

      context.mock.method(useProjectStore(), 'refresh', async () => {})

      context.mock.method(useUsageStore(), 'refresh', async () => {})

      context.mock.method(transport, 'request', async () => [])
      const workspace = scope.run(() =>
        workspaceFixture(
          {
            files: ref([]),
            uploading: ref(false),
            picking: ref(false),
          } as unknown as ReturnType<typeof useAttachments>,
          {
            notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
            subscribe: () => {},
            request: async (action) => {
              assert.equal(action, 'device.status')

              return {
                cliProvider: provider,
                cliProviders: [provider],
                capabilities: ['attachment.upload'],
              }
            },
          },
        ),
      )!

      try {
        await workspace.connect('ws://pc:8790', 'test')

        assert.equal(preferences.cliProvider, provider)

        assert.equal(workspace.connectionVisible.value, false)

        assert.deepEqual([...workspace.cliProviders.value], [provider])

        assert.equal(preferences.agentContext, 'ws://pc:8790#' + provider)

        await nextTick()

        workspace.threads.activeTurnId = 'deepseek-running'

        workspace.draft.value = '保留给下一轮的草稿'

        assert.equal(await workspace.send(), undefined)

        assert.equal(await workspace.send(true), undefined)

        assert.equal(workspace.draft.value, '保留给下一轮的草稿')

        assert.equal(workspace.promptQueue.current.value.length, 0)
      } finally {
        scope.stop()

        message.close()
      }
    },
  )
}

test('Codex 首次登录状态查询超时后自动重新同步项目、会话和模型', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  let listener!: (event: RemoteMessage) => void
  let checks = 0
  const refreshThreads = context.mock.method(
    useThreadStore(),
    'refresh',
    async () => true,
  )
  const refreshProjects = context.mock.method(
    useProjectStore(),
    'refresh',
    async () => {},
  )
  const refreshUsage = context.mock.method(
    useUsageStore(),
    'refresh',
    async () => {},
  )
  const model = {
    id: 'codex-ready',
    name: 'Codex',
    efforts: ['high'],
    defaultEffort: 'high',
    isDefault: true,
  }

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'model.list')

    return [model]
  })
  const settings = scope.run(() => useModelSettings())!
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        modelSettings: settings,
        request: async (action) => {
          if (action === 'auth.status') {
            checks++

            if (checks === 1) {
              throw new Error('workspace routing discovery timed out')
            }

            return { state: 'authenticated' }
          }

          if (action === 'model.list') {
            return [model]
          }

          assert.equal(action, 'device.status')

          return {
            cliProvider: 'codex',
            cliProviders: ['codex'],
            capabilities: ['auth.status', 'thread.read', 'usage.read'],
          }
        },
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.match(
      workspace.authentication.state.value?.message || '',
      new RegExp('自动重试'),
    )

    assert.equal(refreshThreads.mock.callCount(), 0)

    context.mock.timers.tick(3000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.visible.value, false)

    assert.equal(refreshThreads.mock.callCount(), 1)

    assert.equal(refreshProjects.mock.callCount(), 1)

    assert.equal(refreshUsage.mock.callCount(), 1)

    assert.deepEqual(workspace.models.value, [model])

    context.mock.timers.tick(30000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(checks, 2)
  } finally {
    scope.stop()
  }
})

for (const onlineDuringStatus of [false, true]) {
  test(`首次连接时 Codex 从离线变成需登录，无需切换接入（状态查询中上线：${onlineDuringStatus}）`, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })

    setActivePinia(createPinia())
    const scope = effectScope()
    const calls: string[] = []
    let listener!: (event: RemoteMessage) => void
    let finishStatus!: () => void
    let online = false

    context.mock.method(useProjectStore(), 'refresh', async () => {})
    const refreshUsage = context.mock.method(
      useUsageStore(),
      'refresh',
      async () => {},
    )

    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref([]),
          uploading: ref(false),
          picking: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: (callback) => {
            listener = callback
          },
          request: async (action) => {
            calls.push(action)

            if (action === 'auth.status') {
              return { state: 'required' }
            }

            if (action === 'device.status') {
              const ready = online

              if (!ready && onlineDuringStatus) {
                await new Promise<void>((resolve) => {
                  finishStatus = resolve
                })
              }

              return {
                cliProvider: 'codex',
                cliProviders: ['codex', 'codex2'],
                online: ready,
                capabilities: [
                  'device.switchCli',
                  'workspace.unified',
                  'device.cliActivity',
                  ...(ready ? ['auth.status', 'auth.login'] : []),
                ],
              }
            }

            return []
          },
        },
      ),
    )!

    try {
      listener({
        version: 1,
        type: 'event',
        action: 'transport.connected',
        payload: null,
      })

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(workspace.authentication.visible.value, false)

      online = true

      listener({
        version: 1,
        type: 'event',
        action: 'device.online',
        payload: {},
      })

      finishStatus?.()

      await new Promise<void>((resolve) => setImmediate(resolve))

      context.mock.timers.tick(2000)

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(workspace.preferences.cliProvider, 'codex')

      assert.equal(workspace.authentication.visible.value, true)

      assert.equal(workspace.authentication.state.value?.state, 'required')

      assert.equal(workspace.cliAuthentication.value.codex, 'required')

      assert.equal(calls.filter((action) => action === 'auth.status').length, 1)

      assert.equal(calls.includes('device.switchCli'), false)

      assert.equal(calls.includes('auth.login'), false)

      assert.equal(refreshUsage.mock.callCount(), 0)
    } finally {
      scope.stop()
    }
  })
}

test('默认进入及切换未登录 CLI 时展示授权状态，登录完成才恢复会话与额度', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  let listener!: (event: RemoteMessage) => void
  let backend = 'codex'
  let pending = false
  let loggedIn = false
  const refreshThreads = context.mock.method(
    useThreadStore(),
    'refresh',
    async () => true,
  )
  const refreshProjects = context.mock.method(
    useProjectStore(),
    'refresh',
    async () => {},
  )
  const refreshUsage = context.mock.method(
    useUsageStore(),
    'refresh',
    async () => {},
  )

  context.mock.method(transport, 'request', async () => [])
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action, payload) => {
          if (action === 'auth.status' || action === 'auth.login') {
            if (loggedIn) {
              return { state: 'authenticated' }
            }

            pending ||= action === 'auth.login'

            return pending
              ? {
                  state: 'pending',
                  loginTarget: 'computer',
                }
              : { state: 'required' }
          }

          if (action === 'device.switchCli') {
            backend = (payload as { cliProvider: string }).cliProvider

            loggedIn = false

            pending = false
          }

          if (action === 'model.list') {
            return [
              {
                id: backend + '-model',
                name: backend,
                efforts: [],
                defaultEffort: '',
                isDefault: true,
              },
            ]
          }

          return {
            cliProvider: backend,
            cliProviders: ['codex', 'codex2'],
            capabilities: [
              'device.switchCli',
              'auth.status',
              'auth.login',
              'usage.read',
              'thread.read',
            ],
          }
        },
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.state.value?.state, 'required')

    assert.equal(workspace.cliAuthentication.value.codex, 'required')

    assert.equal(refreshThreads.mock.callCount(), 0)

    assert.equal(refreshProjects.mock.callCount(), 0)

    assert.equal(refreshUsage.mock.callCount(), 0)

    await workspace.authentication.login()

    assert.deepEqual(workspace.authentication.state.value, {
      state: 'pending',
      loginTarget: 'computer',
    })

    loggedIn = true

    await workspace.authentication.refresh()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.visible.value, false)

    assert.equal(workspace.cliAuthentication.value.codex, 'authenticated')

    assert.equal(refreshThreads.mock.callCount(), 1)

    assert.equal(refreshProjects.mock.callCount(), 1)

    assert.equal(refreshUsage.mock.callCount(), 1)

    await workspace.switchCli('codex2')

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.preferences.cliProvider, 'codex2')

    assert.deepEqual(workspace.authentication.state.value, {
      state: 'required',
    })

    assert.equal(workspace.cliAuthentication.value.codex2, 'required')

    assert.equal(refreshThreads.mock.callCount(), 1)

    assert.equal(refreshProjects.mock.callCount(), 1)

    assert.equal(workspace.usageAvailable.value, false)
  } finally {
    scope.stop()
  }
})

test('Codex 授权和模型准备完成后自动离开登录页，在线事件与授权响应重叠仍恢复模型和项目', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())

  usePreferencesStore().activateCli('codex2')
  const scope = effectScope()
  let listener!: (event: RemoteMessage) => void
  let state: 'required' | 'pending' | 'preparing' | 'authenticated' = 'required'
  const refreshThreads = context.mock.method(
    useThreadStore(),
    'refresh',
    async () => true,
  )
  const refreshProjects = context.mock.method(
    useProjectStore(),
    'refresh',
    async () => {},
  )
  const refreshUsage = context.mock.method(
    useUsageStore(),
    'refresh',
    async () => {},
  )
  const model = {
    id: 'codex2-ready',
    name: 'Codex',
    efforts: ['high'],
    defaultEffort: 'high',
    isDefault: true,
  }

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'model.list')

    return [model]
  })
  const settings = scope.run(() => useModelSettings())!
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        modelSettings: settings,
        request: async (action) => {
          if (action === 'auth.login') {
            state = 'pending'
          }

          if (action === 'auth.status' || action === 'auth.login') {
            if (state === 'authenticated') {
              listener({
                version: 1,
                type: 'event',
                action: 'device.online',
                payload: {},
              })
            }

            return state === 'pending'
              ? {
                  state,
                  authorizationUrl: 'https://auth.openai.com/codex/device',
                  userCode: 'TEST',
                  pollIntervalMs: 1000,
                }
              : { state, pollIntervalMs: 1000 }
          }

          if (action === 'model.list') {
            return [model]
          }

          return {
            cliProvider: 'codex2',
            cliProviders: ['codex', 'codex2'],
            capabilities: [
              'auth.status',
              'auth.login',
              'usage.read',
              ...(state === 'authenticated' ? ['thread.read'] : []),
            ],
          }
        },
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.state.value?.state, 'required')

    await workspace.authentication.login()

    state = 'preparing'

    context.mock.timers.tick(1000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.state.value?.state, 'preparing')

    assert.equal(refreshThreads.mock.callCount(), 0)

    state = 'authenticated'

    context.mock.timers.tick(1000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.visible.value, false)

    assert.deepEqual(workspace.models.value, [model])

    assert.equal(workspace.model.value, 'codex2-ready')

    assert.equal(refreshThreads.mock.callCount(), 1)

    assert.equal(refreshProjects.mock.callCount(), 1)

    assert.equal(refreshUsage.mock.callCount(), 1)
  } finally {
    scope.stop()
  }
})

test('统一工作区重连时 Grok 授权失败仍恢复当前会话订阅，随后可切换 CLI', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })

  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  const scope = effectScope()
  let listener!: (event: RemoteMessage) => void
  let subscribed = false

  preferences.unifiedWorkspace = true

  preferences.activateCli('grok')

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '原聊天',
    updatedAt: 0,
    turns: [],
    execution: { provider: 'grok' },
    executionRevision: 1,
  }

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(threads, 'refresh', async () => {
    subscribed = true

    return true
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action) => {
          if (action === 'auth.status') {
            return { state: 'unavailable', message: '未获取到 Grok 授权地址' }
          }

          if (action === 'thread.execution') {
            if (!subscribed) {
              throw new Error('请先打开当前会话')
            }

            return {
              ...threads.current,
              execution: { provider: 'grok' },
              executionRevision: 2,
            }
          }

          return {
            cliProvider: preferences.cliProvider,
            cliProviders: ['grok', 'grok'],
            capabilities: ['workspace.unified', 'auth.status', 'thread.read'],
          }
        },
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((done) => setImmediate(done))

    assert.equal(workspace.authentication.state.value?.state, 'unavailable')

    assert.equal(subscribed, true)

    await workspace.switchCli('grok')

    assert.equal(preferences.cliProvider, 'grok')

    assert.equal(threads.current?.execution?.provider, 'grok')

    assert.equal(workspace.connectionError.value, '')
  } finally {
    scope.stop()
  }
})

for (const hasThread of [false, true]) {
  test(
    'Grok 授权失败后切换其他 CLI，不等待旧授权且保留草稿：' +
      (hasThread ? '当前会话' : '新聊天'),
    async (context) => {
      setActivePinia(createPinia())
      const preferences = usePreferencesStore()
      const threads = useThreadStore()
      const scope = effectScope()
      const calls: string[] = []
      const settings = useModelSettings(() => threads.current?.id || '')

      preferences.unifiedWorkspace = true

      preferences.activateCli('codex2')

      if (hasThread) {
        threads.current = {
          id: 'thread',
          projectId: 'project',
          name: '原聊天',
          updatedAt: 0,
          turns: [],
          execution: { provider: 'codex2' },
          executionRevision: 1,
        }
      }
      const model = {
        id: 'grok-model',
        name: 'Grok',
        efforts: [],
        defaultEffort: '',
        isDefault: true,
      }

      context.mock.method(transport, 'request', async (action) => {
        assert.equal(action, 'model.list')

        return [model]
      })
      const workspace = scope.run(() =>
        workspaceFixture(
          {
            files: ref([]),
            uploading: ref(false),
            picking: ref(false),
          } as unknown as ReturnType<typeof useAttachments>,
          {
            notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
            subscribe: () => {},
            modelSettings: settings,
            request: async (action) => {
              calls.push(action)

              if (action === 'thread.execution') {
                return {
                  ...threads.current,
                  execution: { provider: 'grok', model: model.id },
                  executionRevision: 2,
                }
              }

              if (action === 'auth.status') {
                return { state: 'authenticated' }
              }

              if (action === 'model.list') {
                return [model]
              }

              return {
                cliProvider: 'grok',
                capabilities: [
                  'workspace.unified',
                  'auth.status',
                  'thread.read',
                ],
              }
            },
          },
        ),
      )!

      try {
        workspace.cliCapabilities.value = ['workspace.unified', 'auth.status']

        workspace.authentication.state.value = {
          state: 'unavailable',
          message: '未获取到 Grok 授权地址，请检查 CLI 版本和网络后重试',
        }

        workspace.draft.value = '保留草稿'

        assert.equal(workspace.canSwitchCli.value, true)

        await workspace.switchCli('grok')

        assert.equal(preferences.cliProvider, 'grok')

        assert.equal(workspace.connecting.value, false)

        assert.equal(workspace.executionLoading.value, false)

        assert.equal(workspace.authentication.visible.value, false)

        assert.equal(workspace.draft.value, '保留草稿')

        assert.equal(workspace.canSwitchCli.value, true)

        assert.ok(
          calls.includes(hasThread ? 'thread.execution' : 'device.switchCli'),
        )
      } finally {
        scope.stop()
      }
    },
  )
}

test('工作区登录后无模型时停止等待且不加载会话，模型恢复后重新检查可继续', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  setActivePinia(createPinia())

  usePreferencesStore().activateCli('codex2')
  const scope = effectScope()
  let listener!: (event: RemoteMessage) => void
  let ready = false
  let checks = 0
  const refreshThreads = context.mock.method(
    useThreadStore(),
    'refresh',
    async () => true,
  )

  context.mock.method(useProjectStore(), 'refresh', async () => {})
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action) => {
          if (action === 'auth.status') {
            checks++

            return { state: 'authenticated' }
          }

          if (action === 'model.list') {
            return ready
              ? [
                  {
                    id: 'codex2-model',
                    name: 'Codex',
                    efforts: [],
                    defaultEffort: '',
                    isDefault: true,
                  },
                ]
              : []
          }

          assert.equal(action, 'device.status')

          return {
            cliProvider: 'codex2',
            cliProviders: ['codex2'],
            online: true,
            capabilities: ['auth.status', 'thread.read'],
          }
        },
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.state.value?.state, 'unavailable')

    assert.match(
      workspace.authentication.state.value?.message || '',
      new RegExp('已登录.*暂无可用模型'),
    )

    assert.equal(workspace.authentication.busy.value, false)

    assert.equal(refreshThreads.mock.callCount(), 0)

    context.mock.timers.tick(120000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(checks, 1)

    ready = true

    await workspace.authentication.refresh()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.authentication.visible.value, false)

    assert.equal(refreshThreads.mock.callCount(), 1)
  } finally {
    scope.stop()
  }
})

test('Grok 首次恢复能力后立即读取额度，并使用共用的分钟刷新', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  let listener!: (event: RemoteMessage) => void
  let refreshes = 0

  preferences.activateCli('grok')

  context.mock.method(useThreadStore(), 'refresh', async () => true)

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(useUsageStore(), 'refresh', async () => {
    refreshes++
  })

  context.mock.method(transport, 'request', async () => [])
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async () => ({
          cliProvider: 'grok',
          cliProviders: ['grok'],
          capabilities: ['usage.read', 'attachment.upload', 'promptQueue.read'],
        }),
      },
    ),
  )!

  try {
    assert.equal(workspace.usageAvailable.value, false)

    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(workspace.usageAvailable.value, true)

    assert.equal(refreshes, 1)

    context.mock.timers.tick(60000)

    assert.equal(refreshes, 2)
  } finally {
    scope.stop()
  }
})

test('恢复 Codex 时先完成 CLI 切换再读取额度，避免将旧 CLI 的切换提示留在额度区', async (context) => {
  context.mock.timers.enable({
    apis: ['setInterval', 'setTimeout', 'Date'],
    now: 100000,
  })

  setActivePinia(createPinia())
  const scope = effectScope()
  const usage = useUsageStore()
  let listener!: (event: RemoteMessage) => void
  let backend = 'codex2'
  let completeSwitch!: () => void
  const reads: string[] = []

  usePreferencesStore().activateCli('codex2')

  context.mock.method(useThreadStore(), 'refresh', async () => true)

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async (action: string) => {
    if (action === 'usage.read') {
      reads.push(backend)

      if (backend !== 'codex2') {
        throw new Error('CLI 已切换，请切回原 CLI 确认操作结果')
      }

      return {
        fetchedAt: reads.length,
        buckets: [
          {
            id: 'codex2',
            name: 'Codex',
            primary: { usedPercent: 25 },
            secondary: null,
          },
        ],
      }
    }

    return []
  })

  scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: async (action) => {
          if (action === 'device.switchCli') {
            await new Promise<void>((resolve) => {
              completeSwitch = resolve
            })

            backend = 'codex2'
          }

          return {
            cliProvider: backend,
            cliProviders: ['codex', 'codex2'],
            capabilities: ['device.switchCli', 'usage.read'],
          }
        },
      },
    ),
  )

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(reads, ['codex2'])

    backend = 'codex'

    listener({
      version: 1,
      type: 'event',
      action: 'transport.resumed',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(reads, ['codex2'])

    context.mock.timers.setTime(105000)

    context.mock.timers.tick(2000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    completeSwitch()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(reads, ['codex2', 'codex2'])

    assert.equal(usage.error, '')

    assert.equal(usage.snapshot.buckets[0].primary?.usedPercent, 25)
  } finally {
    scope.stop()
  }
})

test('已选 Codex 的手机在代理重启后自动刷新三 CLI 菜单，不需要手动再次连接', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  let listener!: (message: RemoteMessage) => void
  let multi = false

  preferences.agentUrl = 'ws://pc:8787'

  context.mock.method(useThreadStore(), 'refresh', async () => true)

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(useUsageStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async () => [])
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        connect: async () => {
          assert.fail('自动恢复菜单不应手动重新连接')
        },
        request: async () => ({
          cliProvider: 'codex',
          cliProviders: multi ? ['codex', 'grok', 'deepseek'] : ['codex'],
          capabilities: multi ? ['device.switchCli'] : [],
        }),
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual([...workspace.cliProviders.value], ['codex'])

    multi = true

    listener({
      version: 1,
      type: 'event',
      action: 'transport.disconnected',
      payload: null,
    })

    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(
      [...workspace.cliProviders.value],
      ['codex', 'grok', 'deepseek'],
    )

    assert.equal(preferences.cliProvider, 'codex')
  } finally {
    scope.stop()
  }
})

test('CLI 切换共用地址和口令，不重新认证；Codex 每分钟查额度，Grok 停止查询', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  let listener!: (event: RemoteMessage) => void
  let refreshes = 0
  let backend = 'codex'
  const switches: string[] = []

  preferences.$patch({ agentUrl: 'ws://pc:8787', agentToken: 'shared-token' })

  threads.current = {
    id: 'codex-thread',
    projectId: 'project',
    name: 'Codex 会话',
    updatedAt: 0,
    turns: [],
  }

  context.mock.method(threads, 'refresh', async () => true)

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(useUsageStore(), 'refresh', async () => {
    refreshes++
  })

  context.mock.method(transport, 'request', async () => [])

  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (handler) => {
          listener = handler
        },
        connect: async () => {
          assert.fail('切换不应重新连接')
        },
        disconnect: () => {
          assert.fail('切换不应断开连接')
        },
        request: async (action, payload) => {
          if (action === 'device.switchCli') {
            backend = (payload as { cliProvider: string }).cliProvider

            switches.push(backend)
          }

          return {
            cliProvider: backend,
            cliProviders: ['codex', 'grok'],
            capabilities: [
              'device.switchCli',
              'attachment.upload',
              'turn.steer',
              'thread.context',
            ],
          }
        },
      },
    ),
  )!

  listener({
    version: 1,
    type: 'event',
    action: 'transport.connected',
    payload: null,
  })

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(refreshes, 1)

  context.mock.timers.tick(60000)

  assert.equal(refreshes, 2)

  await workspace.switchCli()

  await nextTick()

  assert.equal(preferences.cliProvider, 'grok')

  assert.equal(preferences.agentUrl, 'ws://pc:8787')

  assert.equal(preferences.agentToken, 'shared-token')

  assert.equal(workspace.connectionVisible.value, false)

  assert.equal(threads.current, null)

  assert.equal(workspace.supports('turn.steer'), true)

  assert.equal(workspace.supports('usage.reset'), false)

  context.mock.timers.tick(120000)

  assert.equal(refreshes, 2)

  await workspace.switchCli()

  await nextTick()

  const resumed = refreshes

  context.mock.timers.tick(60000)

  assert.equal(refreshes, resumed + 1)

  assert.equal(preferences.cliProvider, 'codex')

  assert.deepEqual(switches, ['grok', 'codex'])

  scope.stop()
})

test('切换失败保留原会话和草稿，附件上传期间不允许切换', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  const uploading = ref(true)
  let switches = 0

  preferences.$patch({ agentUrl: 'ws://pc:8787', agentToken: 'shared-token' })

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '保留',
    updatedAt: 0,
    turns: [],
  }

  context.mock.method(threads, 'refresh', async () => true)

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  context.mock.method(useUsageStore(), 'refresh', async () => {})

  context.mock.method(transport, 'request', async () => [])

  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading,
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        request: async (action) => {
          if (action === 'device.status') {
            return {
              cliProviders: ['codex', 'grok'],
              capabilities: ['device.switchCli'],
            }
          }

          if (action === 'device.switchCli') {
            switches++

            throw new Error('Grok 暂不可用')
          }

          return {}
        },
      },
    ),
  )!

  workspace.draft.value = '保留草稿'

  await workspace.switchCli()

  assert.equal(switches, 0)

  uploading.value = false

  await workspace.switchCli()

  assert.equal(switches, 1)

  assert.equal(preferences.cliProvider, 'codex')

  assert.equal(preferences.agentToken, 'shared-token')

  assert.equal(threads.current?.id, 'thread')

  assert.equal(workspace.draft.value, '保留草稿')

  assert.equal(workspace.connectionError.value, 'Grok 暂不可用')

  await nextTick()

  scope.stop()
})

test('旧代理不支持 CLI 切换时只查询状态，提示统一启动方式并保留当前项目、会话和草稿', async (context) => {
  for (const capabilities of [undefined, ['attachment.upload', 'turn.steer']]) {
    setActivePinia(createPinia())
    const scope = effectScope()
    const preferences = usePreferencesStore()
    const projects = useProjectStore()
    const threads = useThreadStore()
    const requests: string[] = []

    preferences.$patch({ agentUrl: 'ws://pc:8787', agentToken: 'shared-token' })

    projects.currentProjectId = 'project'

    threads.current = {
      id: 'codex-thread',
      projectId: 'project',
      name: '现有 Codex 会话',
      updatedAt: 0,
      turns: [],
    }

    context.mock.method(threads, 'refresh', async () => true)

    context.mock.method(projects, 'refresh', async () => {})

    context.mock.method(useUsageStore(), 'refresh', async () => {})

    context.mock.method(transport, 'request', async () => [])

    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref([]),
          uploading: ref(false),
          picking: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: () => {},
          request: async (action) => {
            requests.push(action)

            if (action === 'device.status') {
              return { online: true, version: '0.3.0', capabilities }
            }

            throw new Error('项目不能为空')
          },
          connect: async () => {
            assert.fail('切换失败不应重新连接')
          },
          disconnect: () => {
            assert.fail('切换失败不应断开连接')
          },
        },
      ),
    )!

    try {
      workspace.draft.value = '未提交的草稿'

      await workspace.switchCli()

      await nextTick()

      assert.deepEqual(requests, ['device.status'])

      assert.match(
        workspace.connectionError.value,
        new RegExp('更新并重启电脑代理'),
      )

      assert.equal(
        workspace.connectionError.value.includes('项目不能为空'),
        false,
      )

      assert.equal(preferences.cliProvider, 'codex')

      assert.equal(preferences.agentUrl, 'ws://pc:8787')

      assert.equal(preferences.agentToken, 'shared-token')

      assert.equal(projects.currentProjectId, 'project')

      assert.equal(threads.current?.id, 'codex-thread')

      assert.equal(workspace.draft.value, '未提交的草稿')

      assert.equal(workspace.connecting.value, false)

      assert.equal(workspace.canSwitchCli.value, true)
    } finally {
      scope.stop()
    }
  }
})

test('仅自动打开运行会话，无运行任务时不打开历史会话，空项目和手动选择不被抢占', async (context) => {
  for (const scenario of [
    'running',
    'idle',
    'manual',
    'empty',
    'empty-next',
    'no-projects',
    'chat',
    'later-running',
  ]) {
    const manual = scenario === 'manual'

    setActivePinia(createPinia())
    const scope = effectScope()
    const projects = useProjectStore()
    const threads = useThreadStore()
    let listener!: (event: RemoteMessage) => void
    let finish!: () => void

    context.mock.method(threads, 'refresh', async () => true)

    context.mock.method(useUsageStore(), 'refresh', async () => {})

    context.mock.method(transport, 'request', async () => [])

    context.mock.method(projects, 'refresh', async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })

      projects.groups = [
        {
          id: 'project',
          name: '项目',
          path: 'D:/Project',
          threads: [
            {
              id: 'idle',
              projectId: 'project',
              name: '空闲',
              updatedAt: 0,
              turns: [],
            },
            {
              id: 'running-first',
              projectId: 'project',
              name: '第一条运行中',
              updatedAt: 0,
              turns: [],
              running: true,
            },
            {
              id: 'running-second',
              projectId: 'project',
              name: '第二条运行中',
              updatedAt: 0,
              turns: [],
              running: true,
            },
          ],
          nextCursor: null,
          loading: false,
          loaded: true,
          collapsed: false,
          error: '',
        },
      ]

      if (scenario !== 'running' && !manual) {
        for (const thread of projects.groups[0].threads) {
          thread.running = false
        }
      }

      if (scenario === 'empty' || scenario === 'empty-next') {
        projects.groups[0].threads = []
      }

      if (scenario === 'empty-next') {
        projects.groups.push({
          ...projects.groups[0],
          id: 'next-project',
          threads: [
            {
              id: 'next-idle',
              projectId: 'next-project',
              name: '空正文会话',
              updatedAt: 0,
              turns: [],
            },
          ],
        })
      }

      if (scenario === 'no-projects') {
        projects.groups = []
      }

      if (scenario === 'chat') {
        projects.groups.unshift({
          ...projects.groups[0],
          id: 'general-chat',
          name: '聊天',
          threads: [
            {
              id: 'chat-thread',
              projectId: 'general-chat',
              name: '普通聊天',
              updatedAt: 0,
              turns: [],
            },
          ],
        })
      }

      if (scenario === 'later-running') {
        projects.groups.push({
          ...projects.groups[0],
          id: 'later-project',
          threads: [
            {
              id: 'later-running',
              projectId: 'later-project',
              name: '运行会话',
              updatedAt: 0,
              turns: [],
              running: true,
            },
          ],
        })
      }
    })
    const opened: string[] = []

    context.mock.method(threads, 'open', async (projectId, id) => {
      opened.push(id)

      threads.current = {
        id,
        projectId,
        name: '已选择',
        updatedAt: 0,
        turns: [],
      }

      return true
    })
    const attachments = {
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>
    const workspace = scope.run(() =>
      workspaceFixture(attachments, {
        notifier: {
          handle: async () => {},
          observe: async () => {},
          reset: () => {},
        },
        subscribe: (handler) => {
          listener = handler
        },
      }),
    )!

    listener({
      version: 1,
      type: 'event',
      action: 'transport.resumed',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    if (manual) {
      await workspace.selectThread('project', 'manual-selection')
    }

    finish()

    await new Promise<void>((resolve) => setImmediate(resolve))

    const expected = manual
      ? 'manual-selection'
      : scenario === 'running'
        ? 'running-first'
        : scenario === 'later-running'
          ? 'later-running'
          : null

    const empty = expected === null

    assert.deepEqual(opened, empty ? [] : [expected])

    if (empty) {
      assert.equal(threads.current, null)

      assert.equal(threads.opening, false)

      assert.equal(threads.error, '')

      workspace.draft.value = '空列表仍可输入'

      await nextTick()

      assert.equal(workspace.draft.value, '空列表仍可输入')
    } else {
      assert.deepEqual(threads.current?.turns, [])

      assert.equal(threads.busy, false)
    }

    scope.stop()
  }
})

test('运行会话分批加载或状态迟到时自动读取正文，不获取归档，不抢占新聊天', async (context) => {
  for (const timing of ['list', 'late-status', 'new-chat'] as const) {
    setActivePinia(createPinia())
    const scope = effectScope()
    const projects = useProjectStore()
    const threads = useThreadStore()
    let listener!: (event: RemoteMessage) => void
    const loaded = {
      id: 'running-thread',
      projectId: 'project',
      name: '进行中会话',
      updatedAt: 0,
      turns: [
        {
          id: 'turn',
          status: 'inProgress',
          items: [
            { id: 'reply', type: 'agentMessage', text: '正在执行的正文' },
          ],
        },
      ],
    }

    context.mock.method(useUsageStore(), 'refresh', async () => {})

    const archives = context.mock.method(
      projects,
      'loadArchives',
      async () => {},
    )

    context.mock.method(projects, 'refresh', async () => {
      projects.currentProjectId = 'project'

      projects.groups = [
        {
          id: 'project',
          name: '项目',
          path: 'D:/Project',
          threads: [{ ...loaded, turns: [], running: timing === 'list' }],
          nextCursor: null,
          loading: false,
          loaded: true,
          collapsed: timing !== 'list',
          error: '',
        },
      ]
    })

    const request = context.mock.method(
      transport,
      'request',
      async (action) => {
        if (action === 'thread.resume') {
          return { thread: loaded, activeTurnId: 'turn', approvals: [] }
        }

        return []
      },
    )

    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref([]),
          uploading: ref(false),
          picking: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {
            handle: async () => {},
            observe: async () => {},
            reset: () => {},
          },
          subscribe: (handler) => {
            listener = handler
          },
        },
      ),
    )!

    try {
      listener({
        version: 1,
        type: 'event',
        action: 'transport.resumed',
        payload: null,
      })

      await new Promise<void>((resolve) => setImmediate(resolve))

      if (timing === 'new-chat') {
        assert.equal(
          threads.current,
          null,
          '没有进行中的会话时不自动读取历史正文',
        )

        assert.equal(
          request.mock.calls.filter(
            (call) => call.arguments[0] === 'thread.resume',
          ).length,
          0,
        )

        await workspace.newThread('project')

        workspace.draft.value = '用户的新草稿'
      }

      if (timing !== 'list') {
        listener({
          version: 1,
          type: 'event',
          action: 'thread.status',
          payload: {
            threadId: 'running-thread',
            running: true,
            turnId: 'turn',
            status: 'inProgress',
          },
        })

        await new Promise<void>((resolve) => setImmediate(resolve))
      }

      assert.equal(projects.groups[0].collapsed, false)

      if (timing === 'new-chat') {
        assert.equal(threads.current, null)

        assert.equal(workspace.draft.value, '用户的新草稿')
      } else {
        assert.equal(threads.current?.id, 'running-thread')

        assert.equal(threads.current?.turns[0].items[0].text, '正在执行的正文')

        assert.equal(threads.activeTurnId, 'turn')
      }

      assert.equal(
        request.mock.calls.filter(
          (call) => call.arguments[0] === 'thread.resume',
        ).length,
        timing === 'new-chat' ? 0 : 1,
        '新聊天后迟到的运行状态不能再次读取或抢占会话',
      )

      assert.equal(archives.mock.callCount(), 0)

      listener({
        version: 1,
        type: 'event',
        action: 'thread.archived',
        payload: { threadId: 'running-thread' },
      })

      await nextTick()

      assert.equal(projects.groups[0].threads.length, 0)

      assert.equal(threads.current, null)

      assert.equal(archives.mock.callCount(), 0)
    } finally {
      await new Promise<void>((resolve) => setImmediate(resolve))

      scope.stop()
    }
  }
})

test('排队输入收到 PC 确认后移出本地队列，剩余队列来自电脑快照，锁定时保持草稿', async () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '运行中',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'turn'
  const actions: string[] = []
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
    take: () => [],
  } as unknown as ReturnType<typeof useAttachments>
  const workspace = scope.run(() =>
    workspaceFixture(attachments, {
      notifier: {
        handle: async () => {},
        observe: async () => {},
        reset: () => {},
      },
      subscribe: () => {},
      request: async (action, value) => {
        actions.push(action)

        if (action === 'device.status') {
          return { capabilities: ['promptQueue.enqueue'] }
        }

        const payload = value as { id: string; text: string }

        return {
          threadId: 'thread',
          revision: action === 'promptQueue.enqueue' ? 2 : 1,
          acceptedIds: action === 'promptQueue.enqueue' ? [payload.id] : [],
          entries:
            action === 'promptQueue.enqueue'
              ? [
                  {
                    id: payload.id,
                    projectId: 'project',
                    threadId: 'thread',
                    text: payload.text,
                    attachments: [],
                    status: 'pending',
                    error: '',
                  },
                ]
              : [],
        }
      },
    }),
  )!

  try {
    applicationLocked.value = true

    workspace.draft.value = '手机锁定时保存'

    await workspace.send()

    assert.equal(workspace.draft.value, '手机锁定时保存')

    assert.equal(actions.length, 0)

    applicationLocked.value = false

    await workspace.send()

    await nextTick()

    assert.equal(workspace.draft.value, '')

    assert.equal(workspace.promptQueue.current.value.length, 0)

    assert.equal(threads.promptQueue!.entries[0].text, '手机锁定时保存')

    assert.deepEqual(actions, [
      'device.status',
      'promptQueue.read',
      'promptQueue.enqueue',
    ])

    actions.length = 0

    workspace.draft.value = '已同步队列的下一条文字'

    await workspace.send()

    assert.deepEqual(actions, ['promptQueue.enqueue'])

    assert.equal(workspace.promptQueue.current.value.length, 0)

    assert.equal(threads.promptQueue!.entries[0].text, '已同步队列的下一条文字')
  } finally {
    applicationLocked.value = false

    scope.stop()
  }
})

test('手动引导直接推送当前任务，不等待能力查询；电脑队列手动引导也直接提交', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '正在执行',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'turn'
  const actions: string[] = []
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
    take: () => [],
  } as unknown as ReturnType<typeof useAttachments>
  const steer = context.mock.method(threads, 'steer', async (text, turnId) => {
    actions.push('turn.steer')

    assert.equal(text, '现在检查按钮')

    assert.equal(turnId, 'turn')

    return true
  })
  const queuedSteer = context.mock.method(
    threads,
    'steerQueued',
    async (id, turnId) => {
      actions.push('promptQueue.steer')

      assert.equal(id, 'remote')

      assert.equal(turnId, 'turn')

      return true
    },
  )
  const workspace = scope.run(() =>
    workspaceFixture(attachments, {
      notifier: {
        handle: async () => {},
        observe: async () => {},
        reset: () => {},
      },
      subscribe: () => {},
      request: async (action, payload) => {
        actions.push(action)

        assert.equal(action, 'promptQueue.steer')

        assert.equal(
          (payload as { expectedTurnId: string }).expectedTurnId,
          'turn',
        )

        return {
          threadId: 'thread',
          revision: 1,
          entries: [],
          acceptedIds: ['remote'],
        }
      },
    }),
  )!

  try {
    workspace.draft.value = '现在检查按钮'

    assert.equal(await workspace.send(true), 'thread')

    assert.equal(steer.mock.callCount(), 1)

    assert.deepEqual(actions, ['turn.steer'])

    assert.equal(workspace.promptQueue.current.value.length, 0)

    await workspace.updateRemotePrompt('remote', 'steer')

    assert.equal(queuedSteer.mock.callCount(), 1)

    assert.deepEqual(actions, ['turn.steer', 'promptQueue.steer'])
  } finally {
    scope.stop()
  }
})

test('点击电脑队列引导在网络确认前立即显示提问，失败保留队列且不重发', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '执行中',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'turn'
  const entry = {
    id: 'remote',
    threadId: 'thread',
    projectId: 'project',
    text: '立即检查这个按钮',
    attachments: [],
    status: 'pending' as const,
    error: '',
  }

  threads.promptQueue = {
    threadId: 'thread',
    revision: 0,
    entries: [entry],
    acceptedIds: ['remote'],
  }
  let finish!: (value: unknown) => void
  const actions: string[] = []

  context.mock.method(transport, 'request', (action, payload) => {
    actions.push(action)

    assert.deepEqual(payload, {
      id: 'remote',
      projectId: 'project',
      threadId: 'thread',
      expectedTurnId: 'turn',
      expectedText: entry.text,
    })

    return new Promise((resolve) => {
      finish = resolve
    })
  })
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
  } as unknown as ReturnType<typeof useAttachments>
  const workspace = scope.run(() => workspaceFixture(attachments))!

  try {
    const pending = workspace.updateRemotePrompt('remote', 'steer')

    assert.deepEqual(actions, ['promptQueue.steer'])

    assert.equal(threads.current.turns[0].items[0].text, entry.text)

    assert.equal(threads.current.turns[0].items[0].status, 'sending')

    await workspace.updateRemotePrompt('remote', 'steer')

    assert.equal(actions.length, 1)

    finish({
      threadId: 'thread',
      revision: 1,
      entries: [{ ...entry, status: 'error', error: '当前任务已结束' }],
      acceptedIds: ['remote'],
    })

    assert.equal(await pending, false)

    assert.equal(threads.current.turns[0].items.length, 0)

    assert.equal(threads.promptQueue.entries[0].status, 'error')

    assert.equal(actions.length, 1)
  } finally {
    scope.stop()
  }
})

test('运行中压缩直接入队，已排队时禁用，删除后恢复，空闲时仍直接压缩', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const turn = { id: 'running', status: 'inProgress', items: [] }

  threads.current = {
    id: 'original',
    projectId: 'project',
    name: '原会话',
    updatedAt: 0,
    turns: [turn],
  }

  threads.activeTurnId = turn.id

  const compact = context.mock.method(threads, 'compact', async () => true)
  const actions: string[] = []
  let compactId = ''
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        picking: ref(false),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        request: async (action, value) => {
          actions.push(action)

          const input = value as {
            id: string
            threadId: string
            projectId: string
          }

          assert.equal(input.threadId, 'original')

          assert.equal(input.projectId, 'project')

          assert.ok(
            ['promptQueue.compact', 'promptQueue.remove'].includes(action),
          )

          if (action === 'promptQueue.compact' && !compactId) {
            compactId = input.id

            throw new Error('请求超时，请刷新会话确认执行状态')
          }

          assert.equal(input.id, compactId)

          return {
            threadId: input.threadId,
            revision: actions.length,
            entries:
              action === 'promptQueue.compact'
                ? [
                    {
                      ...input,
                      kind: 'compact',
                      text: '压缩上下文',
                      attachments: [],
                      status: 'pending',
                      error: '',
                    },
                  ]
                : [],
            acceptedIds: [input.id],
          }
        },
      },
    ),
  )!

  const ring = compileComponent(
    new URL('../src/pages/workspace/components/composer/ContextRing.vue', import.meta.url),
    {
      '@/components/MotionPresence.vue': {
        props: ['visible'],
        setup: (props: { visible: boolean }, { slots }: SetupContext) =>
          () => props.visible ? h('view', slots.default?.()) : null,
      },
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({ anchorId: 'context', style: ref({}) }),
      },
      '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
      './ContextUsageIcon.vue': { render: () => null },
    },
    {},
    'app',
  )
  const queueView = compileComponent(
    new URL('../src/pages/workspace/components/composer/PromptQueue.vue', import.meta.url),
    { '@/components/AppIcon.vue': { render: () => null } },
    {},
    'app',
  )
  const root = node('root')
  let enqueue: Promise<boolean> | undefined
  const app = renderer().createApp({
    render: () =>
      h('view', [
        h(ring, {
          usage: null,
          compacting: threads.compacting,
          canCompact: workspace.canCompact.value,
          compactAvailable: workspace.supports('thread.compact'),
          onCompact: () => (enqueue = workspace.compactContext()),
        }),
        h(queueView, {
          entries: threads.promptQueue?.entries || [],
          remote: true,
          busy: threads.busy,
          disabled: false,
          sending: false,
          canSteer: true,
        }),
      ]),
  })

  app.mount(root)

  try {
    assert.equal(workspace.canCompact.value, false)

    workspace.cliCapabilities.value = ['workspace.unified', 'thread.compact']

    workspace.draft.value = '未发送的草稿'

    assert.equal(workspace.canCompact.value, true)

    ;(find(root, 'button')!.props.onClick as () => void)()

    await nextTick()
    const action = find(
      root,
      (item) => String(item.props.class).split(' ').includes('compact-action'),
    )!

    assert.equal(action.props.disabled, false)

    ;(action.props.onClick as () => void)()

    assert.equal(workspace.canCompact.value, false)

    assert.equal(await workspace.compactContext(), false)

    assert.equal(await enqueue, true)

    assert.equal(compact.mock.callCount(), 0)

    assert.equal(workspace.draft.value, '未发送的草稿')

    assert.equal(workspace.compactionQueued.value, true)

    assert.equal(workspace.canCompact.value, false)

    assert.equal(find(root, (item) => item.props.class === 'queue-text')?.text, '压缩上下文')


    const queue = threads.promptQueue!

    threads.updatePromptQueue({
      ...queue,
      entries: [{ ...queue.entries[0], status: 'sending' }],
    })

    assert.equal(threads.compacting, true)

    assert.equal(threads.automaticallyCompacting, false)

    threads.updatePromptQueue(queue)

    assert.equal(
      await workspace.updateRemotePrompt(queue.entries[0].id, 'remove'),
      true,
    )

    assert.equal(workspace.canCompact.value, true)

    threads.current!.turns[0].status = 'completed'

    threads.activeTurnId = ''

    assert.equal(await workspace.compactContext(), true)

    assert.equal(compact.mock.callCount(), 1)

    assert.deepEqual(actions, [
      'promptQueue.compact',
      'promptQueue.compact',
      'promptQueue.remove',
    ])
  } finally {
    app.unmount()

    scope.stop()
  }
})

test('网页在压缩中提交引导，切换会话前由电脑接管，前端不再等待原会话事件', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const original = {
    id: 'original',
    projectId: 'project',
    name: '原会话',
    updatedAt: 0,
    turns: [{ id: 'running', status: 'inProgress' as const, items: [] }],
  }
  const other = { ...original, id: 'other', name: '另一会话', turns: [] }

  threads.current = original

  threads.activeTurnId = 'running'

  threads.compacting = true

  const open = context.mock.method(threads, 'open', async () => {
    threads.current = other

    return true
  })
  const actions: string[] = []
  let accept!: () => void
  const confirmation = new Promise<void>((resolve) => {
    accept = resolve
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        picking: ref(false),
        uploading: ref(false),
        take: () => [],
      } as unknown as ReturnType<typeof useAttachments>,
      {
        platform: 'h5',
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        request: async (action, value) => {
          actions.push(action)

          if (action === 'device.status') {
            return { capabilities: ['promptQueue.enqueue'] }
          }
          const payload = value as {
            id: string
            threadId: string
            text: string
          }

          assert.equal(payload.threadId, original.id)

          if (action === 'promptQueue.enqueue') {
            assert.equal(payload.text, '完成后继续检查')

            await confirmation
          }

          return {
            threadId: original.id,
            revision: action === 'promptQueue.enqueue' ? 2 : 1,
            entries: [],
            acceptedIds: action === 'promptQueue.enqueue' ? [payload.id] : [],
          }
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = [
    'promptQueue.enqueue',
    'promptQueue.enqueueWhileCompacting',
  ]

  try {
    workspace.draft.value = '完成后继续检查'

    const sending = workspace.send()
    const switching = workspace.selectThread(other.projectId, other.id)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(actions, [
      'device.status',
      'promptQueue.read',
      'promptQueue.enqueue',
    ])

    assert.equal(open.mock.callCount(), 0)

    accept()

    assert.equal(await sending, original.id)

    assert.equal(await switching, true)

    assert.equal(threads.current.id, other.id)

    assert.equal(workspace.promptQueue.entries.value.length, 0)
  } finally {
    accept()

    scope.stop()
  }
})

for (const automatic of [false, true]) {
  for (const immediate of [false, true]) {
    test(`${automatic ? '自动' : '手动'}压缩可添加带附件引导，完成后按顺序自动${immediate ? '立即引导或转入队列' : '提交队列'}`, async (context) => {
      setActivePinia(createPinia())
      const scope = effectScope()
      const threads = useThreadStore()

      threads.current = {
        id: 'thread',
        projectId: 'project',
        name: '正在压缩',
        updatedAt: 0,
        turns: [
          {
            id: 'turn',
            status: automatic ? 'inProgress' : 'completed',
            items: automatic
              ? [
                  {
                    id: 'compact',
                    type: 'contextCompaction',
                    text: '',
                    status: 'inProgress',
                  },
                ]
              : [],
          },
        ],
      }

      threads.activeTurnId = automatic ? 'turn' : ''

      if (!automatic) {
        threads.compacting = true
      }

      useProjectStore().currentProjectId = 'project'
      const file = attachmentDraft({
        name: '引导.png',
        size: 1,
        mime: 'image/png',
        preview: 'preview',
        read: async () => 'AA==',
        dispose: () => {},
      })
      const files = ref([file])
      const prepared: string[] = []
      const sent: string[] = []
      const attachments = {
        files,
        uploading: ref(false),
        picking: ref(false),
        take: () => {
          const taken = files.value

          files.value = []

          return taken
        },
        prepare: async (_projectId: string, selected: AttachmentDraft[]) => {
          prepared.push(...selected.map((item) => item.key))

          return [
            { id: 'uploaded', name: '引导.png', size: 1, mime: 'image/png' },
          ]
        },
      } as unknown as ReturnType<typeof useAttachments>
      const send = context.mock.method(threads, 'send', async () => true)
      const steer = context.mock.method(threads, 'steer', async (text) => {
        sent.push(text)

        return true
      })
      const workspace = scope.run(() =>
        workspaceFixture(attachments, {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: () => {},
          request: async (action, value) => {
            if (action === 'device.status') {
              return { capabilities: ['promptQueue.enqueue'] }
            }
            const payload = value as { id: string; text: string }

            if (action === 'promptQueue.enqueue') {
              sent.push(payload.text)
            }

            return {
              threadId: 'thread',
              revision: sent.length,
              acceptedIds: action === 'promptQueue.enqueue' ? [payload.id] : [],
              entries: [],
            }
          },
        }),
      )!

      try {
        assert.equal(threads.compacting, true)

        assert.equal(threads.automaticallyCompacting, automatic)

        for (const text of ['压缩后处理图片', '接着检查按钮']) {
          workspace.draft.value = text

          assert.equal(await workspace.send(immediate), 'thread')
        }

        assert.equal(workspace.draft.value, '')

        assert.equal(files.value.length, 0)

        assert.deepEqual(prepared, [])

        assert.deepEqual(sent, [])

        assert.equal(workspace.promptQueue.current.value.length, 2)

        assert.equal(
          workspace.promptQueue.current.value[0].attachments[0].key,
          file.key,
        )

        assert.equal(
          await workspace.promptQueue.dispatch(
            workspace.promptQueue.current.value[0].id,
            immediate,
          ),
          false,
        )

        threads.applyEvent({
          version: 1,
          type: 'event',
          action: 'thread.compacted',
          payload: { threadId: 'thread', turnId: 'turn' },
        })

        await new Promise<void>((resolve) => setImmediate(resolve))

        assert.equal(threads.compacting, false)

        assert.deepEqual(sent, ['压缩后处理图片', '接着检查按钮'])

        assert.deepEqual(prepared, [file.key])

        assert.equal(workspace.promptQueue.current.value.length, 0)

        assert.equal(send.mock.callCount(), 0)

        assert.equal(steer.mock.callCount(), automatic && immediate ? 2 : 0)

        await nextTick()

        assert.equal(sent.length, 2)
      } finally {
        scope.stop()
      }
    })
  }
}

test('恢复前台的静默同步不阻塞编辑和提交引导', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '正在执行',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'turn'

  useProjectStore().currentProjectId = 'project'
  let finish!: (result: boolean) => void
  const refresh = context.mock.method(
    threads,
    'refresh',
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve
      }),
  )

  context.mock.method(useProjectStore(), 'refresh', async () => {})

  const refreshUsage = context.mock.method(
    useUsageStore(),
    'refresh',
    async () => {},
  )

  context.mock.method(transport, 'request', async () => [])
  let listener!: (event: RemoteMessage) => void
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
    take: () => [],
    clear: () => {},
  } as unknown as ReturnType<typeof useAttachments>
  const workspace = scope.run(() =>
    workspaceFixture(attachments, {
      notifier: {
        handle: async () => {},
        observe: async () => {},
        reset: () => {},
      },
      subscribe: (handler) => {
        listener = handler
      },
    }),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.resumed',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(refresh.mock.callCount(), 1)

    assert.equal(refreshUsage.mock.callCount(), 1)

    assert.equal(threads.opening, false)

    workspace.draft.value = '同步期间的补充要求'

    await workspace.send()

    assert.equal(
      workspace.promptQueue.current.value[0].text,
      '同步期间的补充要求',
    )

    assert.equal(workspace.draft.value, '')

    finish(true)

    await new Promise<void>((resolve) => setImmediate(resolve))
  } finally {
    scope.stop()
  }
})

test('项目草稿打开工具时创建正确的会话，失败可重试且保留草稿', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const calls: {
    projectId: string
    settings: { customInstructions: string }
  }[] = []
  const threads = useThreadStore()
  const projects = useProjectStore()
  const preferences = usePreferencesStore()

  preferences.promptCategories = normalizePromptCategories({
    categories: [
      { id: 'prompt-review', name: '审查', instructions: '先列缺陷。' },
    ],
  })

  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  context.mock.method(transport, 'request', async (action, input) => {
    assert.equal(action, 'thread.start')

    const payload = input as (typeof calls)[number]

    calls.push(payload)

    if (calls.length === 1) {
      throw new Error('创建会话失败')
    }

    return {
      id: 'tool-thread',
      projectId: payload.projectId,
      name: '新会话',
      updatedAt: 0,
      turns: [],
    }
  })

  try {
    await assert.rejects(
      workspace.preparePluginThread('repo'),
      new RegExp('选择项目目录'),
    )

    await workspace.newThread('repo')

    workspace.selectPromptCategory('prompt-review')

    workspace.draft.value = '项目草稿'

    await assert.rejects(
      workspace.preparePluginThread('other'),
      new RegExp('选择项目目录'),
    )

    assert.equal(calls.length, 0)

    await assert.rejects(
      workspace.preparePluginThread('repo'),
      new RegExp('创建会话失败'),
    )

    assert.equal(threads.current, null)

    assert.equal(workspace.currentPromptCategory.value, 'prompt-review')

    await workspace.preparePluginThread('repo')

    assert.equal(projects.currentProjectId, 'repo')

    assert.equal(workspace.draft.value, '项目草稿')

    assert.equal(threads.current?.id, 'tool-thread')

    assert.equal(
      preferences.threadPromptCategory('tool-thread'),
      'prompt-review',
    )

    assert.deepEqual(
      calls.map(({ projectId, settings }) => [
        projectId,
        settings.customInstructions,
      ]),
      [
        ['repo', '先列缺陷。'],
        ['repo', '先列缺陷。'],
      ],
    )
  } finally {
    scope.stop()
  }
})

test('空白新聊天的提示词随首条消息提交，并在会话之间隔离', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const preferences = usePreferencesStore()
  const calls: { action: string; instructions: string }[] = []

  preferences.promptCategories = normalizePromptCategories({
    categories: [
      { id: 'prompt-daily', name: '日常', instructions: '简洁回答。' },
    ],
  })

  context.mock.method(transport, 'request', async (action, input) => {
    const payload = input as {
      projectId: string
      settings: { customInstructions: string }
    }

    calls.push({ action, instructions: payload.settings.customInstructions })

    if (action === 'thread.start') {
      return {
        id: 'new-thread',
        projectId: payload.projectId,
        name: '新会话',
        updatedAt: 0,
        turns: [],
      }
    }

    assert.equal(action, 'turn.start')

    return { id: 'first-turn', status: 'inProgress', items: [] }
  })

  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  try {
    await workspace.newThread('project')

    workspace.selectPromptCategory('prompt-daily')

    assert.equal(threads.current, null)

    assert.equal(calls.length, 0)

    assert.equal(workspace.currentPromptCategory.value, 'prompt-daily')

    await workspace.newThread('other-project')

    assert.equal(workspace.currentPromptCategory.value, '')

    await workspace.newThread('project')

    assert.equal(workspace.currentPromptCategory.value, 'prompt-daily')

    workspace.selectPromptCategory('')

    assert.equal(workspace.currentPromptCategory.value, '')

    workspace.selectPromptCategory('prompt-daily')

    workspace.draft.value = '第一条消息'

    assert.equal(await workspace.send(), 'new-thread')

    assert.deepEqual(calls, [
      { action: 'thread.start', instructions: '简洁回答。' },
      { action: 'turn.start', instructions: '简洁回答。' },
    ])

    assert.equal(workspace.currentPromptCategory.value, 'prompt-daily')

    assert.equal(preferences.threadPromptCategory('new-thread'), 'prompt-daily')

    await workspace.newThread('project')

    assert.equal(workspace.currentPromptCategory.value, '')
  } finally {
    scope.stop()
  }
})

test('小R切换智能体后项目会话显示实际选择，续聊沿用，手动可恢复默认', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()

  preferences.promptCategories = normalizePromptCategories({
    activeId: 'prompt-daily',
    categories: [
      { id: 'prompt-daily', name: '日常', instructions: '简洁回答。' },
    ],
  })

  threads.current = {
    id: 'project-thread',
    projectId: 'project',
    name: '项目任务',
    updatedAt: 0,
    turns: [],
  }

  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        request: async (action, payload) => {
          assert.equal(action, 'thread.agent')

          assert.deepEqual(
            { ...(payload as Record<string, unknown>) },
            {
              projectId: 'project',
              threadId: 'project-thread',
              agentId: '',
            },
          )

          return { agentId: '' }
        },
      },
    ),
  )!

  workspace.cliCapabilities.value = ['workspace.unified', 'thread.agent']

  context.mock.method(transport, 'request', async (action, input) => {
    assert.equal(action, 'turn.start')

    assert.equal(
      (input as { settings: { agentId: string } }).settings.agentId,
      'ai-full-stack',
    )

    return { id: 'next-turn', status: 'inProgress', items: [] }
  })

  try {
    threads.applyEvent({
      version: 1,
      type: 'event',
      action: 'thread.agent',
      payload: { threadId: 'project-thread', agentId: 'ai-full-stack' },
    })

    assert.equal(workspace.currentPromptCategory.value, 'ai-full-stack')

    assert.equal(await threads.send('继续完成'), true)

    await workspace.selectPromptCategory('')

    assert.equal(threads.current?.agentId, '')

    assert.equal(workspace.currentPromptCategory.value, '')
  } finally {
    scope.stop()
  }
})

test('回答期间选择模型不改动当前任务，当前会话和新聊天分别发送各自设置', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '执行中',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'turn'

  useProjectStore().currentProjectId = 'project'
  const calls: { action: string; payload: unknown }[] = []

  context.mock.method(transport, 'request', async (action, payload) => {
    calls.push({ action, payload })

    if (action === 'thread.start') {
      return {
        id: 'new-thread',
        projectId: 'project',
        name: '新会话',
        updatedAt: 0,
        turns: [],
      }
    }

    assert.equal(action, 'turn.start')

    return { id: 'next-' + calls.length, status: 'inProgress', items: [] }
  })
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
    remove: () => {},
  } as unknown as ReturnType<typeof useAttachments>
  const settings = scope.run(() =>
    useModelSettings(() => threads.current?.id || ''),
  )!

  settings.setModels([
    {
      id: 'old',
      name: '原模型',
      isDefault: true,
      defaultEffort: 'medium',
      efforts: ['medium'],
    },
    {
      id: 'new',
      name: '新模型',
      isDefault: false,
      defaultEffort: 'high',
      efforts: ['high'],
      fastServiceTier: 'priority',
    },
  ])
  const workspace = scope.run(() =>
    workspaceFixture(attachments, {
      notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
      subscribe: () => {},
      modelSettings: settings,
    }),
  )!

  try {
    workspace.selectModel('new')

    workspace.fast.value = true

    await nextTick()

    assert.equal(threads.activeTurnId, 'turn')

    assert.equal(threads.current!.turns[0].status, 'inProgress')

    assert.equal(calls.length, 0)

    assert.equal(usePreferencesStore().modelId, 'gpt-6.1-sol')

    assert.deepEqual(usePreferencesStore().threadModelSettings[''].thread, {
      modelId: 'new',
      effort: 'high',
      fast: true,
    })

    threads.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.completed',
      payload: {
        threadId: 'thread',
        turn: { id: 'turn', status: 'completed', items: [] },
      },
    })

    workspace.draft.value = '同一会话的下一次任务'

    await workspace.send()

    await workspace.newThread('project')

    assert.equal(workspace.model.value, 'old')

    assert.equal(workspace.effort.value, 'medium')

    assert.equal(workspace.fast.value, false)

    workspace.selectModel('new')

    workspace.fast.value = true

    workspace.draft.value = '新聊天的第一次任务'

    await workspace.send()

    assert.deepEqual(
      calls.map((call) => call.action),
      ['turn.start', 'thread.start', 'turn.start'],
    )

    for (const call of calls.filter((call) => call.action === 'turn.start')) {
      assert.equal((call.payload as { model: string }).model, 'new')

      assert.equal((call.payload as { effort: string }).effort, 'high')

      assert.equal((call.payload as { fast: boolean }).fast, true)
    }
  } finally {
    scope.stop()
  }
})

for (const mode of ['运行', '手动压缩', '自动压缩']) {
  test(`${mode}期间编辑排队引导完整回填文字、附件和模型设置`, async () => {
    setActivePinia(createPinia())
    const scope = effectScope()
    const threads = useThreadStore()

    threads.current = {
      id: 'thread',
      projectId: 'project',
      name: '正在执行',
      updatedAt: 0,
      turns: [{ id: 'turn', status: 'inProgress', items: [] }],
    }

    threads.activeTurnId = 'turn'

    if (mode === '手动压缩') {
      threads.activeTurnId = ''

      threads.current.turns[0].status = 'completed'

      threads.compacting = true
    } else if (mode === '自动压缩') {
      threads.current.turns[0].items.push({
        id: 'compact',
        type: 'contextCompaction',
        text: '',
        status: 'inProgress',
      })
    }

    useProjectStore().currentProjectId = 'project'
    const files = ref<AttachmentDraft[]>([])
    let disposed = 0
    const file = {
      key: 'queued-image',
      preview: 'cached-preview',
      source: { dispose: () => disposed++ },
    } as AttachmentDraft
    const attachments = {
      files,
      picking: ref(false),
      uploading: ref(false),
      restore: (selected: AttachmentDraft[]) => {
        files.value = [...selected]
      },
    } as unknown as ReturnType<typeof useAttachments>
    const workspace = scope.run(() => workspaceFixture(attachments))!
    const text = '待修改的排队内容\n'.repeat(100)
    const id = workspace.promptQueue.enqueue({
      context: composerContext(
        usePreferencesStore().agentUrl,
        'project',
        'thread',
      ),
      text,
      attachments: [file],
      model: 'saved-model',
      effort: 'high',
      fast: true,
    })

    try {
      assert.equal(threads.compacting, mode !== '运行')

      workspace.draft.value = '保留已有草稿'

      assert.equal(workspace.editQueuedPrompt(id), false)

      assert.equal(workspace.draft.value, '保留已有草稿')

      assert.equal(workspace.promptQueue.current.value.length, 1)

      workspace.draft.value = ''

      assert.equal(workspace.editQueuedPrompt(id), true)

      await nextTick()

      assert.equal(workspace.draft.value, text)

      assert.equal(files.value[0].preview, 'cached-preview')

      assert.equal(workspace.model.value, 'saved-model')

      assert.equal(workspace.effort.value, 'high')

      assert.equal(workspace.fast.value, true)

      assert.equal(workspace.promptQueue.current.value.length, 0)

      assert.equal(disposed, 0)

      assert.equal(threads.compacting, mode !== '运行')
    } finally {
      scope.stop()
    }
  })
}

test('切换项目、新建及打开历史会话不直接销毁附件，由草稿管理器交接', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const clear = context.mock.fn(() => {})
  const files = ref([{ key: 'photo', preview: 'photo-preview' }])
  const attachments = {
    files,
    uploading: ref(false),
    clear,
  } as unknown as ReturnType<typeof useAttachments>
  const workspace = scope.run(() => workspaceFixture(attachments))!

  context.mock.method(threads, 'open', async (projectId, id) => {
    threads.current = {
      id,
      projectId,
      name: '其他会话',
      updatedAt: 0,
      turns: [],
    }

    return true
  })

  try {
    await workspace.newThread('another-project')

    await workspace.selectThread('another-project', 'another-thread')

    assert.equal(clear.mock.callCount(), 0)

    assert.equal(files.value[0].preview, 'photo-preview')
  } finally {
    scope.stop()
  }
})

test('提交确认延迟时保留期间新输入的文字和附件，仅清理已提交内容', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  useProjectStore().currentProjectId = 'project'

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    turns: [],
  }
  const files = ref([{ key: 'submitted' }] as ReturnType<
    typeof useAttachments
  >['files']['value'])
  const removed: string[] = []
  const prepared: string[][] = []
  const attachments = {
    files,
    uploading: ref(false),
    prepare: async (_projectId: string, selected: typeof files.value) => {
      prepared.push(Array.from(selected, (file) => file.key))

      return []
    },
    remove: (key: string) => {
      removed.push(key)

      files.value = files.value.filter((file) => file.key !== key)
    },
  } as unknown as ReturnType<typeof useAttachments>
  let complete!: (accepted: boolean) => void
  let started!: () => void
  const submitted = new Promise<void>((resolve) => {
    started = resolve
  })
  const request = context.mock.method(threads, 'send', () => {
    started()

    return new Promise<boolean>((resolve) => {
      complete = resolve
    })
  })
  const workspace = scope.run(() => workspaceFixture(attachments))!

  try {
    workspace.draft.value = '第一条要求'
    const sending = workspace.send()

    await submitted

    workspace.draft.value = '下一条要求'

    files.value.push({ key: 'next' } as (typeof files.value)[number])

    complete(true)

    assert.equal(await sending, 'thread')

    assert.equal(request.mock.calls[0].arguments[0], '第一条要求')

    assert.deepEqual(prepared, [['submitted']])

    assert.equal(workspace.draft.value, '下一条要求')

    assert.deepEqual(
      files.value.map((file) => file.key),
      ['next'],
    )

    assert.deepEqual(removed, ['submitted'])

    request.mock.mockImplementation(async () => false)

    assert.equal(await workspace.send(), undefined)

    assert.equal(workspace.draft.value, '下一条要求')

    assert.deepEqual(
      files.value.map((file) => file.key),
      ['next'],
    )

    request.mock.mockImplementation(async () => true)

    assert.equal(await workspace.send(), 'thread')

    assert.equal(workspace.draft.value, '')

    assert.equal(files.value.length, 0)
  } finally {
    scope.stop()
  }
})

test('Claude API 会话在恢复、实时开始及仅收到发送响应时均同步侧栏运行状态', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const projects = useProjectStore()
  const threads = useThreadStore()
  const conversation: RemoteConversation = {
    id: 'claude-thread',
    projectId: 'project',
    name: 'Claude API 会话',
    execution: { provider: 'api-claude' },
    updatedAt: 1,
    turns: [],
    running: false,
  }
  const restoredTurn = { id: 'restored', status: 'inProgress', items: [] }
  let active = true
  let listener!: (event: RemoteMessage) => void

  projects.currentProjectId = conversation.projectId

  projects.groups = [
    {
      id: conversation.projectId,
      name: '项目',
      path: 'D:/project',
      threads: [structuredClone(conversation)],
      nextCursor: null,
      loaded: true,
      loading: false,
      collapsed: false,
      error: '',
    },
  ]

  usePreferencesStore().cliProvider = 'api-claude'

  context.mock.method(transport, 'request', async (action) => {
    if (action === 'turn.start') {
      return { id: 'submitted', status: 'inProgress', items: [] }
    }

    assert.equal(action, 'thread.resume')

    return {
      thread: {
        ...conversation,
        running: active,
        turns: [
          { ...restoredTurn, status: active ? 'inProgress' : 'completed' },
        ],
      },
      activeTurnId: active ? restoredTurn.id : '',
      compacting: false,
      approvals: [],
    }
  })

  scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {
          handle: async () => {},
          observe: async () => {},
          reset: () => {},
        },
        subscribe: (handler) => {
          listener = handler
        },
      },
    ),
  )
  const sidebarThread = projects.groups[0].threads[0]
  const start: RemoteMessage = {
    version: 1,
    type: 'event',
    action: 'turn.started',
    payload: {
      threadId: conversation.id,
      turn: { id: 'live', status: 'inProgress', items: [] },
    },
  }

  try {
    assert.equal(
      await threads.open(conversation.projectId, conversation.id),
      true,
    )

    assert.equal(threads.activeTurnId, restoredTurn.id)

    assert.equal(sidebarThread.running, true)

    active = false

    assert.equal(await threads.refresh(), true)

    assert.equal(sidebarThread.running, false)

    listener(start)

    assert.equal(sidebarThread.running, true)

    assert.equal(threads.activeTurnId, 'live')

    listener({
      ...start,
      action: 'turn.completed',
      payload: {
        threadId: conversation.id,
        turn: { id: 'live', status: 'completed', items: [] },
      },
    })

    listener(start)

    assert.equal(sidebarThread.running, false)

    assert.equal(threads.activeTurnId, '')

    assert.equal(await threads.send('检查项目', 'claude-opus-5-5'), true)

    assert.equal(threads.activeTurnId, 'submitted')

    assert.equal(sidebarThread.running, true)
  } finally {
    scope.stop()
  }
})

test('工作区把全局任务状态交给通知服务，恢复完成快照也经过补发入口', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const received: string[] = []
  const snapshots: string[] = []
  let listener!: (event: RemoteMessage) => void

  useProjectStore().currentProjectId = 'project'

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '通知会话',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  Object.defineProperty(threads.current.turns, 'at', { value: undefined })

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'thread.resume')

    return {
      thread: {
        ...threads.current!,
        turns: [{ id: 'turn', status: 'completed', items: [] }],
      },
      activeTurnId: '',
      compacting: false,
      approvals: [],
    }
  })

  scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {
          handle: async (event, name) => {
            received.push(event.action + ':' + name)
          },
          observe: async (thread) => {
            snapshots.push(thread?.turns[thread.turns.length - 1]?.status || '')
          },
          reset: () => {},
        },
        subscribe: (handler) => {
          listener = handler
        },
      },
    ),
  )

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'thread.status',
      payload: {
        threadId: 'thread',
        turnId: 'turn',
        running: false,
        status: 'completed',
      },
    })

    assert.deepEqual(received, ['thread.status:通知会话'])

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.deepEqual(snapshots, ['inProgress', 'completed'])
  } finally {
    scope.stop()
  }
})

test('百次在线与目录事件合并刷新，复用模型和额度 DOM 状态，断线取消待执行查询', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })

  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()
  const threads = useThreadStore()
  const usage = useUsageStore()
  let listener!: (event: RemoteMessage) => void
  let skillReads = 0
  let modelReads = 0
  const catalog: RemoteModel[] = [
    {
      id: 'first',
      name: 'First',
      efforts: ['high'],
      defaultEffort: 'high',
      isDefault: true,
    },
  ]

  preferences.activateCli('codex')

  preferences.unifiedWorkspace = true

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '会话',
    updatedAt: 0,
    turns: [],
    execution: {
      provider: 'codex',
      model: 'first',
      effort: 'high',
      fast: false,
    },
  }
  const settings = scope.run(() => useModelSettings(() => 'thread'))!

  settings.setModels(structuredClone(catalog))
  const originalModels = settings.models.value
  const originalUsage = usage.snapshot
  const resets = context.mock.method(usage, 'reset')
  const threadReads = context.mock.method(threads, 'refresh', async () => true)
  const projectReads = context.mock.method(
    useProjectStore(),
    'refresh',
    async () => {},
  )

  context.mock.method(usage, 'refresh', async () => {})

  context.mock.method(transport, 'request', async (action) => {
    assert.equal(action, 'model.list')

    modelReads++

    return structuredClone(catalog)
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        picking: ref(false),
        uploading: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        modelSettings: settings,
        refreshSkills: async () => {
          skillReads++
        },
        request: async () => ({
          cliProvider: 'codex',
          cliProviders: ['codex'],
          capabilities: ['workspace.unified', 'thread.read'],
        }),
      },
    ),
  )!

  try {
    listener({
      version: 1,
      type: 'event',
      action: 'transport.connected',
      payload: null,
    })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(projectReads.mock.callCount(), 1, '一轮同步只读取一次项目列表')

    assert.equal(modelReads, 1, '一轮同步只读取一次模型目录')

    for (let index = 0; index < 100; index++) {
      listener({
        version: 1,
        type: 'event',
        action: 'device.online',
        payload: {},
      })

      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    assert.equal(threadReads.mock.callCount(), 1)

    context.mock.timers.tick(2000)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(threadReads.mock.callCount(), 2, '连续事件只补一次同步')

    assert.equal(projectReads.mock.callCount(), 2)

    assert.equal(modelReads, 2)

    assert.equal(resets.mock.callCount(), 0, '同接入同步不清空额度再重建')

    assert.equal(usage.snapshot, originalUsage)

    assert.equal(settings.models.value, originalModels)

    for (let index = 0; index < 100; index++) {
      listener({
        version: 1,
        type: 'event',
        action: 'projects.changed',
        payload: {},
      })

      listener({
        version: 1,
        type: 'event',
        action: 'skills.changed',
        payload: {},
      })
    }

    context.mock.timers.tick(1999)

    assert.equal(projectReads.mock.callCount(), 2)

    assert.equal(skillReads, 0)

    context.mock.timers.tick(1)

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(projectReads.mock.callCount(), 3)

    assert.equal(skillReads, 1)

    listener({
      version: 1,
      type: 'event',
      action: 'projects.changed',
      payload: {},
    })

    listener({
      version: 1,
      type: 'event',
      action: 'transport.disconnected',
      payload: null,
    })

    context.mock.timers.tick(3000)

    assert.equal(projectReads.mock.callCount(), 3)

    assert.equal(workspace.connecting.value, false)
  } finally {
    scope.stop()
  }
})

test('刷新模型目录同步当前 Grok 的可选模型，保留选择和强度，失败不清空已有列表', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })

  setActivePinia(createPinia())
  const scope = effectScope()
  const preferences = usePreferencesStore()

  preferences.cliProvider = 'grok'
  const settings = scope.run(useModelSettings)!
  const original: RemoteModel = {
    id: 'grok-4.6',
    name: 'Grok 4.6',
    isDefault: true,
    defaultEffort: 'high',
    efforts: ['low', 'high'],
  }

  settings.setModels([original])

  settings.effort.value = 'low'
  const updated = {
    ...original,
    id: 'grok-4.7',
    name: 'Grok 4.7',
    isDefault: false,
  }
  let entries: RemoteModelCatalogEntry[] = [
    {
      provider: 'grok',
      authentication: 'authenticated',
      models: [original, updated],
    },
    { provider: 'codex', models: [{ ...original, id: 'other-provider' }] },
  ]
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        modelSettings: settings,
        request: async () => entries,
      },
    ),
  )!

  try {
    workspace.cliCapabilities.value = [
      'workspace.unified',
      'device.modelCatalog',
    ]

    workspace.cliProviders.value = ['grok', 'codex']

    await workspace.refreshModelCatalog()

    await nextTick()

    assert.deepEqual(
      settings.models.value.map((model) => model.id),
      ['grok-4.6', 'grok-4.7'],
    )

    assert.equal(settings.model.value, 'grok-4.6')

    assert.equal(settings.effort.value, 'low')

    settings.selectModel('grok-4.7')

    assert.equal(settings.model.value, 'grok-4.7')

    entries = [
      {
        provider: 'grok',
        authentication: 'authenticated',
        models: [],
        error: '目录暂不可用',
      },
    ]

    context.mock.timers.setTime(130000)

    await workspace.refreshModelCatalog()

    await nextTick()

    assert.equal(settings.model.value, 'grok-4.7')

    assert.equal(settings.models.value.length, 2)

    assert.equal(workspace.modelCatalogError.value, '目录暂不可用')
  } finally {
    scope.stop()
  }
})

test('模型目录查询去重，失败保留已有目录，配置变化和断线后忽略旧响应', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })

  setActivePinia(createPinia())
  const scope = effectScope()
  const responses: {
    resolve: (value: unknown) => void
    reject: (cause: Error) => void
  }[] = []
  let listener!: (event: RemoteMessage) => void
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: (callback) => {
          listener = callback
        },
        request: () =>
          new Promise((resolve, reject) => {
            responses.push({ resolve, reject })
          }),
      },
    ),
  )!
  const catalog = [
    {
      provider: 'grok',
      authentication: 'authenticated',
      models: [
        {
          id: 'opus',
          name: 'Opus',
          isDefault: true,
          efforts: [],
          defaultEffort: '',
        },
      ],
    },
  ]

  try {
    await workspace.refreshModelCatalog()

    assert.equal(responses.length, 0, '旧代理不发送不支持的请求')

    workspace.cliCapabilities.value = [
      'workspace.unified',
      'device.modelCatalog',
    ]

    workspace.cliProviders.value = ['codex', 'grok']
    const first = workspace.refreshModelCatalog()

    await workspace.refreshModelCatalog()

    assert.equal(responses.length, 1)

    responses[0].resolve(catalog)

    await first

    assert.equal(workspace.modelCatalog.value[0].models[0].id, 'opus')

    assert.equal(workspace.cliAuthentication.value.grok, 'authenticated')

    context.mock.timers.setTime(130000)
    const failed = workspace.refreshModelCatalog()

    responses[1].reject(new Error('目录查询失败'))

    await failed

    assert.equal(workspace.modelCatalogError.value, '目录查询失败')

    assert.equal(workspace.modelCatalog.value[0].models[0].id, 'opus')

    context.mock.timers.setTime(135000)
    const stale = workspace.refreshModelCatalog()

    listener({
      version: 1,
      type: 'event',
      action: 'api.connections.changed',
      payload: { connections: [] },
    })
    const current = workspace.refreshModelCatalog()

    responses[3].resolve([
      { provider: 'grok', authentication: 'required', models: [] },
    ])

    await current

    responses[2].resolve(catalog)

    await stale

    assert.equal(workspace.modelCatalog.value[0].models.length, 0)

    assert.equal(workspace.cliAuthentication.value.grok, 'required')

    assert.equal(workspace.modelCatalogError.value, '')

    context.mock.timers.setTime(165000)
    const disconnected = workspace.refreshModelCatalog()

    listener({
      version: 1,
      type: 'event',
      action: 'transport.disconnected',
      payload: {},
    })

    responses[4].resolve(catalog)

    await disconnected

    assert.equal(workspace.modelCatalog.value.length, 0)
  } finally {
    scope.stop()
  }
})

for (const initial of [null, 'authenticated', 'required'] as const) {
  test(`当前账号状态 ${initial} 与菜单不一致时自动复核，无须切换接入`, async (context) => {
    context.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

    setActivePinia(createPinia())
    const scope = effectScope()
    const expected = initial === 'required' ? 'authenticated' : 'required'
    const calls: string[] = []
    const model = {
      id: 'codex-model',
      name: 'Codex',
      efforts: [],
      defaultEffort: '',
      isDefault: true,
    }
    const usage = useUsageStore()
    const refreshUsage = context.mock.method(usage, 'refresh', async () => {})

    context.mock.method(useProjectStore(), 'refresh', async () => {})

    context.mock.method(useThreadStore(), 'refresh', async () => true)

    context.mock.method(transport, 'request', async (action) => {
      assert.equal(action, 'model.list')

      return [model]
    })
    const settings = scope.run(() => useModelSettings())!
    const workspace = scope.run(() =>
      workspaceFixture(
        {
          files: ref([]),
          uploading: ref(false),
          picking: ref(false),
        } as unknown as ReturnType<typeof useAttachments>,
        {
          notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
          subscribe: () => {},
          modelSettings: settings,
          request: async (action) => {
            calls.push(action)

            if (action === 'device.cliActivity') {
              return {
                authentication: { codex: expected, codex2: 'required' },
              }
            }

            if (action === 'auth.status') {
              return { state: expected }
            }

            assert.equal(action, 'model.list')

            return [model]
          },
        },
      ),
    )!

    try {
      workspace.cliCapabilities.value = [
        'auth.status',
        'thread.read',
        'device.cliActivity',
      ]

      workspace.cliProviders.value = ['codex', 'codex2']

      workspace.authentication.state.value = initial ? { state: initial } : null

      usage.autoPaused = true

      usage.error = 'codex account authentication required to read rate limits'

      workspace.draft.value = '保留输入内容'

      await workspace.refreshCliActivity()

      await new Promise<void>((resolve) => setImmediate(resolve))

      assert.equal(workspace.preferences.cliProvider, 'codex')

      assert.equal(workspace.authentication.state.value?.state, expected)

      assert.equal(
        workspace.authentication.visible.value,
        expected === 'required',
      )

      assert.equal(workspace.cliAuthentication.value.codex, expected)

      assert.equal(workspace.cliAuthentication.value.codex2, 'required')

      assert.equal(workspace.draft.value, '保留输入内容')

      assert.equal(calls.includes('device.switchCli'), false)

      assert.equal(calls.includes('auth.login'), false)

      if (expected === 'authenticated') {
        assert.equal(usage.autoPaused, false)

        assert.equal(usage.error, '')

        assert.equal(refreshUsage.mock.callCount(), 1)

        assert.deepEqual(workspace.models.value, [model])
      } else {
        assert.equal(refreshUsage.mock.callCount(), 0)
      }
    } finally {
      scope.stop()
    }
  })
}

test('CLI 活动状态按能力读取，过滤无效入口且失败时保留最近结果', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })

  setActivePinia(createPinia())
  const scope = effectScope()
  const api = 'api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const calls: string[] = []
  let failed = false
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
  } as unknown as ReturnType<typeof useAttachments>
  const workspace = scope.run(() =>
    workspaceFixture(attachments, {
      notifier: {
        handle: async () => {},
        observe: async () => {},
        reset: () => {},
      },
      subscribe: () => {},
      request: async (action) => {
        calls.push(action)

        if (failed) {
          throw new Error('状态探测失败')
        }

        return {
          running: ['grok', 'invalid', 'grok', api],
          authentication: {
            grok: 'required',
            deepseek: 'pending',
            codex2: 'invalid',
            invalid: 'required',
          },
        }
      },
    }),
  )!

  try {
    await workspace.refreshCliActivity()

    assert.deepEqual(calls, [], '旧代理未声明能力时不发送探测请求')

    workspace.cliCapabilities.value = ['device.cliActivity']

    await workspace.refreshCliActivity()

    assert.deepEqual(calls, ['device.cliActivity'])

    assert.deepEqual([...workspace.cliRunningProviders.value], ['grok', api])

    assert.deepEqual(
      JSON.parse(JSON.stringify(workspace.cliAuthentication.value)),
      { grok: 'required', deepseek: 'pending' },
    )

    failed = true

    context.mock.timers.setTime(105000)

    await workspace.refreshCliActivity()

    assert.deepEqual(
      [...workspace.cliRunningProviders.value],
      ['grok', api],
      '探测失败不回退或清空已有运行标识',
    )

    assert.equal(workspace.cliAuthentication.value.grok, 'required')
  } finally {
    scope.stop()
  }
})

test('CLI 活动查询不重叠，断线前的迟到响应不能覆盖新连接状态', async () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const pending: ((value: {
    running: string[]
    authentication?: Record<string, string>
  }) => void)[] = []
  let listener!: (event: RemoteMessage) => void
  const attachments = {
    files: ref([]),
    uploading: ref(false),
    picking: ref(false),
  } as unknown as ReturnType<typeof useAttachments>
  const workspace = scope.run(() =>
    workspaceFixture(attachments, {
      notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
      subscribe: (callback) => {
        listener = callback
      },
      request: async () =>
        new Promise((resolve) => {
          pending.push(resolve)
        }),
    }),
  )!

  try {
    workspace.cliCapabilities.value = ['device.cliActivity']

    const previous = workspace.refreshCliActivity()

    const duplicate = workspace.refreshCliActivity()

    assert.equal(pending.length, 1, '上次查询未结束时不再发请求')

    listener({
      version: 1,
      type: 'event',
      action: 'transport.disconnected',
      payload: {},
    })
    const current = workspace.refreshCliActivity()

    assert.equal(pending.length, 2, '新连接无需等待旧请求')

    pending[1]({
      running: ['deepseek'],
      authentication: { deepseek: 'required' },
    })

    await current

    pending[0]({ running: ['grok'], authentication: { grok: 'required' } })

    await previous

    await duplicate

    assert.deepEqual([...workspace.cliRunningProviders.value], ['deepseek'])

    assert.deepEqual(
      JSON.parse(JSON.stringify(workspace.cliAuthentication.value)),
      { deepseek: 'required' },
    )
  } finally {
    scope.stop()
  }
})

test('long text send converts restored drafts, preserves TXT on failure, and respects attachment limits', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const { useAttachments: createAttachments } =
    await import('../src/composables/useAttachments')
  const attachments = scope.run(() => createAttachments(true))!
  const workspace = scope.run(() => workspaceFixture(attachments))!
  const threads = useThreadStore()

  useProjectStore().currentProjectId = 'project'

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: 'test',
    updatedAt: 0,
    turns: [],
  }
  const prepare = context.mock.method(attachments, 'prepare', async () => [])
  const submit = context.mock.method(threads, 'send', async () => false)
  const skill = '[$side-hustle-test](C:/skills/side-hustle-test/SKILL.md)'
  const text = '  complete original\r\n'.repeat(200)

  try {
    workspace.draft.value = skill + ' ' + text

    await workspace.send()

    assert.equal(prepare.mock.callCount(), 1)

    assert.equal(submit.mock.callCount(), 1)

    assert.equal(submit.mock.calls[0].arguments[0], skill)

    assert.equal(workspace.draft.value, skill + ' ')

    assert.equal(attachments.files.value.length, 1)

    assert.equal(attachments.files.value[0].size, Buffer.byteLength(text))

    assert.equal(attachments.files.value[0].mime, 'text/plain')

    for (let index = 1; index < 8; index++) {
      assert.equal(workspace.convertLongText(text), true)
    }

    workspace.draft.value = text
    let converted: boolean | undefined

    assert.equal(
      workspace.convertLongText(text, (value) => {
        converted = value
      }),
      false,
    )

    assert.equal(converted, false)

    assert.equal(workspace.draft.value, text)

    assert.equal(attachments.files.value.length, 8)

    assert.ok(attachments.error.value)

    await workspace.send()

    assert.equal(submit.mock.callCount(), 1)

    assert.equal(workspace.draft.value, text)
  } finally {
    scope.stop()
  }
})

test('新会话发送确认后直接清理原队列，失败时保留内容和重试入口', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const source = {
    id: 'source',
    projectId: 'project',
    name: '原会话',
    updatedAt: 0,
    turns: [],
  }
  const queued = {
    id: 'transfer',
    projectId: source.projectId,
    threadId: source.id,
    text: '发送到新会话',
    attachments: [],
    status: 'pending' as const,
    error: '',
  }
  const next = { ...queued, id: 'next', text: '保留在原会话' }
  const queue: RemotePromptQueue = {
    threadId: source.id,
    revision: 1,
    entries: [queued, next],
    acceptedIds: [queued.id, next.id],
  }

  threads.current = source

  threads.updatePromptQueue(queue)
  const notifyError = context.mock.method(message, 'error', () => {})
  const open = context.mock.method(threads, 'open', async (_projectId, id) => {
    assert.deepEqual(threads.promptQueue?.entries, [next])

    threads.current = { ...source, id }

    return true
  })
  const request = context.mock.fn(async (action: string) => {
    assert.equal(action, 'promptQueue.sendInNewThread')

    if (request.mock.callCount() === 0) {
      throw new Error('连接中断，请重试')
    }

    return {
      threadId: 'target',
      queue: { ...queue, revision: 2, entries: [next] },
    }
  })
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        request,
      },
    ),
  )!

  try {
    const sending = workspace.sendPromptInNewThread(queued.id)

    assert.equal(workspace.newThreadSending.value.has(queued.id), true)

    await workspace.sendPromptInNewThread(queued.id)

    await sending

    assert.equal(request.mock.callCount(), 1)

    assert.equal(notifyError.mock.calls[0]?.arguments[0], '连接中断，请重试')

    assert.equal(workspace.newThreadSending.value.size, 0)

    assert.deepEqual(threads.promptQueue?.entries, [queued, next])

    await workspace.sendPromptInNewThread(queued.id)

    assert.equal(request.mock.callCount(), 2)

    assert.equal(open.mock.callCount(), 1)

    assert.equal(threads.current?.id, 'target')
  } finally {
    scope.stop()
  }
})

test('继续发送获确认后，本地限额队列用新模型及档位恢复', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  useProjectStore().currentProjectId = 'project'

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: '会话',
    updatedAt: 0,
    turns: [{ id: 'old-turn', status: 'failed', error: 'usage limit reached', items: [] }],
  }

  let rejected = true
  const execution = { provider: 'codex', model: 'new', effort: 'high', fast: true }

  context.mock.method(transport, 'request', async (action, payload) => {
    assert.equal(action, 'turn.start')

    assert.equal((payload as { text: string }).text, '继续')

    if (rejected) {
      throw new Error('usage limit reached')
    }

    return { id: 'new-turn', status: 'inProgress', execution, items: [] }
  })

  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
      picking: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  for (const text of ['引导一', '引导二', '待核对']) {
    workspace.promptQueue.enqueue({
      context: composerContext(usePreferencesStore().agentContext, 'project', 'thread'),
      text,
      attachments: [],
      model: 'old',
      effort: 'low',
    })
  }

  const [first, second, unconfirmed] = workspace.promptQueue.current.value

  first.status = 'error'

  first.error = 'usage limit reached'

  unconfirmed.status = 'error'

  unconfirmed.error = '发送未确认'

  try {
    workspace.draft.value = '继续'

    assert.equal(await workspace.send(), undefined)

    assert.equal(first.status, 'error')

    rejected = false

    assert.equal(await workspace.send(), 'thread')

    for (const entry of [first, second]) {
      const { provider, model, effort, fast, status, error } = entry

      assert.deepEqual({ provider, model, effort, fast, status, error }, {
        ...execution,
        status: 'pending',
        error: '',
      })
    }

    assert.equal(unconfirmed.status, 'error')

    assert.equal(unconfirmed.model, 'old')
  } finally {
    scope.stop()
  }
})

test('知识库开关跟随电脑连接跨会话生效，打开和关闭都随本轮提交', async (context) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()
  const projects = useProjectStore()
  const preferences = usePreferencesStore()
  const first: RemoteConversation = {
    id: 'first',
    projectId: 'project',
    name: '第一个会话',
    updatedAt: 0,
    turns: [],
    knowledgeScope: [],
  }
  const second: RemoteConversation = { ...first, id: 'second', turns: [] }

  preferences.agentUrl = 'ws://first.example.test:8787'

  projects.currentProjectId = 'project'

  threads.current = first

  const requests: { action: string; payload: Record<string, unknown> }[] = []

  context.mock.method(transport, 'request', async (action, value) => {
    const payload = value as Record<string, unknown>

    if (action === 'thread.start' || action === 'turn.start') {
      requests.push({ action, payload })
    }

    if (action === 'thread.start') {
      return {
        ...first,
        id: 'new',
        turns: [],
        knowledgeScope: payload.knowledgeScope,
      }
    }

    return { id: 'turn-' + requests.length, status: 'completed', items: [] }
  })
  const workspace = scope.run(() =>
    workspaceFixture({
      files: ref([]),
      uploading: ref(false),
    } as unknown as ReturnType<typeof useAttachments>),
  )!

  try {
    workspace.cliCapabilities.value = [
      'workspace.unified',
      'thread.knowledgeScope',
      'turn.knowledgeScope',
    ]

    await workspace.setKnowledgeScope('all')

    threads.current = second

    assert.equal(workspace.currentKnowledgeScope.value, 'all')

    assert.ok(await threads.send('继续第二个会话'))

    assert.deepEqual(second.knowledgeScope, [])

    threads.current = null

    workspace.draft.value = '开始新会话'

    assert.equal(await workspace.send(), 'new')

    await workspace.setKnowledgeScope([])

    threads.current = { ...first, turns: [], knowledgeScope: 'all' }

    assert.deepEqual(workspace.currentKnowledgeScope.value, [])

    assert.ok(await threads.send('关闭知识库后继续'))

    assert.deepEqual(
      requests.map(({ action, payload }) => [action, payload.knowledgeScope]),
      [
        ['turn.start', 'all'],
        ['thread.start', 'all'],
        ['turn.start', 'all'],
        ['turn.start', []],
      ],
    )
  } finally {
    scope.stop()
  }
})

test('Local queued prompts follow the model selected before dispatch', async () => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'project',
    name: 'test',
    updatedAt: 0,
    turns: [],
  }

  let submitted: Record<string, unknown> | undefined
  const workspace = scope.run(() =>
    workspaceFixture(
      {
        files: ref([]),
        uploading: ref(false),
        picking: ref(false),
      } as unknown as ReturnType<typeof useAttachments>,
      {
        notifier: {} as ReturnType<typeof createTurnCompletionNotifier>,
        subscribe: () => {},
        request: async (action, value) => {
          if (action === 'device.status') {
            return { capabilities: ['promptQueue.enqueue'] }
          }

          const payload = value as Record<string, unknown>

          if (action === 'promptQueue.enqueue') {
            submitted = payload
          }

          return {
            threadId: 'thread',
            revision: 1,
            entries: [],
            acceptedIds: submitted ? [payload.id] : [],
          }
        },
      },
    ),
  )!

  try {
    workspace.cliCapabilities.value = ['turn.knowledgeScope']

    usePreferencesStore().setChatKnowledgeEnabled(true)

    const id = workspace.promptQueue.enqueue({
      context: composerContext(
        usePreferencesStore().agentContext,
        'project',
        'thread',
      ),
      text: 'queued',
      attachments: [],
      model: 'old',
      effort: 'low',
      fast: false,
    })

    workspace.model.value = 'new'

    workspace.effort.value = 'high'

    workspace.fast.value = true

    assert.equal(await workspace.promptQueue.dispatch(id, false), true)

    assert.equal(submitted?.model, 'new')

    assert.equal(submitted?.effort, 'high')

    assert.equal(submitted?.fast, true)

    assert.equal(submitted?.knowledgeScope, 'all')
  } finally {
    scope.stop()
  }
})
