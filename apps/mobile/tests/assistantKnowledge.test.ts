import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { createPinia, setActivePinia } from 'pinia'
import { h, ref, type Slots } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import { transport } from '../src/services/transport'
import { usePreferencesStore } from '../src/store/preferences'
import {
  useAssistant,
  type AssistantClient,
} from '../src/pages/workspace/components/assistant/useAssistant'
import { knowledgeActivityLabel } from '../src/pages/workspace/components/knowledge/knowledgeActivityLabel'
import type {
  AssistantRequest,
  AssistantSessionSummary,
  AssistantState,
} from '@coder/protocol/assistant'
import { assistantSessionSummaries } from '@coder/protocol/assistant'

test('空闲时预取历史会话，展开可立即读取，切换连接丢弃旧结果', async (t) => {
  setActivePinia(createPinia())
  const online = ref(false)
  const idleTasks = new Map<number, () => void>()
  let taskId = 0

  Object.assign(globalThis, {
    requestIdleCallback: (callback: () => void) => {
      idleTasks.set(++taskId, callback)

      return taskId
    },
    cancelIdleCallback: (id: number) => idleTasks.delete(id),
  })

  t.after(() => {
    Reflect.deleteProperty(globalThis, 'requestIdleCallback')

    Reflect.deleteProperty(globalThis, 'cancelIdleCallback')
  })

  t.mock.method(transport, 'subscribe', () => () => {})
  const requests: ReturnType<
    typeof Promise.withResolvers<AssistantSessionSummary[]>
  >[] = []
  const summary = {
    id: 'old',
    title: '历史会话',
    running: false,
    confirmationExpiresAt: 0,
    cliWorkspace: false,
  }

  t.mock.method(transport, 'request', async (action: string) => {
    if (action === 'assistant.history') {
      const request = Promise.withResolvers<AssistantSessionSummary[]>()

      requests.push(request)

      return request.promise
    }

    return { model: { id: '', effort: '' }, revision: 1, turns: [] }
  })
  let client!: AssistantClient
  const app = renderer().createApp({
    setup() {
      client = useAssistant(
        () => online.value,
        () => false,
      )

      return () => h('view')
    },
  })

  app.mount(node('root'))

  t.after(() => app.unmount())

  /** Run the latest idle callback as the browser would. */
  function runIdle() {
    const callback = idleTasks.get(taskId)

    assert.ok(callback)

    idleTasks.delete(taskId)

    callback()
  }

  assert.equal(idleTasks.size, 0)

  online.value = true

  assert.equal(requests.length, 0)

  runIdle()

  assert.equal(requests.length, 1)

  await client.loadHistory()

  assert.equal(requests.length, 1)

  requests[0].resolve([summary])

  await settle()

  assert.deepEqual(client.sessions.value.map(({ id }) => id), ['old'])

  await client.loadHistory()

  assert.equal(requests.length, 1)

  online.value = false

  assert.deepEqual(client.sessions.value, [])

  online.value = true
  const opening = client.loadHistory()

  assert.equal(requests.length, 2)

  runIdle()

  assert.equal(requests.length, 2)

  online.value = false

  online.value = true

  requests[1].resolve([summary])

  await opening

  assert.deepEqual(client.sessions.value, [])

  runIdle()

  requests[2].reject(new Error('暂时无法连接'))

  await settle()

  const retry = client.loadHistory()

  requests[3].resolve([{ ...summary, id: 'new' }])

  await retry

  assert.deepEqual(client.sessions.value.map(({ id }) => id), ['new'])

  online.value = false

  online.value = true

  assert.equal(idleTasks.size, 1)

  online.value = false

  assert.equal(idleTasks.size, 0)
})

test('小R正在回复时可选择模型档位，下一条消息使用已保存的档位', async (t) => {
  const pinia = createPinia()

  setActivePinia(pinia)
  const prefs = usePreferencesStore()
  const provider = 'api-0123456789abcdef0123456789abcdef'
  const model = `${provider}:gpt-6.2-sol`
  const codex = 'cli:codex:gpt-6.2-sol'
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
  const state: AssistantState = {
    model: { id: '', effort: '' },
    revision: 0,
    turns: [],
    reminders: [],
  }
  const saves: (typeof state.model)[] = []
  let rejectSave = false

  t.mock.method(
    transport,
    'request',
    async (action: string, input: AssistantRequest & { session?: string }) => {
      if (action === 'assistant.models') {
        return [
          {
            id: codex,
            label: 'GPT-6.2-Sol · Codex',
            efforts,
            defaultEffort: 'medium',
          },
          {
            id: model,
            label: 'Astra · gpt-6.2-sol',
            displayName: 'GPT-6.2-Sol',
            efforts,
            defaultEffort: 'medium',
          },
        ]
      }

      if (action === 'assistant.apply') {
        assert.equal(input.revision, state.revision)

        if (input.kind === 'model') {
          if (rejectSave) {
            throw new Error('保存失败，请重试')
          }

          state.model = { ...input.model }

          saves.push(state.model)
        } else {
          assert.equal(input.kind, 'send')

          state.turns.push({
            id: input.requestId,
            session: input.session,
            text: input.text,
            model: { ...(state.model.id ? state.model : input.fallback) },
            startedAt: Date.now(),
          })
        }

        state.revision++
      }

      return structuredClone(state)
    },
  )

  prefs.$patch({
    cliProvider: provider,
    modelId: 'gpt-6.2-sol',
    effort: 'high',
  })

  const stub = { render: () => null }
  const base = '../src/pages/workspace/components/'
  const controls = compileComponent(
    new URL('../src/components/ModelControls.vue', import.meta.url),
    {
      '@/components/AppIcon.vue': stub,
      '@/components/MotionPresence.vue': {
        props: ['visible'],
        setup:
          (props: { visible: boolean }, { slots }: { slots: Slots }) =>
          () =>
            props.visible ? h('view', slots.default?.()) : null,
      },
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({ anchorId: 'models', style: ref({}) }),
      },
      '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
    },
    {},
    'app',
  )
  const composer = compileComponent(
    new URL(base + 'composer/ComposerBar.vue', import.meta.url),
    {
      '@/components/ModelControls.vue': controls,
      '@/components/AppIcon.vue': stub,
      './ComposerAttachmentMenu.vue': stub,
      './PermissionControl.vue': stub,
      './ContextRing.vue': stub,
      './SkillMenu.vue': stub,
      './ScreenshotSuggestion.vue': stub,
      './PromptQueue.vue': stub,
      '@/components/AttachmentStrip.vue': stub,
      '@/components/AttachmentPreview.vue': stub,
      '@/composables/useComposerInput': {
        useComposerInput: () => ({
          menuVisible: ref(false),
          matches: ref([]),
          activeIndex: ref(0),
        }),
      },
      '@/composables/usePopoverPosition': {
        usePopoverPosition: () => ({ anchorId: 'input', style: ref({}) }),
      },
      '@/composables/useSpeechInput': {
        useSpeechInput: () => ({ error: ref(''), listening: ref(false) }),
      },
    },
    {},
    'app',
  )
  const page = compileComponent(
    new URL(base + 'assistant/AssistantPage.vue', import.meta.url),
    {
      '../composer/ComposerBar.vue': composer,
      '../chat/TurnDuration.vue': stub,
      '../chat/MessageAttachments.vue': stub,
      './AssistantReply.vue': stub,
      './AssistantFeature.vue': stub,
      './AssistantTaskProgress.vue': stub,
      './AssistantMark.vue': stub,
      '@/components/AppIcon.vue': stub,
      '@/components/KnowledgeCitationList.vue': stub,
      '@/components/AppScrollView.vue': {
        setup:
          (_: unknown, { slots }: { slots: Slots }) =>
          () =>
            h('view', slots.default?.()),
      },
    },
    {},
    'app',
  )
  const root = node('root')
  let client!: AssistantClient
  const app = renderer().createApp({
    /** 初始化助手和知识引用操作。 */
    setup() {
      client = useAssistant(
        () => true,
        () => true,
      )

      return () =>
        h(page, {
          client,
          supported: true,
          connected: true,
          connections: [],
          compact: false,
          knowledgeChanging: false,
          tools: false,
          promptChoices: [],
          promptDisabled: false,
        })
    },
  })

  app.use(pinia).mount(root)

  t.after(() => app.unmount())

  await settle()

  client.draft.value = '第一条消息'

  await client.send()
  const first = state.turns[0]

  assert.equal(first.model.effort, 'high')

  const trigger = find(
    root,
    (item) => item.props['aria-label'] === '模型设置 · GPT-6.2-Sol · 高',
  )!

  assert.equal(trigger.props.disabled, false, '回复过程中仍能打开模型菜单')

  await (trigger.props.onClick as () => unknown)()

  await settle()
  const slider = find(root, 'slider')!

  assert.equal(slider.props.disabled, false)

  assert.equal(
    find(root, (item) => item.props.role === 'slider')?.props['aria-valuemax'],
    5,
  )

  assert.ok(find(root, (item) => item.text === 'Astra'))

  assert.ok(find(root, (item) => item.text === 'Codex'))

  rejectSave = true

  await (slider.props.onChange as (event: unknown) => unknown)({
    detail: { value: 1000 },
  })

  await settle()

  assert.equal(client.error.value, '保存失败，请重试')

  assert.equal(client.active.value.effort, 'high')

  assert.equal(saves.length, 0)

  rejectSave = false

  await (slider.props.onChange as (event: unknown) => unknown)({
    detail: { value: 1000 },
  })

  await settle()

  assert.deepEqual(saves, [{ id: model, effort: 'ultra' }])

  assert.equal(first.model.effort, 'high')

  first.reply = '已完成'

  state.revision++

  await client.refresh()

  client.draft.value = '下一条消息'

  await client.send()

  assert.deepEqual(state.turns[1].model, { id: model, effort: 'ultra' })

  const otherModel = find(
    root,
    (item) =>
      item.type === 'button' &&
      item.children.some(({ text }) => text === 'Codex'),
  )!

  await (otherModel.props.onClick as () => unknown)()

  await settle()

  assert.deepEqual(state.model, { id: codex, effort: 'high' })

  const resetModel = find(root, (item) =>
    String(item.props['aria-label']).startsWith('恢复默认'),
  )!

  await (resetModel.props.onClick as () => unknown)()

  await settle()

  assert.deepEqual(state.model, { id: '', effort: '' })

  assert.deepEqual(client.active.value, { id: model, effort: 'high' })
})

test('小R打开新会话后可以继续发任务，旧会话的迟到响应不会盖过新会话', async (t) => {
  setActivePinia(createPinia())
  const state: AssistantState = {
    model: { id: 'A', effort: '' },
    revision: 0,
    turns: [],
    reminders: [],
  }
  const firstResponse = Promise.withResolvers<void>()
  const snapshot = (session: string) =>
    structuredClone({
      ...state,
      turns: state.turns.filter((turn) => turn.session === session),
      activeSessions: assistantSessionSummaries(state.turns),
    })

  t.mock.method(
    transport,
    'request',
    async (
      action: string,
      input: AssistantRequest & { viewSession?: string; session?: string },
    ) => {
      if (action === 'assistant.models') {
        return [{ id: 'A', label: '测试模型' }]
      }

      if (action === 'assistant.state') {
        return snapshot(input.session ?? '')
      }

      assert.equal(action, 'assistant.apply')

      assert.equal(input.kind, 'send')

      if (input.text === '原任务') {
        await firstResponse.promise
      }

      state.revision++

      state.turns.push({
        id: input.requestId,
        session: input.session,
        text: input.text,
        model: state.model,
        startedAt: Date.now(),
      })

      return snapshot(input.viewSession ?? '')
    },
  )
  let client!: AssistantClient
  const app = renderer().createApp({
    /** 挂载助手以验证会话中的知识引用。 */
    setup() {
      client = useAssistant(
        () => true,
        () => true,
      )

      return () => h('view')
    },
  })

  app.mount(node('root'))

  t.after(() => app.unmount())

  await settle()
  const first = client.session.value

  client.draft.value = '原任务'
  const sending = client.send()

  client.newSession()
  const second = client.session.value

  assert.notEqual(second, first)

  await settle()

  firstResponse.resolve()

  await sending

  await settle()

  assert.deepEqual(client.state.value?.turns, [])

  assert.equal(
    client.sessions.value.find(({ id }) => id === first)?.running,
    true,
  )

  client.draft.value = '新任务'

  await client.send()

  assert.deepEqual(
    client.state.value?.turns.map(({ text }) => text),
    ['新任务'],
  )

  assert.equal(
    client.sessions.value.find(({ id }) => id === first)?.running,
    true,
  )

  client.openSession(first)

  await settle()

  assert.deepEqual(
    client.state.value?.turns.map(({ text }) => text),
    ['原任务'],
  )
})

test('小R知识库跟随草稿和会话，失败保留选择，切换电脑不带过去', async (t) => {
  setActivePinia(createPinia())
  const prefs = usePreferencesStore()

  prefs.unifiedWorkspace = true
  const state: AssistantState = {
    model: { id: 'A', effort: '' },
    knowledgeSessions: [],
    revision: 0,
    turns: [],
    reminders: [],
  }
  let fail = true
  const operations: AssistantRequest[] = []

  t.mock.method(
    transport,
    'request',
    async (action: string, input: AssistantRequest) => {
      if (action === 'assistant.models') {
        return [{ id: 'A', label: '测试模型' }]
      }

      if (action === 'assistant.apply') {
        operations.push(input)

        if (fail) {
          throw new Error('连接中断')
        }

        if (input.kind === 'send') {
          state.turns.push({
            id: input.requestId,
            session: input.session,
            text: input.text,
            model: state.model,
            startedAt: Date.now(),
            reply: '收到',
          })

          if (input.knowledgeEnabled) {
            state.knowledgeSessions = [input.session]
          }
        }

        if (input.kind === 'knowledge') {
          state.knowledgeSessions = input.enabled ? [input.session] : []
        }

        state.revision++
      }

      return structuredClone(state)
    },
  )
  let client!: AssistantClient
  const app = renderer().createApp({
    /** 挂载助手知识库测试所需状态。 */
    setup() {
      client = useAssistant(
        () => true,
        () => true,
      )

      return () => h('view')
    },
  })

  app.mount(node('root'))

  t.after(() => app.unmount())

  await settle()
  const id = client.session.value

  assert.equal(client.knowledgeEnabled.value, false)

  await client.setKnowledgeEnabled(true)

  await client.setKnowledgeEnabled(false)

  await client.setKnowledgeEnabled(true)

  assert.equal(operations.length, 0)

  client.draft.value = '项目资料'

  await client.send()

  assert.equal(client.sessionError.value, '连接中断')

  assert.equal(client.draft.value, '项目资料')

  assert.equal(client.knowledgeEnabled.value, true)

  client.session.value = 'another-session'

  assert.equal(client.sessionError.value, '')

  client.session.value = id

  assert.equal(client.sessionError.value, '连接中断')

  fail = false

  await client.send()

  assert.equal(client.draft.value, '')

  assert.equal(client.state.value?.knowledgeSessions?.[0], id)

  client.newSession()

  assert.equal(client.knowledgeEnabled.value, false)

  client.session.value = id

  assert.equal(client.knowledgeEnabled.value, true)

  prefs.activateCli('claude')

  assert.equal(client.session.value, id)

  assert.equal(client.knowledgeEnabled.value, true)

  await client.setKnowledgeEnabled(false)

  assert.equal(client.knowledgeEnabled.value, false)

  client.newSession()

  await client.setKnowledgeEnabled(true)

  prefs.agentToken = 'other-agent'

  await settle()

  assert.equal(client.knowledgeEnabled.value, false)

  assert.notEqual(client.session.value, id)
})

test('小R展开历史可立即读取会话摘要，运行状态以最新快照为准', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })

  setActivePinia(createPinia())
  const state: AssistantState = {
    model: { id: 'A', effort: '' },
    revision: 0,
    turns: [],
    reminders: [],
  }
  const stateRequests: string[] = []
  let changed!: () => void
  let failedSession = ''

  t.mock.method(
    transport,
    'subscribe',
    (listener: (event: { action: string }) => void) => {
      changed = () => listener({ action: 'assistant.changed' })

      return () => {}
    },
  )
  let historyRequests = 0
  const oldSession = {
    id: 'old-session',
    title: '旧会话',
    running: true,
    confirmationExpiresAt: 0,
    cliWorkspace: false,
  }

  t.mock.method(
    transport,
    'request',
    async (action: string, input?: { session?: string }) => {
      if (action === 'assistant.state') {
        stateRequests.push(input?.session || '')

        if (input?.session === failedSession) {
          throw new Error('读取中断')
        }

        return structuredClone(state)
      }

      if (action === 'assistant.history') {
        historyRequests++

        return [oldSession]
      }

      if (action === 'assistant.models') {
        return [{ id: 'A', label: '测试模型' }]
      }

      return structuredClone(state)
    },
  )

  let client!: AssistantClient
  const app = renderer().createApp({
    /** 挂载助手以验证初始读取和会话切换。
     * @returns 空视图。
     */
    setup() {
      client = useAssistant(
        () => true,
        () => true,
      )

      return () => h('view')
    },
  })

  app.mount(node('root'))

  t.after(() => app.unmount())

  await settle()

  assert.deepEqual(stateRequests, [client.session.value])

  assert.equal(historyRequests, 0)

  await client.loadHistory()

  assert.equal(historyRequests, 1)

  assert.deepEqual(
    client.sessions.value.map(({ id }) => id),
    ['old-session'],
  )

  assert.equal(client.sessions.value[0].running, true)

  assert.equal(client.runningSessionId.value, 'old-session')

  state.activeSessions = [
    { ...oldSession, id: 'latest-session', title: '最新会话' },
    oldSession,
  ]

  state.revision++

  client.openSession('latest-session')

  await settle()

  assert.equal(client.sessions.value[0].id, 'old-session')

  assert.equal(client.runningSessionId.value, 'latest-session')

  state.activeSessions = []

  state.revision++

  client.openSession('old-session')

  await settle()

  assert.equal(stateRequests.at(-1), 'old-session')

  assert.equal(client.sessions.value[0].running, false)

  assert.equal(client.runningSessionId.value, undefined)

  assert.equal(historyRequests, 1)

  // 正在创建的快照还未返回时收到完成通知，合并通知后只补读一次。
  const before = stateRequests.length
  const reading = client.refresh()

  state.revision++

  changed()

  changed()

  await reading

  t.mock.timers.tick(200)

  await settle()

  assert.equal(client.state.value?.revision, state.revision)

  assert.equal(stateRequests.length, before + 2)

  state.lastCompletion = {
    session: 'latest-session',
    revision: ++state.revision,
  }

  await client.refresh()

  assert.equal(client.completedSessionId.value, 'latest-session')

  failedSession = 'latest-session'

  client.openSession('latest-session', true)

  await settle()

  assert.equal(client.completedSessionId.value, 'latest-session')

  failedSession = ''

  client.openSession('latest-session', true)

  await settle()

  assert.equal(client.completedSessionId.value, undefined)

  state.lastCompletion = {
    session: 'latest-session',
    revision: ++state.revision,
  }

  await client.refresh()

  assert.equal(client.completedSessionId.value, 'latest-session')
})

test('检索提示区分失败、无结果、建索引和部分命中', () => {
  assert.equal(knowledgeActivityLabel(), '')

  assert.match(
    knowledgeActivityLabel({ stage: 'searching' }),
    new RegExp('正在检索'),
  )

  assert.match(
    knowledgeActivityLabel({ stage: 'empty' }),
    new RegExp('未检索到'),
  )

  assert.match(
    knowledgeActivityLabel({ stage: 'failed' }),
    new RegExp('继续普通问答'),
  )

  assert.match(
    knowledgeActivityLabel({ stage: 'indexing' }),
    new RegExp('建立索引'),
  )

  assert.match(
    knowledgeActivityLabel({ stage: 'found', partial: true }, 2),
    new RegExp('2 段资料.*部分'),
  )
})
