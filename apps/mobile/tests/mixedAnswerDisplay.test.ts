import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import DOMPurify from 'dompurify'
import { conversationAnswer } from '@coder/protocol/conversationMixedAnswer'
import { mixedAnswerExamples } from '@coder/mixed-answer/source'
import { mixedAnswerForDisplay } from '../src/services/mixedAnswerSources'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const url = 'https://example.com/story'

test('图表加载期间切换请求只绘制最新内容，卸载后不绘制也不报错', async () => {
  const draws: string[] = []
  const disposed: string[] = []
  const failures: string[] = []
  const request = ref('old')
  let finish!: () => void
  const loading = new Promise((resolve) => {
    finish = () =>
      resolve({
        mountMixedGraphic: (_host: unknown, value: string) => {
          draws.push(value)

          return () => disposed.push(value)
        },
      })
  })
  const graphic = compileComponent(
    new URL('../src/components/AppMixedGraphic.vue', import.meta.url),
    {
      './mixedAnswerGraphics': loading,
    },
  )
  const component = { ...graphic, render: () => h('view') }
  const app = renderer().createApp({
    render: () =>
      h(component, {
        request: request.value,
        onFailed: (value: string) => failures.push(value),
      }),
  })

  app.mount(node('root'))

  request.value = 'new'

  await nextTick()

  finish()

  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(draws, ['new'])

  request.value = 'cancelled'

  await nextTick()

  app.unmount()

  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(disposed, ['new'])

  assert.deepEqual(draws, ['new'])

  assert.deepEqual(failures, [])
})

test('图表加载失败时通知当前请求切换到文本', async () => {
  const failures: string[] = []
  const graphic = compileComponent(
    new URL('../src/components/AppMixedGraphic.vue', import.meta.url),
    {
      './mixedAnswerGraphics': {
        then: () => {
          throw new Error('load failed')
        },
      },
    },
  )
  const app = renderer().createApp(
    { ...graphic, render: () => h('view') },
    {
      request: 'chart',
      onFailed: (value: string) => failures.push(value),
    },
  )

  app.mount(node('root'))

  await new Promise((resolve) => setImmediate(resolve))

  app.unmount()

  assert.deepEqual(failures, ['chart'])
})
const answer = conversationAnswer(
  [
    '```coder-mixed-v1\n{"type":"list","items":["**今日新闻： **报道正文。 [1]"]}\n```',
    '```coder-mixed-v1\n{"type":"citation","citations":[1,2]}\n```',
    `[1] [新闻报道](${url})\n[2] [公开数据](https://example.com/data)`,
    '[1] [2]',
  ].join('\n\n'),
).presentation!

test('已保存的混排回复把编号链接交给资源组件，去掉重复的编号行', () => {
  const blocks = mixedAnswerForDisplay(answer).sections.flatMap(
    ({ blocks }) => blocks,
  )

  assert.deepEqual(blocks, [
    { type: 'list', items: ['**今日新闻： **报道正文。 [1]'], citations: [] },
    {
      type: 'resources',
      items: [
        { title: '[1] 新闻报道', url },
        { title: '[2] 公开数据', url: 'https://example.com/data' },
      ],
      citations: [],
    },
  ])

  assert.ok(answer.sections[0].blocks.some(({ type }) => type === 'citation'))
})

test('已有来源组件去重时保留未匹配的编号、代码和正文中的链接', () => {
  const original = conversationAnswer(
    [
      '```coder-mixed-v1\n{"type":"resources","items":[{"title":"[1] 来源一","url":"https://example.com/one"}]}\n```',
      '```md\n[1] [示例](https://example.com/example)\n```',
      '另见 [完整报道](https://example.com/other)。',
      '[1][3]',
      '[3]',
      '[2] [项目说明](./README.md)',
    ].join('\n\n'),
  ).presentation!
  const blocks = mixedAnswerForDisplay(original).sections[0].blocks

  assert.deepEqual(
    blocks.map(({ type }) => type),
    ['resources', 'markdown', 'citation', 'markdown'],
  )

  assert.deepEqual(blocks[2].citations, [3])

  assert.ok(
    blocks[1].type === 'markdown' &&
      blocks[1].text.includes('```md\n[1] [示例]'),
  )

  assert.ok(
    blocks[1].type === 'markdown' && blocks[1].text.includes('[完整报道]'),
  )

  assert.ok(
    blocks[3].type === 'markdown' && blocks[3].text.includes('./README.md'),
  )
})

test('App 混排列表渲染粗体，来源通过现有链接组件打开', (context) => {
  const sanitize = Object.getOwnPropertyDescriptor(DOMPurify, 'sanitize')

  Reflect.set(DOMPurify, 'sanitize', (html: string) => html)

  context.after(() => {
    if (sanitize) {
      Object.defineProperty(DOMPurify, 'sanitize', sanitize)
    } else {
      Reflect.deleteProperty(DOMPurify, 'sanitize')
    }
  })
  const stub = { render: () => null }
  const markdown = compileComponent(
    new URL('../src/components/MarkdownContent.vue', import.meta.url),
    {
      'mp-html/dist/uni-app/components/mp-html/mp-html.vue': {
        render: () => h('rich-text'),
      },
      '@/composables/useTheme': { useTheme: () => ({ value: () => '#aaa' }) },
      './AppFlowchartRenderer.vue': stub,
      './AttachmentPreview.vue': stub,
    },
    {},
    'app',
  )
  const display = compileComponent(
    new URL('../src/components/MixedAnswerContent.vue', import.meta.url),
    {
      './MarkdownContent.vue': markdown,
      './MixedAnswerGraphic.vue': stub,
      './MixedAnswerImage.vue': stub,
      './MixedAnswerCarousel.vue': stub,
      './MixedAnswerCode.vue': stub,
      './MixedAnswerWorkflow.vue': stub,
    },
    {},
    'app',
  )
  const links: string[] = []
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(display, { answer, onLink: (target: string) => links.push(target) }),
  })

  app.mount(root)

  context.after(() => app.unmount())
  const formatted = find(root, 'rich-text')
  const resource = find(
    root,
    (entry) =>
      entry.props.role === 'listitem' &&
      String(entry.props.class).split(' ').includes('answer-resource'),
  )
  const sourceLink = find(
    root,
    (entry) => entry.props.role === 'link' && entry.props.title === url,
  )

  assert.match(
    String(formatted?.props.content),
    new RegExp('<strong>今日新闻：<\\/strong> 报道正文。 \\[1\\]'),
  )

  assert.equal(
    find(root, (entry) => entry.props.class === 'mixed-citations'),
    undefined,
  )

  assert.ok(sourceLink)

  assert.ok(resource)

  assert.doesNotMatch(
    String(resource.props.class),
    new RegExp('workspace-surface-control'),
  )

  assert.equal(
    find(resource, (entry) => entry.props.class === 'answer-resource-icon'),
    undefined,
  )

  ;(sourceLink.props.onClick as () => void)()

  assert.deepEqual(links, [url])
})

test('混排大表格每页 20 条，保留表头和最后一页，数据替换后回到第一页', async (context) => {
  const table = compileComponent(
    pathToFileURL(
      createRequire(import.meta.url).resolve('@coder/mixed-answer/vue/table'),
    ),
  )
  const rows = ref(
    Array.from({ length: 41 }, (_, index) => [`邮件 ${index + 1}`]),
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(table, { headers: ['主题'], rows: rows.value }),
  })

  app.mount(root)

  context.after(() => app.unmount())

  /** 检查当前页在表格中显示的全部数据行。
   * @param expected 当前页应显示的主题。
   */
  function checkRows(expected: string[]) {
    const grid = find(root, (entry) => entry.props.role === 'table')

    assert.ok(grid)

    const cells = grid.children
      .flatMap((row) => row.children)
      .filter(({ props }) =>
        ['columnheader', 'cell'].includes(String(props.role)),
      )

    assert.equal(cells[0].text, '主题')

    assert.deepEqual(
      cells.slice(1).map((cell) => cell.text),
      expected,
    )
  }

  /** 找到当前渲染的翻页按钮。
   * @param label 按钮文字。
   */
  function button(label: string) {
    const control = find(
      root,
      (entry) =>
        entry.type === 'button' &&
        (
          entry.text || entry.children.map((child) => child.text).join('')
        ).trim() === label,
    )

    assert.ok(control)

    return control.props as { disabled: boolean; onClick: () => void }
  }

  checkRows(rows.value.slice(0, 20).flat())

  assert.equal(button('上一页').disabled, true)

  button('下一页').onClick()

  await nextTick()

  checkRows(rows.value.slice(20, 40).flat())

  button('下一页').onClick()

  await nextTick()

  checkRows(['邮件 41'])

  assert.equal(button('下一页').disabled, true)

  button('上一页').onClick()

  await nextTick()

  checkRows(rows.value.slice(20, 40).flat())

  rows.value = Array.from({ length: 20 }, (_, index) => [`新邮件 ${index + 1}`])

  await nextTick()

  checkRows(rows.value.flat())

  assert.equal(
    find(root, (entry) => entry.props.role === 'navigation'),
    undefined,
  )
})

test('独立 Vue 入口能在未注入 CodeR 组件时展示全部示例', (context) => {
  const view = compileComponent(
    pathToFileURL(
      createRequire(import.meta.url).resolve('@coder/mixed-answer/vue'),
    ),
    {},
    {},
    'app',
  )
  const source = Object.entries(mixedAnswerExamples).map(([type, [, fields]]) =>
    ['```coder-mixed-v1', JSON.stringify({ type, ...fields }), '```'].join(
      '\n',
    ),
  )
  const { presentation } = conversationAnswer(
    '结果 [1]\n' + source.join('\n'),
    [{ kind: 'image', id: '本轮ID' }],
  )

  assert.ok(presentation)
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(view, { answer: presentation }),
  })

  app.mount(root)

  context.after(() => app.unmount())

  for (const name of [
    'mixed-tool-steps',
    'mixed-reminder',
    'answer-checklist',
    'mixed-table',
    'mixed-image-grid',
  ]) {
    assert.ok(
      find(root, (entry) => String(entry.props.class).split(' ').includes(name)),
      name,
    )
  }
})
