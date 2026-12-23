import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref, renderSlot, type SetupContext } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import { useThreadStore } from '../src/store/thread'
import { transport } from '../src/services/transport'
import type {
  RemoteConversation,
  RemoteInputRequest,
} from '../src/types/protocol'
import {
  messageChoices,
  messageQuestionGroup,
  parseMessageChoice,
} from '../src/services/messageChoices'

const removalQuestionText =
  '删除左侧项目时，是否只从项目列表移除，保留电脑上的文件和历史会话？\n\n- 只移除列表项，保留文件和会话（推荐）\n- 同时删除电脑上的实际目录'

const grammarExplanation =
  '**Do you cook at home?**\n**你平时在家做饭吗？**\n\n1. **Do** 帮助构成一般现在时的问句。\n2. **you** 是“你”，**cook** 是“做饭”。\n3. **at home** 是“在家”，用来说明做饭的地点。\n\n把 **Do** 放在 **You cook at home** 前面，就变成了一个可以用 yes 或 no 回答的问题。'

test('截图中的“是否”提问必须识别为可操作选项', () => {
  assert.deepEqual(messageChoices(removalQuestionText), [
    '只移除列表项，保留文件和会话（推荐）',
    '同时删除电脑上的实际目录',
  ])
})

test('例句、引用和用于讲解的问句保留为普通正文', () => {
  for (const text of [
    grammarExplanation,
    '为什么这里要用 Do？\n\n- 构成疑问句\n- 保持动词原形',
    'How do you choose the right tense?\n\n- Check the time\n- Check the context',
    'Answer: There are two parts.\n\n- The subject\n- The verb',
    '示例 “是否继续？”\n\n- 肯定答复\n- 否定答复',
    '`Which option should I choose?`\n\n- 疑问词\n- 情态动词',
  ]) {
    assert.equal(parseMessageChoice(text), null)
  }

  assert.deepEqual(
    messageChoices('Which environment should I use?\n- Staging\n- Local'),
    ['Staging', 'Local'],
  )

  assert.deepEqual(
    messageChoices(
      '你希望用“测试环境”还是“本地环境”？\n- 测试环境\n- 本地环境',
    ),
    ['测试环境', '本地环境'],
  )
})

test('提问识别兼容不同空行、CRLF、编号和加粗，保留前后说明并排除代码及链接选项', () => {
  const text =
    '先说明操作范围。\r\n\r\n是否继续？\r\n1. **仅移除列表项**\r\n\r\n2. 保留现状\r\n\r\n可随时重新添加。'

  assert.deepEqual(parseMessageChoice(text), {
    question: '是否继续？',
    options: ['仅移除列表项', '保留现状'],
    before: '先说明操作范围。',
    after: '可随时重新添加。',
  })

  assert.deepEqual(messageChoices('Should I proceed?\n- Yes\n- No'), [
    'Yes',
    'No',
  ])

  assert.deepEqual(
    messageChoices('请选择一种方式：\n- 移除列表项\n- 保留现状'),
    ['移除列表项', '保留现状'],
  )

  assert.deepEqual(messageChoices('是否继续？\n- `删除目录`\n- 保留现状'), [])

  assert.deepEqual(
    messageChoices('```text\n是否继续？\n- 删除\n- 保留\n```'),
    [],
  )

  assert.deepEqual(
    messageChoices('是否继续？\n- 删除\n\n  详细说明\n- 保留'),
    [],
  )
})

test('明确的提问选项支持点选，普通说明、嵌套列表、文件链接不误认为答案', () => {
  assert.deepEqual(
    messageChoices(
      '指纹识别主要用于哪种操作？ 我建议在设置里打开。\n\n- 打开 App 时解锁\n- 仅验证按钮\n- 发送任务前验证',
    ),
    ['打开 App 时解锁', '仅验证按钮', '发送任务前验证'],
  )

  assert.deepEqual(
    messageChoices('本次修改包括：\n\n- 打开 App\n- 修改设置'),
    [],
  )

  assert.deepEqual(messageChoices('请选择哪种方式？\n\n- 一级\n  - 二级'), [])

  assert.deepEqual(
    messageChoices('请选择哪个文件？\n\n- [文件](file.docx)\n- 网页'),
    [],
  )
})

const question: RemoteInputRequest = {
  id: 'request',
  threadId: 'thread',
  turnId: 'turn',
  itemId: 'item',
  questions: [
    {
      id: 'q',
      header: '用途',
      question: '选择指纹用途',
      options: [
        { label: '打开 App', description: '进入时解锁' },
        { label: '发送前', description: '任务提交验证' },
      ],
    },
  ],
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' shared question cards preserve multiple selections and allow explicit skip',
    async () => {
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/UserInputCard.vue',
          import.meta.url,
        ),
        {},
        {},
        platform,
      )
      const root = node('root')
      const answers: unknown[] = []
      const request = {
        ...question,
        questions: [{ ...question.questions[0], multiSelect: true }],
      }
      const app = renderer().createApp({
        render: () =>
          h(component, {
            request,
            disabled: false,
            sending: false,
            onAnswer: (...args: unknown[]) => answers.push(args),
          }),
      })

      app.mount(root)

      try {
        for (const label of ['打开 App', '发送前']) {
          const option = find(
            root,
            (element) =>
              element.type === 'button' &&
              Boolean(find(element, (child) => child.text === label)),
          )!

          ;(option.props.onClick as () => void)()
        }

        await nextTick()
        const send = find(
          root,
          (element) => element.type === 'button' && element.text === '发送',
        )!

        assert.equal(send.props.disabled, false)

        ;(send.props.onClick as () => void)()

        assert.deepEqual(JSON.parse(JSON.stringify(answers[0])), [
          request,
          { q: { answers: ['打开 App', '发送前'] } },
        ])
        const skip = find(
          root,
          (element) =>
            element.type === 'button' &&
            String(element.props.class).split(' ').includes('skip-button'),
        )!

        ;(skip.props.onClick as () => void)()

        assert.deepEqual(JSON.parse(JSON.stringify(answers[1])), [
          request,
          { q: { answers: [] } },
        ])
      } finally {
        app.unmount()
      }
    },
  )
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 单选点击立即回答，发送中不重复提交，快捷发送也只提交一次',
    async () => {
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/UserInputCard.vue',
          import.meta.url,
        ),
        {},
        {},
        platform,
      )
      const root = node('root')
      const sending = ref(false)
      const answers: unknown[] = []
      const app = renderer().createApp({
        render: () =>
          h(component, {
            request: question,
            disabled: false,
            sending: sending.value,
            optionActions: true,
            onAnswer: (...args: unknown[]) => answers.push(args),
          }),
      })

      app.mount(root)

      try {
        const option = find(
          root,
          (item) =>
            item.type === 'button' &&
            Boolean(find(item, (child) => child.text === '打开 App')),
        )!

        ;(option.props.onClick as () => void)()

        assert.equal(answers.length, 1)

        sending.value = true

        await nextTick()

        ;(option.props.onClick as () => void)()

        assert.equal(answers.length, 1)

        sending.value = false

        await nextTick()
        const immediate = find(
          root,
          (item) => item.props['aria-label'] === '立即发送：发送前',
        )!

        ;(immediate.props.onClick as (event: unknown) => void)({
          stopPropagation: () => {},
        })

        assert.equal(answers.length, 2)

        assert.deepEqual(JSON.parse(JSON.stringify(answers[1])), [
          question,
          { q: { answers: ['发送前'] } },
        ])
      } finally {
        app.unmount()
      }
    },
  )
}

test('会话卡片点选立即发送，禁用期间不发送，不默认提交推荐选项', async () => {
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/UserInputCard.vue',
      import.meta.url,
    ),
  )
  const root = node('root')
  const disabled = ref(false)
  const answers: unknown[] = []
  const app = renderer().createApp({
    render: () =>
      h(component, {
        request: question,
        disabled: disabled.value,
        sending: false,
        onAnswer: (...args: unknown[]) => answers.push(args),
      }),
  })

  app.mount(root)

  assert.equal(answers.length, 0)
  const option = find(
    root,
    (element) =>
      element.type === 'button' &&
      Boolean(find(element, (child) => child.text === '打开 App')),
  )!

  assert.ok(option)

  disabled.value = true

  await nextTick()

  ;(option.props.onClick as () => void)()

  assert.equal(answers.length, 0)

  await nextTick()

  assert.equal(option.props['aria-pressed'], false)
  const send = find(
    root,
    (element) => element.type === 'button' && element.text === '发送',
  )!

  assert.ok(send)

  ;(send.props.onClick as () => void)()

  assert.equal(answers.length, 0)

  disabled.value = false

  await nextTick()

  ;(option.props.onClick as () => void)()

  assert.equal(answers.length, 1)

  await nextTick()

  assert.equal(option.props['aria-pressed'], true)

  assert.ok(String(option.props.class).includes('workspace-selection-surface'))

  assert.ok(
    find(option, (element) =>
      String(element.props.class).includes('option-selected'),
    ),
  )

  assert.deepEqual(JSON.parse(JSON.stringify(answers[0])), [
    question,
    { q: { answers: ['打开 App'] } },
  ])

  const skip = find(
    root,
    (element) => element.type === 'button' && element.text.trim() === '跳过',
  )!

  ;(skip.props.onClick as () => void)()

  assert.deepEqual(JSON.parse(JSON.stringify(answers[1])), [
    question,
    { q: { answers: [] } },
  ])
  const reply = find(root, (element) => element.type === 'input')!

  ;(reply.props.onInput as (event: unknown) => void)({
    detail: { value: '自定义用途' },
  })

  await nextTick()

  ;(send.props.onClick as () => void)()

  assert.deepEqual(JSON.parse(JSON.stringify(answers[2])), [
    question,
    { q: { answers: ['自定义用途'] } },
  ])
  const close = find(
    root,
    (element) => element.props['aria-label'] === '收起问题',
  )!

  ;(close.props.onClick as () => void)()

  await nextTick()

  assert.equal(
    find(
      root,
      (element) => element.type === 'button' && element.text === '发送',
    ),
    undefined,
  )

  assert.equal(answers.length, 3)
  const expand = find(
    root,
    (element) =>
      element.type === 'button' && element.text.trim() === '展开回答',
  )!

  ;(expand.props.onClick as () => void)()

  await nextTick()

  assert.ok(
    find(
      root,
      (element) => element.type === 'button' && element.text === '发送',
    ),
  )

  app.unmount()
})

const installQuestions = [
  {
    title:
      '你刚验证能打开的 0.1.147 是怎么装的？本地现有的 147 是热更新包，确认安装来源能帮我对齐实际的原生基座。',
    options: [
      '直接安装 0.1.147 的 APK',
      '先装更早的 APK，再热更新到 147',
      '不确定',
    ],
  },
  {
    title: '从 147 升到 148 后，启动时最后能看到什么？',
    options: [
      '看到启动图，随后一直黑屏',
      '从打开起就全黑',
      '看到首页后才黑屏',
      '闪退回桌面',
    ],
  },
]

test('异步提问优先采用原始题目，支持自由回答，不扩大普通消息的识别范围', () => {
  const item = {
    id: 'message',
    type: 'agentMessage',
    text: '你看到了什么？\n- 首页\n- 黑屏',
  }

  assert.equal(messageQuestionGroup(item), null)

  assert.equal(
    messageQuestionGroup({
      ...item,
      id: 'call_example',
      text: '变更记录\n- 首页\n- 设置',
    }),
    null,
  )
  const group = messageQuestionGroup({
    ...item,
    asyncQuestions: [installQuestions[0], { title: '补充说明', options: null }],
  })

  assert.equal(group?.questions[0].options?.[2].label, '不确定')

  assert.equal(group?.questions[1].question, '补充说明')

  assert.equal(group?.questions[1].options, undefined)
})

/** 在仍运行的会话中挂载真实消息流和答题卡。 */
function mountChoiceStream() {
  setActivePinia(createPinia())
  const questionText = '自动引导后要先看哪一项？\n\n- 先看问题\n- 先看日志'
  const thread = ref<RemoteConversation>({
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    turns: [
      {
        id: 'turn',
        status: 'inProgress',
        items: [
          { id: 'user', type: 'userMessage', text: '继续' },
          { id: 'question', type: 'agentMessage', text: questionText },
          {
            id: 'explanation',
            type: 'agentMessage',
            text: grammarExplanation,
            status: 'completed',
          },
        ],
      },
    ],
  })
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
      './MessageContent.vue': {
        props: ['item'],
        setup: (props: { item: { text: string } }) => () =>
          h('text', props.item.text),
      },
      './ActivityGroup.vue': stub,
      './TurnDuration.vue': stub,
      './FileChangesSummary.vue': stub,
      './MessageNavigator.vue': stub,
    },
  )
  const replies: string[][] = []
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        thread: thread.value,
        onChoose: (text: string, threadId: string) =>
          replies.push([text, threadId]),
        busy: true,
        opening: false,
        diff: '',
        revision: 0,
      }),
  })

  app.mount(root)

  return { app, root, thread, replies }
}

test('无状态提问立即显示选项，语法讲解完整保留在正文', async () => {
  const { app, root, thread } = mountChoiceStream()

  try {
    assert.ok(find(root, (element) => element.text === '先看问题'))

    assert.ok(find(root, (element) => element.text === grammarExplanation))

    assert.equal(
      find(root, (element) => element.text === 'Do 帮助构成一般现在时的问句。'),
      undefined,
    )

    thread.value.turns[0].items[1].status = 'inProgress'

    await nextTick()

    assert.equal(
      find(root, (element) => element.text === '先看问题'),
      undefined,
    )

    thread.value.turns[0].items[1].status = 'completed'

    await nextTick()

    assert.ok(find(root, (element) => element.text === '先看问题'))
  } finally {
    app.unmount()
  }
})

test('安装来源与黑屏现象可分别点选，刷新结构化消息后保留选择并合并发送', async () => {
  const { app, root, thread, replies } = mountChoiceStream()

  try {
    const item = thread.value.turns[0].items[1]

    item.id = 'call_install'

    item.text = installQuestions
      .map(({ title, options }) => [title, ...options].join('\n- '))
      .join('\n\n')

    await nextTick()

    const button = (label: string) =>
      find(
        root,
        (element) =>
          element.type === 'button' &&
          Boolean(find(element, (child) => child.text === label)),
      )!
    const send = find(
      root,
      (element) => element.type === 'button' && element.text === '发送',
    )

    assert.ok(send, '旧代理只转发正文时也应显示整组提问')

    assert.equal(send.props.disabled, true)

    ;(button('不确定').props.onClick as () => void)()

    await nextTick()

    assert.equal(send.props.disabled, true)

    assert.deepEqual(replies, [])

    item.asyncQuestions = installQuestions

    thread.value.turns[0].items.push({
      id: 'tool',
      type: 'commandExecution',
      text: '检查日志',
    })

    await nextTick()

    assert.equal(button('不确定').props['aria-pressed'], true)

    ;(button('从打开起就全黑').props.onClick as () => void)()

    await nextTick()

    assert.equal(send.props.disabled, false)

    ;(send.props.onClick as () => void)()

    assert.deepEqual(replies, [
      [
        '1. ' +
          installQuestions[0].title +
          '\n不确定\n2. ' +
          installQuestions[1].title +
          '\n从打开起就全黑',
        'thread',
      ],
    ])
  } finally {
    app.unmount()
  }
})

test('缺少消息状态的滞后快照不卸载选项卡片，继续输出后保留选择，回答后移除', async (context) => {
  setActivePinia(createPinia())
  const threads = useThreadStore()
  const questionText =
    '没反应时，解锁面板显示的是哪种状态？这能区分系统锁定和认证卡住。\n\n- 提示次数过多\n- 一直正在验证\n- 面板消失'
  const thread = ref<RemoteConversation>({
    id: 'thread',
    projectId: 'project',
    name: '测试',
    updatedAt: 0,
    turns: [
      {
        id: 'turn',
        status: 'inProgress',
        items: [
          { id: 'user', type: 'userMessage', text: '检查指纹' },
          {
            id: 'question',
            type: 'agentMessage',
            text: questionText,
            status: 'completed',
          },
          { id: 'tool', type: 'commandExecution', text: '检查代码' },
          {
            id: 'output',
            type: 'agentMessage',
            text: '继续检查原生接口',
            status: 'inProgress',
          },
        ],
      },
    ],
  })

  threads.current = thread.value

  threads.activeTurnId = 'turn'

  const chosen: string[][] = []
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
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        thread: thread.value,
        busy: true,
        opening: false,
        diff: '',
        revision: 0,
        onChoose: (text: string, threadId: string) =>
          chosen.push([text, threadId]),
      }),
  })

  app.mount(root)

  try {
    const option = find(
      root,
      (element) =>
        element.type === 'button' &&
        Boolean(find(element, (child) => child.text === '一直正在验证')),
    )!

    assert.ok(option)

    assert.equal(option.props.disabled, false)

    const choose = option.props.onClick as () => void

    choose()

    await nextTick()

    const snapshot = JSON.parse(
      JSON.stringify(thread.value),
    ) as RemoteConversation

    snapshot.turns[0].items = snapshot.turns[0].items.slice(0, 2)

    delete snapshot.turns[0].items[1].status

    context.mock.method(transport, 'request', async () => ({
      thread: snapshot,
      activeTurnId: 'turn',
      approvals: [],
      questions: [],
    }))

    assert.equal(await threads.refresh(), true)

    await nextTick()

    const stableOption = find(
      root,
      (element) =>
        element.type === 'button' &&
        Boolean(find(element, (child) => child.text === '一直正在验证')),
    )

    assert.equal(stableOption, option)

    assert.equal(stableOption!.props['aria-pressed'], true)

    assert.equal(thread.value.turns[0].items[1].status, 'completed')

    thread.value.turns.push({
      id: 'continued',
      status: 'inProgress',
      items: [],
    })

    await nextTick()

    assert.ok(
      find(
        root,
        (element) => element.props['aria-label'] === '立即发送：一直正在验证',
      ),
    )

    assert.equal(option.props['aria-pressed'], true)

    assert.deepEqual(chosen, [['一直正在验证', 'thread']])

    thread.value.turns[1].items.push({
      id: 'answer',
      type: 'userMessage',
      text: '一直正在验证',
    })

    await nextTick()

    assert.equal(
      find(root, (element) => element.props['aria-label'] === '会话内回答问题'),
      undefined,
    )
  } finally {
    app.unmount()
  }
})

test('提问状态按会话隔离，回答直接发 RPC，不生成新任务，压缩时不能回答', async (context) => {
  setActivePinia(createPinia())
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'p',
    name: '测试',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.activeTurnId = 'turn'

  threads.applyEvent({
    version: 1,
    type: 'event',
    action: 'input.request',
    payload: question,
  })

  threads.applyEvent({
    version: 1,
    type: 'event',
    action: 'input.request',
    payload: { ...question, id: 'other', threadId: 'other' },
  })

  assert.equal(threads.questions.length, 1)
  const calls: string[] = []

  context.mock.method(transport, 'request', async (action) => {
    calls.push(action)

    return {}
  })

  threads.compacting = true

  assert.equal(
    await threads.answer(question, { q: { answers: ['打开 App'] } }),
    false,
  )

  assert.equal(calls.length, 0)

  threads.compacting = false

  assert.equal(
    await threads.answer(question, { q: { answers: ['打开 App'] } }),
    true,
  )

  assert.deepEqual(calls, ['input.response'])

  assert.equal(threads.questions.length, 0)

  assert.equal(threads.current.turns.length, 1)
})

test('回答问题期间不发起快照，回答前发起的迟到快照不能恢复已回答问题', async (context) => {
  setActivePinia(createPinia())
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'p',
    name: '测试',
    updatedAt: 0,
    turns: [{ id: 'turn', status: 'inProgress', items: [] }],
  }

  threads.questions = [question]
  let finishSnapshot!: (value: unknown) => void
  let finishAnswer!: (value: unknown) => void
  const request = context.mock.method(transport, 'request', (action) => {
    if (action !== 'input.response' && finishSnapshot) {
      return Promise.resolve({})
    }

    return new Promise((resolve) => {
      if (action === 'input.response') {
        finishAnswer = resolve
      } else {
        finishSnapshot = resolve
      }
    })
  })
  const refreshing = threads.refresh()
  const answering = threads.answer(question, { q: { answers: ['打开 App'] } })

  assert.equal(await threads.refresh(), false)

  assert.equal(request.mock.callCount(), 2)

  finishAnswer({})

  assert.equal(await answering, true)

  assert.equal(threads.questions.length, 0)

  finishSnapshot({
    thread: JSON.parse(JSON.stringify(threads.current)),
    activeTurnId: 'turn',
    questions: [question],
    approvals: [],
  })

  assert.equal(await refreshing, false)

  assert.equal(threads.questions.length, 0)
})

test('会话底部跟随真实压缩事件显示进度，完成后继续处理且不污染历史或其他会话', async () => {
  setActivePinia(createPinia())
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'p',
    name: '测试',
    updatedAt: 0,
    turns: [
      { id: 'history', status: 'completed', items: [] },
      { id: 'turn', status: 'inProgress', items: [] },
    ],
  }

  threads.activeTurnId = 'turn'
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
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        thread: threads.current,
        busy: threads.busy,
        compacting: threads.compacting,
        automaticallyCompacting: threads.automaticallyCompacting,
        opening: false,
        diff: '',
        revision: threads.contentRevision,
      }),
  })

  app.mount(root)

  try {
    assert.ok(find(root, (element) => element.text === '正在处理'))

    threads.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.item',
      payload: {
        threadId: 'thread',
        turnId: 'turn',
        item: {
          id: 'compact',
          type: 'contextCompaction',
          text: '',
          status: 'inProgress',
        },
      },
    })

    await nextTick()

    assert.ok(find(root, (element) => element.text === '正在自动压缩上下文…'))

    assert.ok(find(root, (element) => element.text === '已完成'))

    assert.equal(
      find(root, (element) => element.text === '正在处理'),
      undefined,
    )

    threads.applyEvent({
      version: 1,
      type: 'event',
      action: 'thread.compacted',
      payload: { threadId: 'thread', turnId: 'turn' },
    })

    await nextTick()

    assert.ok(find(root, (element) => element.text === '正在处理'))

    assert.equal(
      find(root, (element) => element.text === '正在自动压缩上下文…'),
      undefined,
    )

    threads.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.item',
      payload: {
        threadId: 'thread',
        turnId: 'turn',
        item: {
          id: 'compact-again',
          type: 'contextCompaction',
          text: '',
          status: 'running',
        },
      },
    })

    await nextTick()

    assert.ok(find(root, (element) => element.text === '正在自动压缩上下文…'))

    threads.current = {
      id: 'other-thread',
      projectId: 'p',
      name: '其他会话',
      updatedAt: 0,
      turns: [{ id: 'other-turn', status: 'inProgress', items: [] }],
    }

    await nextTick()

    assert.equal(
      find(root, (element) => element.text === '正在自动压缩上下文…'),
      undefined,
    )

    assert.ok(find(root, (element) => element.text === '正在处理'))
  } finally {
    app.unmount()
  }
})

test('自动压缩完成与 CLI 空闲事件恢复状态，缺失 turn/completed 也同步最终快照', async (context) => {
  setActivePinia(createPinia())
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'p',
    name: '测试',
    updatedAt: 0,
    turns: [
      {
        id: 'turn',
        status: 'inProgress',
        items: [
          {
            id: 'compact',
            type: 'contextCompaction',
            text: '',
            status: 'inProgress',
          },
        ],
      },
    ],
  }

  threads.activeTurnId = 'turn'

  assert.equal(threads.compacting, true)

  threads.applyEvent({
    version: 1,
    type: 'event',
    action: 'thread.compacted',
    payload: { threadId: 'thread', turnId: 'turn' },
  })

  assert.equal(threads.compacting, false)

  assert.equal(threads.busy, true)

  context.mock.method(transport, 'request', async () => ({
    thread: {
      ...threads.current!,
      turns: [
        {
          id: 'turn',
          status: 'completed',
          items: [
            {
              id: 'compact',
              type: 'contextCompaction',
              text: '',
              status: 'completed',
            },
          ],
        },
      ],
    },
    activeTurnId: '',
    compacting: false,
    approvals: [],
    questions: [],
  }))

  threads.applyEvent({
    version: 1,
    type: 'event',
    action: 'thread.status',
    payload: { threadId: 'thread', running: false, status: 'idle' },
  })

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(threads.busy, false)

  assert.equal(threads.compacting, false)

  assert.equal(threads.current.turns[0].status, 'completed')

  assert.equal(threads.canCompact, true)
})

for (const activeTurnId of ['', 'active']) {
  test(
    '旧接入暂停队列保持可见，不改变新任务的执行来源：' + activeTurnId,
    () => {
      setActivePinia(createPinia())
      const threads = useThreadStore()

      threads.current = {
        id: 'thread',
        projectId: 'p',
        name: '测试',
        updatedAt: 0,
        sourceProvider: 'codex',
        turns: [
          {
            id: 'active',
            status: 'inProgress',
            items: [],
            execution: { provider: 'codex' },
          },
        ],
      }

      threads.activeTurnId = activeTurnId

      threads.updatePromptQueue({
        threadId: 'thread',
        revision: 1,
        entries: [
          {
            id: 'paused',
            threadId: 'thread',
            projectId: 'p',
            provider: 'codex2',
            text: '保留内容',
            attachments: [],
            status: 'error',
          },
        ],
        acceptedIds: [],
      })

      assert.equal(threads.promptQueue?.entries[0].provider, 'codex2')

      assert.equal(threads.current.sourceProvider, 'codex')

      assert.equal(threads.activeTurnId, activeTurnId)
    },
  )
}

test('电脑队列的旧响应不能覆盖新推送，会话切换不串入队列', () => {
  setActivePinia(createPinia())
  const threads = useThreadStore()

  threads.current = {
    id: 'thread',
    projectId: 'p',
    name: '测试',
    updatedAt: 0,
    turns: [],
  }

  threads.updatePromptQueue({
    threadId: 'thread',
    revision: 5,
    entries: [],
    acceptedIds: ['accepted'],
  })

  threads.updatePromptQueue({
    threadId: 'thread',
    revision: 4,
    entries: [],
    acceptedIds: [],
  })

  threads.updatePromptQueue({
    threadId: 'other',
    revision: 9,
    entries: [],
    acceptedIds: ['other'],
  })

  assert.deepEqual(threads.promptQueue!.acceptedIds, ['accepted'])

  threads.updatePromptQueue({
    threadId: 'thread',
    instanceId: 'restarted-agent',
    revision: 0,
    entries: [],
    acceptedIds: ['restored'],
  })

  assert.deepEqual(threads.promptQueue!.acceptedIds, ['restored'])

  threads.reset()

  assert.equal(threads.promptQueue, null)
})
