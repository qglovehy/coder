import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ref, effectScope, reactive } from 'vue'
import { useAssistantWorkspace } from '../src/pages/workspace/components/assistant/useAssistantWorkspace'
import type {
  AssistantOperation,
  AssistantTurn,
  AssistantWorkspace,
} from '@coder/protocol/assistant'
import { transport } from '../src/services/transport'
import { showAssistantFeatureCard } from '../src/services/assistantTaskCard'
import { createPinia, setActivePinia } from 'pinia'
import { usePreferencesStore } from '../src/store/preferences'
import {
  automaticWorkspaceCapability,
  newProjectTaskCapability,
  newProjectTaskVersion,
  workspaceModelCapability,
} from '../../../packages/feature-catalog/src/workspace'

test('确认按钮只领取一次，切换项目后旧操作不可用，失败和取消不会导航', async (t) => {
  setActivePinia(createPinia())
  const scope = effectScope()

  t.after(() => scope.stop())
  const updates: string[] = []
  const client = {
    featureContext: ref<AssistantWorkspace>(),
    owner: ref(0),
    session: ref('current'),
    saving: ref(false),
    error: ref(''),
    setSessionError: () => {},
    apply: async (action: AssistantOperation) => {
      if (action.kind !== 'feature') {
        throw new Error('意外请求')
      }

      updates.push(action.status)

      return true
    },
  }
  let success = true
  const workspace = {
    connected: ref(true),
    model: ref('test'),
    effort: ref('high'),
    projects: reactive({ currentProjectId: 'project', add: () => {} }),
    threads: reactive({ current: null, error: '' }),
    newThread: async () => success,
    selectThread: async () => success,
  }
  let shown = 0
  const control = scope.run(() =>
    useAssistantWorkspace(
      client as Parameters<typeof useAssistantWorkspace>[0],
      workspace as unknown as Parameters<typeof useAssistantWorkspace>[1],
      () => true,
      () => {
        shown++
      },
    ),
  )!
  const turn = (): AssistantTurn => ({
    id: 'example1',
    session: 'current',
    text: '新聊天',
    startedAt: 1,
    model: { id: 'test', effort: '' },
    workspace: client.featureContext.value,
    feature: { status: 'pending', call: { id: 'chat.new', args: {} } },
  })
  const old = {
    ...turn(),
    feature: { status: 'pending', call: { id: 'thread.compact', args: {} } },
  } satisfies AssistantTurn
  const portable = turn()
  const restored = {
    ...portable,
    workspace: {
      ...portable.workspace!,
      context: 'restored-context',
    },
  }
  const projectStatus = {
    ...turn(),
    feature: {
      status: 'pending',
      call: { id: 'thread.status', args: { project: 'D:\\项目' } },
    },
  } satisfies AssistantTurn
  const currentStatus = {
    ...projectStatus,
    feature: { status: 'pending', call: { id: 'thread.status', args: {} } },
  } satisfies AssistantTurn

  workspace.projects.currentProjectId = 'other'

  assert.equal(control.current(portable), true)

  assert.equal(control.current(restored), true)

  assert.equal(control.current(old), false)

  await control.decide(old, true)

  assert.deepEqual(updates, [])

  client.session.value = 'other-assistant-session'

  assert.equal(control.current(portable), false)

  assert.equal(control.current(projectStatus), false)

  client.session.value = 'current'

  assert.equal(control.current(portable), true)

  assert.equal(control.current(projectStatus), true)

  assert.equal(control.current(currentStatus), false)

  workspace.projects.currentProjectId = 'project'

  assert.equal(control.current(old), true)

  const request = turn()

  await Promise.all([
    control.decide(request, true),
    control.decide(request, true),
  ])

  assert.deepEqual(updates.splice(0), ['running', 'completed'])

  await control.decide(turn(), false)

  assert.deepEqual(updates.splice(0), ['cancelled'])

  success = false

  await control.decide(turn(), true)

  assert.deepEqual(updates.splice(0), ['running', 'failed'])

  assert.equal(shown, 1)
  const open = turn()

  open.feature = {
    status: 'pending',
    call: { id: 'thread.open', args: { project: 'p', thread: 't' } },
  }

  t.mock.method(transport, 'request', async (action: string) =>
    action === 'project.list'
      ? [{ id: 'p' }]
      : { threads: [{ projectId: 'p', id: 't' }] },
  )

  await control.decide(open, true)

  assert.deepEqual(updates.splice(0), ['running', 'failed'])

  success = true

  await control.decide({ ...turn(), feature: open.feature }, true)

  assert.equal(shown, 2)

  updates.splice(0)
  const task = turn()

  task.feature = {
    status: 'pending',
    call: {
      id: 'agent.create',
      args: { name: '检查', instructions: '验证结果' },
    },
  }

  await control.decide(task, true)

  task.feature = {
    status: 'pending',
    call: {
      id: 'project.task',
      args: {
        project: 'p',
        agent: '检查',
        task: '运行',
        goal: '验证',
        acceptance: '成功打开',
      },
    },
  }

  await control.decide(task, true)

  assert.deepEqual(updates.splice(0), ['running', 'running'])

  task.feature.task = { projectId: 'p', threadId: 'thread' }

  await control.openTask(task)

  assert.equal(shown, 3)

  task.feature = { status: 'pending', call: { id: 'skill.list', args: {} } }

  t.mock.method(transport, 'request', async () => ({ skills: [] }))

  await control.decide(task, true)

  assert.deepEqual(updates, ['running', 'completed'])

  client.owner.value++

  assert.equal(control.current(open), true)

  workspace.connected.value = false

  assert.equal(client.featureContext.value, undefined)
})

test('简单任务沿用 DeepSeek 自动派发一次，复杂任务保留手动确认', async (t) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const state = ref({ turns: [] as AssistantTurn[] })
  const ready = ref(false)
  const errors: string[] = []
  const requests: Extract<AssistantOperation, { kind: 'feature' }>[] = []
  const client = {
    state,
    featureContext: ref<AssistantWorkspace>(),
    owner: ref(0),
    session: ref('current'),
    saving: ref(false),
    error: ref(''),
    setSessionError: (_session: string, message: string) => {
      if (message) {
        errors.push(message)
      }
    },
    apply: async (action: Extract<AssistantOperation, { kind: 'feature' }>) => {
      requests.push(action)

      return requests.length > 1
    },
  }
  const workspace = {
    connected: ref(true),
    model: ref('gpt-6.1-sol'),
    effort: ref('high'),
    cliCapabilities: ref([
      workspaceModelCapability,
      automaticWorkspaceCapability,
      newProjectTaskCapability,
    ]),
    models: ref([]),
    projects: reactive({ currentProjectId: 'project', add: () => {} }),
    threads: reactive({
      current: { id: 'chat', projectId: 'project' },
      error: '',
    }),
  }

  const control = scope.run(() =>
    useAssistantWorkspace(
      client as unknown as Parameters<typeof useAssistantWorkspace>[0],
      workspace as unknown as Parameters<typeof useAssistantWorkspace>[1],
      () => ready.value,
      () => {},
    ),
  )!

  t.after(() => scope.stop())

  const preferences = usePreferencesStore()

  preferences.cliProvider = 'api-11111111111111111111111111111111'

  await new Promise((resolve) => setTimeout(resolve, 0))

  state.value.turns = [
    {
      id: 'simple-task',
      session: 'current',
      text: '看一下电脑内存占用',
      startedAt: 1,
      completedAt: 2,
      model: { id: 'assistant', effort: '' },
      workspace: { ...client.featureContext.value!, review: true },
      feature: {
        status: 'pending',
        call: {
          id: 'project.task',
          args: {
            project: 'assistant-workspace',
            goal: '只读查询内存，不改动任何系统设置或文件',
            agent: '日常',
            task: '读取当前电脑的内存使用情况',
            acceptance: '返回真实读数',
            showTaskCard: false,
          },
        },
      },
    },
  ]

  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(requests.length, 0)

  ready.value = true

  await new Promise((resolve) => setTimeout(resolve, 30))

  assert.deepEqual(
    requests.map(({ status, modelProvider, automatic }) => ({
      status,
      modelProvider,
      automatic,
    })),
    [
      {
        status: 'running',
        modelProvider: preferences.cliProvider,
        automatic: true,
      },
    ],
  )

  assert.equal(errors.length, 1)

  assert.equal(state.value.turns[0].feature?.status, 'pending')

  const simple = state.value.turns[0]
  const feature = simple.feature!

  assert.equal(control.waitingForAutomaticDispatch(simple), false)

  assert.equal(
    showAssistantFeatureCard(simple, control.waitingForAutomaticDispatch(simple)),
    true,
  )

  const complex: AssistantTurn = {
    ...simple,
    id: 'complex-task',
    text: '在小R工作目录完成网页并验证',
    feature: {
      ...feature,
      call: {
        ...feature.call,
        args: { ...feature.call.args, task: '完成网页', showTaskCard: true },
      },
    },
  }

  state.value.turns = [simple, complex]

  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(requests.length, 1)

  await control.decide(complex, true)

  assert.equal(requests.length, 2)

  assert.equal(requests[1].modelProvider, preferences.cliProvider)

  assert.equal(requests[1].automatic, undefined)

  workspace.connected.value = false

  workspace.connected.value = true

  const previousPlan = { ...simple, id: 'task-from-previous-connection' }

  state.value.turns = [previousPlan]

  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.equal(requests.length, 2)

  assert.equal(
    showAssistantFeatureCard(
      previousPlan,
      control.waitingForAutomaticDispatch(previousPlan),
    ),
    true,
  )

  await control.decide(previousPlan, true)

  assert.equal(requests[2].target, previousPlan.id)

  assert.equal(requests[2].automatic, undefined)
})

test('重连后核对卡住的停止操作，并补上完成状态', async (t) => {
  setActivePinia(createPinia())
  const scope = effectScope()

  t.after(() => scope.stop())

  const updates: string[] = []
  const state = ref({ turns: [] as AssistantTurn[] })
  const client = {
    state,
    featureContext: ref<AssistantWorkspace>(),
    owner: ref(0),
    session: ref('current'),
    saving: ref(false),
    error: ref(''),
    setSessionError: () => {},
    apply: async (action: AssistantOperation) => {
      if (action.kind !== 'feature') {
        throw new Error('意外请求')
      }

      updates.push(action.status)

      return true
    },
  }
  const workspace = {
    connected: ref(true),
    model: ref('test'),
    effort: ref('high'),
    projects: reactive({ currentProjectId: 'project', add: () => {} }),
    threads: reactive({ current: null, error: '' }),
    newThread: async () => true,
    selectThread: async () => true,
  }

  t.mock.method(transport, 'request', async (action: string) => {
    if (action === 'project.list') {
      return [{ id: 'project-1', name: '示例项目' }]
    }

    if (action === 'thread.list') {
      return {
        threads: [
          {
            id: 'thread-1',
            projectId: 'project-1',
            name: '执行中',
            running: true,
            updatedAt: 1,
            turns: [],
          },
        ],
        nextCursor: null,
      }
    }

    if (action === 'thread.resume') {
      return {
        thread: {
          id: 'thread-1',
          projectId: 'project-1',
          turns: [],
          running: false,
        },
        activeTurnId: '',
        approvals: [],
      }
    }

    assert.fail('unexpected request ' + action)
  })

  scope.run(() =>
    useAssistantWorkspace(
      client as unknown as Parameters<typeof useAssistantWorkspace>[0],
      workspace as unknown as Parameters<typeof useAssistantWorkspace>[1],
      () => true,
      () => {},
    ),
  )

  state.value.turns.push({
    id: 'stuck-stop',
    session: 'current',
    text: '停止会话',
    startedAt: 1,
    completedAt: 2,
    model: { id: 'test', effort: '' },
    workspace: client.featureContext.value,
    feature: {
      status: 'running',
      call: {
        id: 'thread.stop',
        args: { project: '示例项目', thread: '执行中' },
      },
    },
  })

  await new Promise((resolve) => setTimeout(resolve, 50))

  assert.deepEqual(updates, ['completed'])
})

test('任务模型选择、跟随默认和换模型继续分别提交已确认的参数', async (t) => {
  setActivePinia(createPinia())
  const scope = effectScope()
  const requests: Extract<AssistantOperation, { kind: 'feature' }>[] = []
  const sessionError = ref('')
  const client = {
    featureContext: ref<AssistantWorkspace>(),
    owner: ref(0),
    session: ref('current'),
    saving: ref(false),
    error: ref(''),
    setSessionError: (id: string, value: string) => {
      assert.equal(id, 'current')

      sessionError.value = value
    },
    apply: async (action: Extract<AssistantOperation, { kind: 'feature' }>) => {
      requests.push(action)

      return true
    },
  }
  const workspace = {
    connected: ref(true),
    model: ref('alternate'),
    effort: ref('low'),
    cliCapabilities: ref([workspaceModelCapability]),
    models: ref([
      {
        id: 'gpt-6.1-sol',
        name: '默认模型',
        defaultEffort: 'high',
        efforts: ['high'],
        isDefault: true,
      },
      {
        id: 'alternate',
        name: '备用模型',
        defaultEffort: 'low',
        efforts: ['low', 'high'],
      },
    ]),
    projects: reactive({ currentProjectId: 'p' }),
    threads: reactive({
      current: { id: 'chat', projectId: 'p', executionRevision: 7 },
      error: '',
    }),
  }
  const control = scope.run(() =>
    useAssistantWorkspace(
      client as unknown as Parameters<typeof useAssistantWorkspace>[0],
      workspace as unknown as Parameters<typeof useAssistantWorkspace>[1],
      () => true,
      () => {},
    ),
  )!

  t.after(() => scope.stop())

  t.mock.method(transport, 'request', async () => [{ id: 'p', name: '项目' }])

  const turn: AssistantTurn = {
    id: 'task',
    session: 'current',
    text: '用备用模型开发',
    startedAt: 1,
    model: { id: 'assistant', effort: '' },
    workspace: client.featureContext.value,
    feature: {
      status: 'pending',
      call: {
        id: 'project.task',
        args: {
          project: '项目',
          goal: '目标',
          agent: 'AI全栈',
          task: '实现',
          acceptance: '能运行',
          model: '备用模型',
        },
      },
    },
  }

  assert.equal(control.suggestedModel(turn)?.model, 'alternate')

  const edits = [
    {
      index: 0,
      goal: '新目标',
      agent: 'AI全栈',
      task: '实现',
      acceptance: '能运行',
    },
  ]

  await control.decide(
    turn,
    true,
    { id: 'codex:alternate', effort: 'high' },
    edits,
  )

  assert.equal(requests.at(-1)?.model, 'alternate')

  assert.equal(requests.at(-1)?.effort, 'high')

  assert.deepEqual(requests.at(-1)?.taskEdits, edits)

  await control.decide(turn, true, { id: '', effort: '' })

  assert.equal(requests.at(-1)?.model, 'gpt-6.1-sol')

  assert.equal(workspace.model.value, 'alternate')

  await control.decide(
    {
      ...turn,
      feature: { status: 'pending', call: { id: 'model.switch', args: {} } },
    },
    true,
  )

  assert.equal(requests.at(-1)?.threadId, 'chat')

  assert.equal(requests.at(-1)?.executionRevision, 7)

  const failed: AssistantTurn = {
    ...turn,
    feature: {
      ...turn.feature!,
      status: 'failed',
      task: {
        projectId: 'p',
        threadId: 'work',
        block: 'quota',
        execution: { provider: 'codex', model: 'alternate' },
        checkpoint: { index: 0, turnCount: 1, results: [] },
      },
    },
  }

  await control.resumeTask(failed, { id: 'codex:alternate', effort: 'low' })

  assert.match(sessionError.value, new RegExp('新模型'))

  assert.equal(requests.length, 3)

  await control.resumeTask(failed, { id: 'codex:gpt-6.1-sol', effort: 'high' })

  assert.equal(requests.at(-1)?.resumeTask, true)

  assert.equal(requests.at(-1)?.target, 'task')

  assert.equal(requests.at(-1)?.model, 'gpt-6.1-sol')

  workspace.cliCapabilities.value = [
    workspaceModelCapability,
    automaticWorkspaceCapability,
    newProjectTaskCapability,
  ]

  assert.equal(client.featureContext.value?.version, newProjectTaskVersion)
  const newProject = {
    ...turn,
    id: 'new-project-task',
    workspace: client.featureContext.value,
    feature: {
      ...turn.feature!,
      sequence: [
        { id: 'project.add', args: { name: '项目', path: 'D:' } },
        turn.feature!.call,
      ],
    },
  }

  t.mock.method(transport, 'request', async () =>
    assert.fail('客户端不应先创建或查找项目'),
  )

  await control.decide(newProject, true, {
    id: 'codex:alternate',
    effort: 'low',
  })

  assert.deepEqual(requests.at(-1), {
    kind: 'feature',
    target: 'new-project-task',
    status: 'running',
    context: newProject.workspace?.context,
    modelProvider: 'codex',
    model: 'alternate',
    effort: 'low',
  })
})
