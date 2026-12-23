import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref, type SetupContext } from 'vue'
import type { KnowledgeCitation } from '@coder/protocol/personalKnowledge'
import { transport } from '../src/services/transport'
import { notePreviewBody } from '../src/pages/workspace/components/knowledge/knowledgePreview'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('引用弹窗默认显示实际片段，全文响应过期时不能覆盖新引用', async (context) => {
  const pending = new Map<string, (value: unknown) => void>()

  context.mock.method(
    transport,
    'request',
    (_action: string, input: { id: string }) =>
      new Promise((resolve) => pending.set(input.id, resolve)),
  )
  const citation = ref<KnowledgeCitation>({
    id: 'first',
    kind: 'source',
    title: 'RAG是什么',
    date: '',
    number: 1,
    excerpt: '第一段实际命中的片段',
  })
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/knowledge/KnowledgeCitationDialog.vue',
      import.meta.url,
    ),
    {
      './KnowledgeNoteEditor.vue': {},
      '@/components/AppFormDialog.vue': {
        setup:
          (_props: unknown, { slots }: SetupContext) =>
          () =>
            h('view', [slots.toolbar?.(), slots.default?.()]),
      },
      '@/components/MarkdownContent.vue': {
        props: ['source'],
        setup: (props: { source: string }) => () =>
          h('text', { id: 'body' }, props.source),
      },
      '@/components/AppRichTextEditor.vue': {
        props: { initialMarkdown: String, readonly: Boolean },
        setup: (props: { initialMarkdown: string; readonly: boolean }) => () =>
          h(
            'text',
            { id: 'full-body', readonly: props.readonly },
            props.initialMarkdown,
          ),
      },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        citation: citation.value,
        connected: true,
        contextKey: 'pc',
      }),
  })

  app.mount(root)

  try {
    assert.equal(
      find(root, (element) => element.props.id === 'body')?.text,
      '第一段实际命中的片段',
    )

    citation.value = {
      ...citation.value,
      id: 'second',
      number: 2,
      excerpt: '第二段实际命中的片段',
    }

    await nextTick()

    const markdown = '## 第二份全文\n\n1. **检索**'

    pending.get('second')!({
      title: 'RAG是什么',
      type: 'chatTurn',
      text: markdown,
    })

    await new Promise((resolve) => setImmediate(resolve))

    pending.get('first')!({ title: 'RAG是什么', text: '已过期的第一份全文' })

    await new Promise((resolve) => setImmediate(resolve))

    const full = find(
      root,
      (element) => element.type === 'button' && element.text.trim() === '全文',
    )!

    ;(full.props.onClick as () => void)()

    await nextTick()

    const fullBody = find(root, (element) => element.props.id === 'full-body')

    assert.equal(fullBody?.text, markdown)

    assert.equal(fullBody?.props.readonly, true)
  } finally {
    app.unmount()
  }
})

test('引用全文按资料和笔记各自的编号加载截图', async (context) => {
  const directory = new URL(
    '../src/pages/workspace/components/knowledge/',
    import.meta.url,
  )
  const imageId = 'b02d0b11-b5a7-4968-86cd-a19530dcde3a'
  const source = './' + imageId
  const requests: string[] = []

  context.mock.method(
    transport,
    'request',
    async (action: string, input: { id: string; imageId?: string }) => {
      requests.push(action + '/' + input.id)

      if (input.imageId === imageId) {
        return { data: 'YWJj' }
      }

      return {
        text: '![截图](' + source + ')',
        images: [{ id: imageId, mime: 'image/png', size: 3, name: '截图' }],
      }
    },
  )
  const editor = {
    props: ['images'],
    setup: (props: { images: Record<string, { src: string }> }) => () =>
      h('image', { src: props.images?.[source]?.src }),
  }
  const mocks = {
    '@/components/AppRichTextEditor.vue': editor,
    '@/components/MarkdownContent.vue': {},
    '@/components/AppFormDialog.vue': {
      setup:
        (_props: unknown, { slots }: SetupContext) =>
        () =>
          h('view', slots.default?.()),
    },
  }
  const component = compileComponent(
    new URL('KnowledgeCitationDialog.vue', directory),
    {
      ...mocks,
      './KnowledgeNoteEditor.vue': compileComponent(
        new URL('KnowledgeNoteEditor.vue', directory),
        mocks,
      ),
    },
  )
  const root = node('root')
  const kind = ref<'source' | 'document'>('source')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        citation: {
          id: kind.value,
          kind: kind.value,
          title: '资料',
          number: 1,
          date: '',
        },
        connected: true,
        contextKey: 'pc',
      }),
  })

  app.mount(root)

  try {
    for (const type of ['source', 'document'] as const) {
      kind.value = type

      await new Promise((resolve) => setImmediate(resolve))

      assert.equal(
        find(root, (item) => item.type === 'image')?.props.src,
        'data:image/png;base64,YWJj',
      )
    }

    assert.deepEqual(requests, [
      'knowledge.source/source',
      'knowledge.sourceImage/source',
      'knowledge.document/document',
      'knowledge.noteImage/document',
    ])
  } finally {
    app.unmount()
  }
})

test('笔记预览隐藏与弹窗标题相同的开头标题，保留正文小节', () => {
  const title = '3. 跟着有结果的人学习'
  const body = '结果定义\n\n## 练习\n\n- 开始记录'

  assert.equal(notePreviewBody('# ' + title + '\n\n' + body, title), body)

  assert.equal(
    notePreviewBody('## 3.  跟着有结果的人学习 ##\r\n\r\n' + body, title),
    body,
  )

  const distinct = '# 另一个小节\n\n' + body + '\n\n# ' + title

  assert.equal(notePreviewBody(distinct, title), distinct)
})
