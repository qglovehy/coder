import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref, type Slots } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { RemoteConversation, RemoteTurn } from '../src/types/protocol'
import { useThreadStore } from '../src/store/thread'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 收集真实组件树中所有引用列表。
 * @param root 当前渲染节点。
 */
function lists(root: HostNode): HostNode[] {
  return [
    ...(root.props['aria-label'] === '引用资料列表' ? [root] : []),
    ...root.children.flatMap(lists),
  ]
}

/** 构造带有独立引用的一轮问答。
 * @param id 轮次及引用标识。
 */
function turn(id: string): RemoteTurn {
  return {
    id,
    status: 'completed',
    items: [{ id: id + '-answer', type: 'agentMessage', text: id }],
    knowledgeCitations: [1, 2].map((number) => ({
      id,
      kind: 'source',
      title: '同一篇文章',
      date: '',
      number,
      excerpt: id + '片段' + number,
    })),
  }
}

test('两轮引用保留在各自已完成上方，关闭知识库隐藏，重新开启恢复，点击携带原片段', async () => {
  const thread = ref<RemoteConversation>({
    id: 'thread',
    projectId: 'project',
    name: '',
    updatedAt: 0,
    turns: [turn('first')],
  })
  const enabled = ref(true)
  const opened: unknown[] = []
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
          (props: { rows: { kind: string }[] }, { slots }: { slots: Slots }) =>
          () =>
            h(
              'view',
              props.rows
                .filter(({ kind }) => kind === 'footer')
                .flatMap((row) => slots.default?.({ row }) ?? []),
            ),
      },
      './MessageContent.vue': stub,
      './MessageCopyButton.vue': stub,
      './MessageNavigator.vue': stub,
      './ActivityGroup.vue': stub,
      './UserInputCard.vue': stub,
      './FileChangesSummary.vue': stub,
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        thread: thread.value,
        busy: false,
        opening: false,
        diff: '',
        revision: 0,
        knowledgeEnabled: enabled.value,
        knowledgeDisabled: true,
        mixedAnswerEnabled: false,
        onOpenCitation: (citation: unknown) => opened.push(citation),
      }),
  })

  app.mount(root)

  try {
    thread.value.turns.push(turn('second'))

    await nextTick()

    const references = lists(root)

    assert.equal(references.length, 2)

    for (const list of references) {
      const footer = list.parent!

      assert.ok(
        footer.children.indexOf(list) <
          footer.children.findIndex(
            (child) => child.props.class === 'turn-footer-line',
          ),
      )

      assert.equal(
        list.children.filter(
          (child) => child.props.class === 'knowledge-citation-group',
        ).length,
        1,
      )
    }

    const first = find(
      references[0],
      (element) => element.props['aria-label'] === '查看引用 [2] 同一篇文章',
    )!

    ;(first.props.onClick as () => void)()

    assert.equal((opened[0] as { excerpt: string }).excerpt, 'first片段2')

    enabled.value = false

    await nextTick()

    assert.equal(lists(root).length, 0)

    enabled.value = true

    await nextTick()

    assert.equal(lists(root).length, 2)

    assert.deepEqual(
      thread.value.turns.map((turn) => turn.knowledgeCitations?.[0].id),
      ['first', 'second'],
    )

    thread.value.turns[1].knowledgeCitations!.push({
      id: 'memory',
      kind: 'source',
      origin: 'soul',
      date: '',
      title: '上次的进展',
      number: 3,
      excerpt: '已记录测试结果',
    })

    enabled.value = false

    await nextTick()

    const [memory] = lists(root)

    assert.equal(lists(root).length, 1)
    const reference = find(
      memory,
      (element) =>
        element.props['aria-label'] === '查看引用 [3] 智能体记忆 · 上次的进展',
    )!

    ;(reference.props.onClick as () => void)()

    assert.equal((opened[1] as { excerpt: string }).excerpt, '已记录测试结果')
  } finally {
    app.unmount()
  }
})

test('开始和完成事件保留每轮引用，引导引用事件不能创建不存在的轮次', () => {
  setActivePinia(createPinia())
  const store = useThreadStore()

  store.current = {
    id: 'thread',
    projectId: 'project',
    name: '',
    updatedAt: 0,
    turns: [],
  }

  for (const id of ['first', 'second']) {
    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.started',
      payload: {
        threadId: 'thread',
        turn: { ...turn(id), status: 'inProgress' },
      },
    })

    store.applyEvent({
      version: 1,
      type: 'event',
      action: 'turn.completed',
      payload: {
        threadId: 'thread',
        turn: { ...turn(id), knowledgeCitations: undefined },
      },
    })
  }

  assert.deepEqual(
    store.current.turns.map((turn) => turn.knowledgeCitations?.[0].id),
    ['first', 'second'],
  )

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.knowledgeCitations',
    payload: {
      threadId: 'thread',
      turnId: 'missing',
      citations: turn('missing').knowledgeCitations,
    },
  })

  assert.equal(store.current.turns.length, 2)

  store.applyEvent({
    version: 1,
    type: 'event',
    action: 'turn.knowledgeCitations',
    payload: {
      threadId: 'thread',
      turnId: 'first',
      citations: turn('steer').knowledgeCitations,
    },
  })

  assert.equal(store.current.turns[0].knowledgeCitations?.[0].id, 'steer')
})

test('记忆引用直接打开当时的片段，连接电脑时也无需请求知识库全文', async () => {
  const requests: string[] = []
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/knowledge/KnowledgeCitationDialog.vue',
      import.meta.url,
    ),
    {
      '@/services/transport': {
        transport: {
          request: (action: string) => requests.push(action),
        },
      },
      '@/components/AppFormDialog.vue': {
        setup: (_props: unknown, { slots }: { slots: Slots }) => () =>
          h('view', [slots.toolbar?.(), slots.default?.()]),
      },
      '@/components/AppRichTextEditor.vue': { render: () => null },
      '@/components/AppSegmentedControl.vue': {
        render: () => h('view', { 'data-mode-switch': true }),
      },
      '@/components/MarkdownContent.vue': {
        props: ['source'],
        setup: (props: { source: string }) => () =>
          h('view', { 'data-excerpt': props.source }),
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        citation: {
          ...turn('memory').knowledgeCitations![0],
          origin: 'soul',
          excerpt: '已记录测试结果',
        },
        connected: true,
        contextKey: 'device',
      }),
  })

  app.mount(root)

  try {
    await nextTick()

    assert.ok(find(root, (element) => element.props['data-excerpt'] === '已记录测试结果'))

    assert.ok(!find(root, (element) => element.props['data-mode-switch']))

    assert.deepEqual(requests, [])
  } finally {
    app.unmount()
  }
})
