import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, h, nextTick, ref, type Slots } from 'vue'
import { createPinia } from 'pinia'
import {
  assistantTurnTiming,
  formatTurnDuration,
  turnDuration,
} from '../src/services/turnDuration'
import { useTurnDuration } from '../src/composables/useTurnDuration'
import { applicationVisible } from '../src/services/platform'
import type { RemoteTurn } from '../src/types/protocol'
import type { AssistantState } from '@coder/protocol/assistant'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('耗时按秒展示，CLI 最终耗时优先，历史缺失或无效时间不伪造结果', () => {
  const turn: RemoteTurn = {
    id: 'turn',
    status: 'completed',
    items: [],
    startedAt: 1000,
    completedAt: 200000,
    durationMs: 188450,
  }

  assert.equal(formatTurnDuration(turnDuration(turn, 999999)!), '3分钟8秒')

  assert.equal(formatTurnDuration(59000), '59秒')

  assert.equal(formatTurnDuration(60000), '1分钟0秒')

  assert.equal(formatTurnDuration(3601000), '60分钟1秒')

  assert.equal(formatTurnDuration(0), '0秒')

  assert.equal(formatTurnDuration(NaN), '--')

  assert.equal(turnDuration({ ...turn, durationMs: 0 }, 999999), 0)

  assert.equal(turnDuration({ ...turn, durationMs: undefined }, 999999), 199000)

  assert.equal(turnDuration({ ...turn, status: 'inProgress' }, 3000), 2000)

  assert.equal(turnDuration({ ...turn, status: 'inProgress' }, 500), 0)

  assert.equal(
    turnDuration(
      { ...turn, startedAt: undefined, durationMs: undefined },
      3000,
    ),
    null,
  )

  assert.equal(
    turnDuration(
      { ...turn, completedAt: undefined, durationMs: undefined },
      3000,
    ),
    null,
  )

  assert.equal(
    turnDuration({ ...turn, startedAt: NaN, durationMs: undefined }, 3000),
    null,
  )
})

test('执行中每秒更新，后台暂停并在恢复时补齐，完成及卸载后停止更新', async (context) => {
  const start = 1700000000000

  context.mock.timers.enable({
    apis: ['Date', 'setInterval'],
    now: start + 188000,
  })
  const turn = ref<RemoteTurn>({
    id: 'turn',
    status: 'inProgress',
    startedAt: start,
    items: [],
  })
  const scope = effectScope()

  context.after(() => {
    scope.stop()

    applicationVisible.value = true
  })
  const clock = scope.run(() => useTurnDuration(() => turn.value))!

  assert.equal(clock.label.value, '已处理 3分钟8秒')

  context.mock.timers.tick(1000)

  await nextTick()

  assert.equal(clock.label.value, '已处理 3分钟9秒')

  applicationVisible.value = false

  await nextTick()

  context.mock.timers.tick(30000)

  assert.equal(clock.label.value, '已处理 3分钟9秒')

  applicationVisible.value = true

  await nextTick()

  assert.equal(clock.label.value, '已处理 3分钟39秒')

  turn.value.status = 'completed'

  turn.value.durationMs = 218400

  await nextTick()

  context.mock.timers.tick(20000)

  assert.equal(clock.label.value, '已处理 3分钟38秒')

  turn.value.status = 'inProgress'

  await nextTick()

  scope.stop()
  const stoppedLabel = clock.label.value

  context.mock.timers.tick(5000)

  assert.equal(clock.label.value, stoppedLabel)
})

test('小R从思考到项目执行持续累计，等待确认、审批和失败暂停时停止增长', async (t) => {
  const start = 1700000000000

  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: start })
  const model = { id: '', effort: '' }
  const state = ref<AssistantState>({
    revision: 1,
    model,
    reminders: [],
    turns: [
      {
        id: 'request',
        session: 'session',
        text: '检查项目',
        model,
        startedAt: start,
      },
    ],
  })
  const duration = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/TurnDuration.vue',
      import.meta.url,
    ),
  )
  const stub = { render: () => null }
  const page = compileComponent(
    new URL(
      '../src/pages/workspace/components/assistant/AssistantPage.vue',
      import.meta.url,
    ),
    {
      '../chat/TurnDuration.vue': duration,
      '../composer/ComposerBar.vue': stub,
      '@/components/AppIcon.vue': stub,
      '@/components/AppScrollView.vue': {
        setup:
          (_: unknown, { slots }: { slots: Slots }) =>
          () =>
            h('view', slots.default?.()),
      },
      './AssistantReply.vue': stub,
      './AssistantFeature.vue': stub,
      './AssistantTaskProgress.vue': stub,
      '@/components/KnowledgeCitationList.vue': stub,
      './AssistantMark.vue': stub,
      '../chat/MessageAttachments.vue': stub,
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(page, {
        supported: true,
        connected: true,
        connections: [],
        compact: false,
        knowledgeChanging: false,
        tools: false,
        promptChoices: [],
        promptDisabled: false,
        client: {
          owner: ref(0),
          context: ref(null),
          compacting: ref(false),
          state,
          uploading: ref(false),
          saving: ref(false),
          session: ref('session'),
          displayName: ref('小R'),
          sessionError: ref(''),
          error: ref(''),
          pickerModels: ref([]),
          active: ref(model),
          fallback: ref(model),
          attachments: {
            files: ref([]),
            error: ref(''),
            uploading: ref(false),
            picking: ref(false),
          },
        },
      }),
  })

  app.use(createPinia()).mount(root)

  t.after(() => app.unmount())

  const turn = state.value.turns[0]
  const expectElapsed = async (seconds: number, advanceMs = 0) => {
    await nextTick()

    t.mock.timers.tick(advanceMs)

    await nextTick()

    assert.ok(find(root, (element) => element.text === `已处理 ${seconds}秒`))
  }

  await expectElapsed(0)

  await expectElapsed(9, 9000)

  turn.completedAt = Date.now()

  turn.reply = '请确认项目任务。'

  turn.feature = { call: { id: 'project.task', args: {} }, status: 'pending' }

  await expectElapsed(9, 4000)

  turn.feature.status = 'running'

  turn.reply = '项目正在运行。'

  turn.feature.task = { timing: { startedAt: Date.now(), elapsedMs: 0 } }

  await expectElapsed(12, 3000)

  turn.feature.task.timing = { elapsedMs: 3000 }

  turn.feature.task.block = 'approval'

  await expectElapsed(12, 10000)

  delete turn.feature.task.block

  turn.feature.task.timing = { startedAt: Date.now(), elapsedMs: 3000 }

  await expectElapsed(14, 2000)

  turn.feature.status = 'failed'

  turn.feature.task.timing = { elapsedMs: 5000 }

  await expectElapsed(14, 6000)

  turn.feature.status = 'running'

  turn.feature.task.timing = { startedAt: Date.now(), elapsedMs: 5000 }

  await expectElapsed(17, 3000)

  turn.feature.status = 'completed'

  turn.feature.task.timing = { elapsedMs: 8000 }

  await expectElapsed(17, 8000)
})

test('旧版代理没有项目计时字段时，运行中使用最早的进展记录', () => {
  const start = 1700000000000
  const now = start + 70000
  const timing = assistantTurnTiming({
    id: 'request',
    session: 'session',
    model: { id: '', effort: '' },
    text: '检查项目',
    startedAt: start,
    completedAt: start + 9000,
    reply: '项目正在运行。',
    feature: {
      call: { id: 'project.task', args: {} },
      status: 'running',
      task: {
        progress: [
          { at: start + 60000, text: '开始执行' },
          { at: start + 65000, text: '开始验证' },
        ],
      },
    },
  })

  assert.equal(turnDuration(timing, now), 19000)
})
