import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { h, nextTick, reactive, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  useAssistant,
  type AssistantClient,
} from '../src/pages/workspace/components/assistant/useAssistant'
import { useAssistantWorkspace } from '../src/pages/workspace/components/assistant/useAssistantWorkspace'
import { transport } from '../src/services/transport'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { AssistantState, AssistantTurn } from '@coder/protocol/assistant'

test('连续切换小R显示不重读已同步状态，高频通知限频补读且保持最新修订', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })

  setActivePinia(createPinia())
  const visible = ref(true)
  const online = ref(true)
  const state: AssistantState = {
    model: { id: 'test', effort: '' },
    revision: 1,
    turns: [],
    reminders: [],
  }
  let reads = 0
  let catalogs = 0
  let push!: (event: { action: string }) => void

  t.mock.method(transport, 'subscribe', (listener) => {
    push = listener

    return () => {}
  })

  t.mock.method(transport, 'request', async (action: string) => {
    if (action === 'assistant.models') {
      catalogs++

      return [{ id: 'test', label: '测试' }]
    }

    reads++

    return structuredClone(state)
  })
  let client!: AssistantClient
  const app = renderer().createApp({
    setup: () => {
      client = useAssistant(
        () => online.value,
        () => visible.value,
      )

      return () => h('view')
    },
  })

  app.mount(node('root'))

  t.after(() => app.unmount())

  await settle()

  for (let i = 0; i < 5; i++) {
    visible.value = false

    await nextTick()

    visible.value = true

    await nextTick()
  }

  assert.equal(reads, 1)

  assert.equal(catalogs, 1)

  for (let batch = 0; batch < 3; batch++) {
    for (let i = 0; i < 50; i++) {
      state.revision++

      push({ action: 'assistant.changed' })
    }

    assert.equal(reads, batch + 1)

    t.mock.timers.tick(200)

    await settle()

    assert.equal(reads, batch + 2)

    assert.equal(client.state.value?.revision, state.revision)
  }

  push({ action: 'assistant.changed' })

  online.value = false

  t.mock.timers.tick(1000)

  await settle()

  assert.equal(reads, 4)

  online.value = true

  await settle()

  assert.equal(reads, 5)

  assert.equal(client.state.value?.revision, state.revision)

  t.mock.timers.tick(201)

  push({ action: 'transport.resumed' })

  await settle()

  assert.equal(reads, 6)
})

test('小R在 CLI 启动完成后自动补读模型，合并初始化期间收到的通知', async (t) => {
  setActivePinia(createPinia())
  const visible = ref(true)
  const initialCatalog = Promise.withResolvers<unknown>()
  const model = { id: 'cli:codex:test', label: '测试模型' }
  let reads = 0
  let push!: (action: string, payload?: unknown) => void

  t.mock.method(transport, 'subscribe', (listener) => {
    push = (action, payload) =>
      listener({ version: 1, type: 'event', action, payload })

    return () => {}
  })

  t.mock.method(transport, 'request', async (action: string) => {
    if (action === 'assistant.models') {
      reads++

      return reads === 1 ? initialCatalog.promise : [model]
    }

    return { model: { id: model.id, effort: '' }, revision: 1, turns: [] }
  })
  let client!: AssistantClient
  const app = renderer().createApp({
    setup: () => {
      client = useAssistant(
        () => true,
        () => visible.value,
      )

      return () => h('view')
    },
  })

  app.mount(node('root'))

  t.after(() => app.unmount())

  assert.equal(reads, 1)

  visible.value = false

  push('device.online')

  push('device.online')

  assert.equal(reads, 1)

  initialCatalog.resolve([])

  await settle()

  assert.equal(reads, 2)

  assert.deepEqual(client.models.value, [model])

  assert.equal(client.modelCatalogError.value, '')

  visible.value = true

  await nextTick()

  assert.equal(reads, 2)

  push('api.connections.changed')

  push('device.online', { updatedProvider: 'api-fixture' })

  await settle()

  assert.equal(reads, 3, '接入配置变更只刷新一次')
})

test('App 缺少 Array.at 与 Intl 时，小R有任务进展仍能初始化监听并显示最新记录', async (t) => {
  setActivePinia(createPinia())
  const at = Object.getOwnPropertyDescriptor(Array.prototype, 'at')!
  const intl = Object.getOwnPropertyDescriptor(globalThis, 'Intl')!

  Object.defineProperty(Array.prototype, 'at', { ...at, value: undefined })

  Object.defineProperty(globalThis, 'Intl', { ...intl, value: undefined })

  t.after(() => {
    Object.defineProperty(Array.prototype, 'at', at)

    Object.defineProperty(globalThis, 'Intl', intl)
  })
  const progress = [
    { at: new Date(2026, 11, 19, 6, 53).getTime(), text: '正在执行电脑任务' },
  ]
  const turn = {
    id: 'task',
    session: 'session',
    text: '处理项目',
    startedAt: 1,
    model: { id: 'test', effort: '' },
    feature: {
      status: 'running',
      call: { id: 'project.task', args: {} },
      task: { progress },
    },
  } as AssistantTurn
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/assistant/AssistantTaskProgress.vue',
      import.meta.url,
    ),
    {
      '@/components/AppScrollView.vue': {
        setup:
          (
            _props: unknown,
            { slots }: { slots: { default?: () => unknown } },
          ) =>
          () =>
            h('view', slots.default?.()),
      },
      '@coder/mixed-answer/vue/progress-steps': {
        default: {
          props: ['items'],
          setup: (props: { items: { text: string; time: string }[] }) => () =>
            h(
              'text',
              props.items.map((item) => item.time + ' ' + item.text).join('\n'),
            ),
        },
      },
      './MessageContent.vue': { render: () => null },
      '../chat/MessageContent.vue': { render: () => null },
      '../chat/MixedMessageActions.vue': { render: () => null },
    },
    {},
    'app',
  )
  const client = {
    owner: ref(0),
    session: ref('session'),
    saving: ref(false),
    featureContext: ref(),
    state: ref({ turns: [turn] }),
    setSessionError: () => {},
  }
  const workspace = {
    connected: ref(true),
    projects: reactive({ currentProjectId: 'project' }),
    threads: reactive({ current: null }),
    models: ref([]),
  }
  const root = node('root')
  const app = renderer().createApp({
    setup: () => {
      useAssistantWorkspace(
        client as unknown as AssistantClient,
        workspace as unknown as Parameters<typeof useAssistantWorkspace>[1],
        () => true,
        () => {},
      )

      return () => h(component, { turn })
    },
  })
  const errors: unknown[] = []

  app.config.errorHandler = (error) => errors.push(error)

  app.mount(root)

  t.after(() => app.unmount())

  await settle()

  assert.deepEqual(errors, [])

  assert.ok(
    find(root, (item) =>
      item.text.includes('2026/12/19 06:53 正在执行电脑任务'),
    ),
  )
})
