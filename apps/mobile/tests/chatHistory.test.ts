import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref, type Slots } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useThreadStore } from '../src/store/thread'
import { transport } from '../src/services/transport'
import { conversationHistoryLimit } from '../src/services/conversationHistory'
import type { RemoteConversation } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const userAgent of [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  'Mozilla/5.0 (Linux; Android 14) Mobile',
  '',
]) {
  test(
    'APP 与 PC 使用相同历史范围：' + (userAgent || '原生环境无 UA'),
    async (context) => {
      const originalNavigator = Object.getOwnPropertyDescriptor(
        globalThis,
        'navigator',
      )

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          userAgent,
          maxTouchPoints: 0,
        },
      })

      context.after(() => {
        if (originalNavigator) {
          Object.defineProperty(globalThis, 'navigator', originalNavigator)
        } else {
          Reflect.deleteProperty(globalThis, 'navigator')
        }
      })

      setActivePinia(createPinia())
      const store = useThreadStore()
      const requests: { action: string; historyLimit: unknown }[] = []

      context.mock.method(transport, 'request', async (action, payload) => {
        requests.push({
          action,
          historyLimit: (payload as { historyLimit?: unknown }).historyLimit,
        })

        return {
          thread: {
            ...conversation('thread', 100),
            archived: action === 'thread.archiveRead',
          },
          activeTurnId: '',
          approvals: [],
        }
      })

      assert.equal(await store.open('project', 'thread'), true)

      assert.equal(store.current?.turns.length, 80)

      assert.equal(store.current?.turns[0].id, 'turn-20')

      await store.refresh(false)

      assert.equal(store.current?.turns.length, 80)

      assert.deepEqual(
        requests.map((request) => request.historyLimit),
        [80, 80],
      )

      assert.equal(await store.open('project', 'thread', true), true)

      assert.equal(store.current?.turns.length, 100)

      assert.equal(requests.at(-1)?.historyLimit, 'all')

      await store.refresh(false)

      assert.equal(store.current?.turns.length, 100)

      assert.deepEqual(requests, [
        { action: 'thread.resume', historyLimit: 80 },
        { action: 'thread.read', historyLimit: 80 },
        { action: 'thread.archiveRead', historyLimit: 'all' },
        { action: 'thread.archiveRead', historyLimit: 'all' },
      ])

      assert.equal(conversationHistoryLimit(), 80)

      assert.equal(conversationHistoryLimit(true), 'all')
    },
  )
}

/** 构造完整正文历史，验证当前的一次读取方案。
 * @param id 会话标识。
 * @param count 历史轮次数量。
 */
function conversation(id = 'thread', count = 100): RemoteConversation {
  return {
    id,
    projectId: 'project',
    name: '测试会话',
    updatedAt: 1,
    turns: Array.from({ length: count }, (_, index) => ({
      id: 'turn-' + index,
      status: 'completed',
      items: [
        { id: 'user-' + index, type: 'userMessage', text: '用户输入 ' + index },
        {
          id: 'reply-' + index,
          type: 'agentMessage',
          text: '完整正文 ' + index,
        },
      ],
    })),
  }
}

test('会话恢复获取与 PC 相同的八十轮完整正文，保留活动任务与附件', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()
  const thread = conversation()
  const latest = thread.turns[thread.turns.length - 1]

  latest.status = 'inProgress'

  latest.items[0].attachments = [
    {
      id: 'image',
      name: '截图.png',
      mime: 'image/png',
      size: 3,
      kind: 'image',
    },
  ]
  const request = context.mock.method(transport, 'request', async () => ({
    thread,
    activeTurnId: latest.id,
    approvals: [],
  }))

  await store.open('project', 'thread')

  assert.equal(request.mock.callCount(), 1)

  assert.equal(request.mock.calls[0].arguments[0], 'thread.resume')

  assert.equal(store.current!.turns.length, 80)

  assert.equal(store.current!.turns[0].id, 'turn-20')

  assert.equal(store.current!.turns.at(-1)?.id, 'turn-99')

  assert.ok(
    store.current!.turns.every((turn) =>
      turn.items[1].text.startsWith('完整正文'),
    ),
  )

  assert.equal(
    store.current!.turns.at(-1)?.items[0].attachments?.[0].id,
    'image',
  )

  assert.equal(store.activeTurnId, 'turn-99')

  assert.equal(store.busy, true)

  assert.equal(store.opening, false)
})

test('H5 内容尺寸改变后更新底部状态，观察过程不自动滚动且卸载时停止观察', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let resized: () => void = () => {}
  let disconnected = false
  const following: boolean[] = []
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/ChatScroll.vue',
      import.meta.url,
    ),
    {},
    {
      ResizeObserver: class {
        /** 保存测试中的尺寸变化回调。
         * @param callback 内容或视口变化时执行的测量调度。
         */
        constructor(callback: () => void) {
          resized = callback
        }

        /** 测试节点由内存渲染器提供，无需注册真实 DOM。 */
        observe() {}

        /** 记录组件卸载后的观察清理。 */
        disconnect() {
          disconnected = true
        }
      },
    },
    'h5',
  )
  const root = node('root')
  const app = renderer((type) =>
    Object.assign(node(type), {
      scrollTop: 0,
      scrollHeight: 500,
      clientHeight: 500,
    }),
  ).createApp(component, {
    rows: [{ key: 'reply' }],
    onFollowing: (value: boolean) => following.push(value),
  })

  app.mount(root)

  try {
    await new Promise<void>((resolve) => setImmediate(resolve))
    const viewport = find(
      root,
      (element) => element.props.class === 'chat-viewport',
    )! as ReturnType<typeof node> & {
      scrollTop: number
      scrollHeight: number
      clientHeight: number
    }

    viewport.scrollTop = 0

    viewport.scrollHeight = 900

    resized()

    context.mock.timers.tick(50)

    assert.equal(following.at(-1), false)

    assert.equal(viewport.scrollTop, 0)

    viewport.clientHeight = 900

    resized()

    context.mock.timers.tick(50)

    assert.equal(following.at(-1), true)

    assert.equal(viewport.scrollTop, 0)
  } finally {
    app.unmount()
  }

  assert.equal(disconnected, true)
})

test('恢复失败保留已显示内容并允许重试，切换后的迟到响应不改写新会话', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()

  store.current = conversation('previous', 1)
  const request = context.mock.method(transport, 'request', async () => {
    throw new Error('连接中断')
  })

  await store.open('project', 'thread')

  assert.equal(store.current.id, 'previous')

  assert.equal(store.error, '连接中断')

  assert.equal(store.opening, false)

  request.mock.mockImplementation(async () => ({
    thread: conversation('thread', 2),
    activeTurnId: '',
    approvals: [],
  }))

  await store.open('project', 'thread')

  assert.equal(store.current.id, 'thread')

  assert.equal(store.current.turns.length, 2)

  assert.equal(store.current.turns[0].id, 'turn-0')

  assert.equal(store.current.turns[1].id, 'turn-1')
  let finish!: (result: unknown) => void

  request.mock.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const pending = store.open('project', 'late')

  store.reset()

  store.current = conversation('other', 1)

  finish({ thread: conversation('late', 1), activeTurnId: '', approvals: [] })

  await pending

  assert.equal(store.current.id, 'other')

  assert.equal(store.current.turns[0].items[1].text, '完整正文 0')
})

test('App 首次加载定位底部一次，追加内容不自动滚动，手动定位和取消可用', async () => {
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/ChatScroll.vue',
      import.meta.url,
    ),
    {},
    {},
    'app',
  )
  const rows = ref([{ key: 'initial' }])
  const list = ref<{
    scrollToBottom: () => Promise<void>
    scrollToKey: (key: string) => Promise<void>
  } | null>(null)
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        rows: rows.value,
        ref: list,
      }),
  })

  app.mount(root)

  try {
    await new Promise<void>((resolve) => setImmediate(resolve))

    const scroll = find(root, 'scroll-view')!

    assert.ok(String(scroll.props['scroll-into-view']).endsWith('-tail'))

    ;(scroll.props.onTouchstart as () => void)()

    await nextTick()

    assert.equal(scroll.props['scroll-into-view'], '')

    rows.value.push({ key: 'queued-input' })

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(scroll.props['scroll-into-view'], '')

    await list.value!.scrollToBottom()

    await nextTick()

    assert.ok(String(scroll.props['scroll-into-view']).endsWith('-tail'))

    ;(scroll.props.onTouchstart as () => void)()

    await nextTick()

    assert.equal(scroll.props['scroll-into-view'], '')

    await list.value!.scrollToKey('queued-input')

    await nextTick()

    assert.ok(String(scroll.props['scroll-into-view']).endsWith('-row-1'))

    ;(scroll.props.onTouchstart as () => void)()

    await nextTick()

    assert.equal(scroll.props['scroll-into-view'], '')

    rows.value.push({ key: 'reply' })

    await nextTick()

    assert.equal(find(root, 'scroll-view'), scroll)

    assert.equal(scroll.props['scroll-into-view'], '')
  } finally {
    app.unmount()
  }
})

test('真实会话视图展示全部已读取正文，目录定位不请求分页，追加回复不丢历史', async () => {
  const thread = ref(conversation('thread', 21))
  const opening = ref(true)
  const stream = ref<{ scrollToBottom: () => void } | null>(null)
  let rows: { kind: string; turnId?: string; key: string }[] = []
  let select!: (turnId: string, itemId: string) => void
  let bottom = 0
  const positions: string[] = []
  const stub = { render: () => null }
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/ChatStream.vue',
      import.meta.url,
    ),
    {
      './ChatScroll.vue': {
        props: ['rows'],
        setup: (
          props: { rows: typeof rows },
          { expose }: { expose: (value: unknown) => void },
        ) => {
          expose({
            scrollToKey: (key: string) => positions.push(key),
            scrollToBottom: () => bottom++,
          })

          return () => {
            rows = props.rows

            return h('view')
          }
        },
      },
      './MessageNavigator.vue': {
        setup: (
          _props: unknown,
          { attrs }: { attrs: Record<string, unknown> },
        ) => {
          select = attrs.onSelect as typeof select

          return () => null
        },
      },
      './MessageContent.vue': stub,
      './ActivityGroup.vue': stub,
      './TurnDuration.vue': stub,
      './FileChangesSummary.vue': stub,
      '../../../../components/AppIcon.vue': stub,
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ref: stream,
        thread: thread.value,
        busy: false,
        opening: opening.value,
        diff: '',
        revision: 0,
      }),
  })

  app.mount(root)

  try {
    assert.ok(find(root, (element) => element.text === '正在恢复会话…'))

    opening.value = false

    await nextTick()

    assert.equal(rows.filter((row) => row.kind === 'item').length, 42)

    select('turn-8', 'user-8')

    await nextTick()

    assert.deepEqual(positions, [JSON.stringify(['item', 'turn-8', 'user-8'])])

    const jump = find(
      root,
      (element) => String(element.props.class).split(' ').includes('jump-latest'),
    )!

    assert.equal(jump.props.disabled, false)

    thread.value.turns[20].items.push({
      id: 'new',
      type: 'agentMessage',
      text: '追加回复',
    })

    await nextTick()

    assert.equal(rows.filter((row) => row.kind === 'item').length, 43)

    assert.equal(jump.props.disabled, false)

    ;(jump.props.onClick as () => void)()

    await nextTick()

    assert.equal(bottom, 1)

    assert.equal(jump.props.disabled, true)

    thread.value.turns[20].items[1].text += '\n继续实时输出'

    await nextTick()

    assert.equal(bottom, 1)

    thread.value.turns[20].items.push({
      id: 'queued-steer',
      type: 'userMessage',
      text: '自动发送的引导',
    })

    await nextTick()

    assert.equal(jump.props.disabled, false)

    assert.equal(bottom, 1)

    thread.value.turns.push({
      id: 'auto-queued-turn',
      status: 'inProgress',
      items: [
        { id: 'queued-input', type: 'userMessage', text: '下一条排队要求' },
      ],
    })

    await nextTick()

    assert.equal(jump.props.disabled, false)

    assert.equal(bottom, 1)

    assert.deepEqual(positions, [JSON.stringify(['item', 'turn-8', 'user-8'])])

    stream.value?.scrollToBottom()

    await nextTick()

    assert.equal(bottom, 2)

    thread.value.turns[21].items.push({
      id: 'new-response',
      type: 'agentMessage',
      text: '手动提交后的持续输出',
    })

    await nextTick()

    assert.equal(bottom, 2)
  } finally {
    app.unmount()
  }
})

test('Codex 流式正文在历史同步和消息替换后持续完整渲染，无需等待回答结束', async (context) => {
  setActivePinia(createPinia())
  const store = useThreadStore()
  const mixedAnswerEnabled = ref(true)
  const localProvider = 'api-11111111111111111111111111111111'
  const remoteProvider = 'api-22222222222222222222222222222222'

  store.current = conversation('thread', 1)

  store.current.turns[0].status = 'inProgress'

  store.current.turns[0].items[1].text = ''

  const snapshot = JSON.parse(JSON.stringify(store.current))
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
          (props: { rows: { key: string }[] }, { slots }: { slots: Slots }) =>
          () =>
            h(
              'view',
              props.rows.map((row) =>
                h('view', { key: row.key }, slots.default?.({ row })),
              ),
            ),
      },
      './MessageContent.vue': {
        props: ['item', 'presentation'],
        setup:
          (props: { item: { text: string }; presentation?: unknown }) => () =>
            h('reply', { presentation: props.presentation }, props.item.text),
      },
      './MessageNavigator.vue': stub,
      './ActivityGroup.vue': stub,
      './TurnDuration.vue': stub,
      './FileChangesSummary.vue': stub,
      '../../../../components/AppIcon.vue': stub,
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        thread: store.current,
        busy: store.busy,
        opening: false,
        diff: '',
        revision: store.contentRevision,
        mixedAnswerEnabled: mixedAnswerEnabled.value,
        connections: [
          { id: localProvider, name: '本机模型', kind: 'local', type: 'codex' },
          { id: remoteProvider, name: 'Claude API', type: 'claude' },
        ],
      }),
  })

  app.mount(root)

  context.after(() => {
    app.unmount()
  })

  context.mock.method(transport, 'request', async () => ({
    thread: snapshot,
    activeTurnId: 'turn-0',
    approvals: [],
  }))

  for (const delta of [
    '插件就是一个功能模块。\n\n',
    '**例子：**',
    '任务结束后运行测试。',
  ]) {
    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.delta',
      payload: {
        threadId: 'thread',
        turnId: 'turn-0',
        itemId: 'reply-0',
        delta,
      },
    })

    await store.refresh()

    await nextTick()

    const reply = find(
      root,
      (element) =>
        element.type === 'reply' && element.text.startsWith('插件就是'),
    )

    assert.equal(reply?.text, store.current!.turns[0].items[1].text)

    assert.ok(reply?.text.endsWith(delta))

    assert.equal(store.current!.turns[0].status, 'inProgress')
  }

  assert.equal(
    store.current!.turns[0].items[1].text,
    '插件就是一个功能模块。\n\n**例子：**任务结束后运行测试。',
  )

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: {
      threadId: 'thread',
      turnId: 'turn-0',
      turn: {
        id: 'turn-0',
        status: 'completed',
        items: [
          {
            id: 'reply-0',
            type: 'agentMessage',
            text: '```coder-mixed-v1\n{"type":"table","headers":["指标","同比"],"rows":[["销量","5%"]]}\n```',
          },
        ],
      },
    },
  })

  await nextTick()

  const mixed = find(
    root,
    (entry) => entry.type === 'reply' && Boolean(entry.props.presentation),
  )

  assert.match(mixed?.text ?? '', new RegExp('\\| 销量 \\| 5% \\|'))

  assert.deepEqual(JSON.parse(JSON.stringify(mixed?.props.presentation)), {
    version: 1,
    lead: null,
    sections: [
      {
        heading: null,
        blocks: [
          {
            type: 'table',
            headers: ['指标', '同比'],
            rows: [['销量', '5%']],
            citations: [],
          },
        ],
      },
    ],
  })

  const unmarked = '```\n{"type":"summary","items":[{"label":"城市","value":"沈阳"}]}\n```'

  store.current!.turns = [{
    id: 'local-turn',
    status: 'inProgress',
    execution: { provider: localProvider, model: 'qwen3.5:9b' },
    items: [{ id: 'local-reply', type: 'agentMessage', text: unmarked }],
  }]

  await nextTick()

  assert.ok(find(root, (entry) => entry.type === 'reply' && entry.text === unmarked && !entry.props.presentation))

  store.current!.turns[0].status = 'completed'

  await nextTick()

  assert.ok(find(root, (entry) => entry.type === 'reply' && entry.text.includes('城市') && Boolean(entry.props.presentation)))

  const original = find(root, (entry) => entry.type === 'button' && entry.text.trim() === '查看原文')

  assert.ok(original)

  ;(original.props.onClick as () => void)()

  await nextTick()

  assert.ok(find(root, (entry) => entry.type === 'reply' && entry.text === unmarked && !entry.props.presentation))

  mixedAnswerEnabled.value = false

  await nextTick()

  assert.equal(find(root, (entry) => entry.type === 'reply' && Boolean(entry.props.presentation)), undefined)

  mixedAnswerEnabled.value = true

  for (const provider of ['codex', 'claude', remoteProvider] as const) {
    store.current!.turns[0].execution = { provider }

    await nextTick()

    assert.ok(
      find(
        root,
        (entry) =>
          entry.type === 'reply' &&
          entry.text === unmarked &&
          !entry.props.presentation,
      ),
    )
  }

  for (const provider of ['claude', remoteProvider] as const) {
    const turn = store.current!.turns[0]

    turn.execution = { provider }

    turn.items[0].text = unmarked.replace('```\n', '```coder-mixed-v1\n')

    await nextTick()

    assert.ok(
      find(
        root,
        (entry) =>
          entry.type === 'reply' &&
          entry.text.includes('沈阳') &&
          Boolean(entry.props.presentation),
      ),
      provider,
    )
  }
})

for (const singleScreen of [false, true]) {
  test(`App ${singleScreen ? '全能模式停在底部时跟随，翻历史后保持位置' : '基础模式输出变高时只更新底部状态'}`, async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })
    let bodyHeight = 500
    const following: boolean[] = []
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/chat/ChatScroll.vue',
        import.meta.url,
      ),
      {},
      {
        uni: {
          createSelectorQuery: () => {
            const query = {
              in: () => query,
              select: () => query,
              boundingClientRect: () => query,
              exec: (callback: (results: unknown[]) => void) =>
                callback([
                  { top: 0, height: 500 },
                  { height: bodyHeight },
                ]),
            }

            return query
          },
        },
      },
      'app',
    )
    const revision = ref(0)
    const rows = [{ key: 'streaming-reply' }]
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          rows,
          singleScreen,
          revision: revision.value,
          onFollowing: (value: boolean) => following.push(value),
        }),
    })

    app.mount(root)

    try {
      await new Promise<void>((resolve) => setImmediate(resolve))
      const scroll = find(root, 'scroll-view')!
      const initialTop = scroll.props['scroll-top']

      assert.equal(following.at(-1), true)

      bodyHeight = 900

      revision.value++

      await nextTick()

      context.mock.timers.tick(50)

      await nextTick()

      assert.equal(following.at(-1), false)

      assert.equal(scroll.props['scroll-top'], singleScreen ? 400 : initialTop)

      assert.equal(scroll.props['scroll-into-view'], '')

      if (singleScreen) {
        const onScroll = scroll.props.onScroll as (event: {
          detail: { scrollTop: number; scrollHeight: number }
        }) => void

        onScroll({ detail: { scrollTop: 400, scrollHeight: 900 } })

        assert.equal(following.at(-1), true)

        onScroll({ detail: { scrollTop: 300, scrollHeight: 900 } })

        assert.equal(following.at(-1), false)

        bodyHeight = 950

        revision.value++

        await nextTick()

        context.mock.timers.tick(50)

        await nextTick()

        assert.equal(following.at(-1), false)

        assert.equal(scroll.props['scroll-top'], 400)

        return
      }

      bodyHeight = 550

      revision.value++

      await nextTick()

      context.mock.timers.tick(50)

      assert.equal(following.at(-1), !singleScreen)
    } finally {
      app.unmount()
    }
  })
}
