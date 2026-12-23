import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import { h, nextTick, ref } from 'vue'
import MarkdownIt from 'markdown-it'
import { installMarkdownMath } from '../src/services/markdownMath'
import {
  withCodeCopyActions,
  withNativeCodeCopyActions,
} from '../src/services/markdown'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

interface ClipboardRequest {
  data: string
  showToast: boolean
  success: () => void
  fail: () => void
}

/** 创建独立代码按钮，隔离系统剪贴板并保留真实事件处理器会操作的状态。
 * @param text 当前代码块的文本快照。
 */
function codeButton(text: string) {
  const attributes: Record<string, string> = {}

  return {
    disabled: false,
    isConnected: true,
    dataset: {} as Record<string, string>,
    attributes,
    parentElement: { querySelector: () => ({ textContent: text }) },
    setAttribute: (name: string, value: string) => {
      attributes[name] = value
    },
    removeAttribute: (name: string) => {
      delete attributes[name]
    },
  }
}

/** 创建富文本委托点击，模拟用户点到 SVG 图标或网页链接的子元素。
 * @param button 代码块按钮，不复制时省略。
 * @param attributes 链接属性，不点击链接时省略。
 */
function clickEvent(
  button?: ReturnType<typeof codeButton>,
  attributes?: Record<string, string>,
) {
  let prevented = false
  let stopped = false
  const link = attributes
    ? { getAttribute: (name: string) => attributes[name] || null }
    : null
  const event = {
    target: {
      closest: (selector: string) => (selector === 'a' ? link : button || null),
    },
    currentTarget: { contains: () => true },
    preventDefault: () => {
      prevented = true
    },
    stopPropagation: () => {
      stopped = true
    },
  }

  return {
    event: event as unknown as MouseEvent,
    prevented: () => prevented,
    stopped: () => stopped,
  }
}

/** 使用真实 H5 组件挂载事件，替换平台剪贴板、反馈和计时器。
 * @param write 捕获的一次剪贴板请求。
 */
function mountedCopy(write: (request: ClipboardRequest) => void) {
  const notices: string[] = []
  const timers = new Map<number, () => void>()
  const links: string[] = []
  const source = ref('```json\n{"enabled":true}\n```')
  const parser = new MarkdownIt({ html: false })
  let sequence = 0
  const component = compileComponent(
    new URL('../src/components/H5MarkdownContent.vue', import.meta.url),
    {
      './AttachmentPreview.vue': { render: () => null },
      '@/services/markdown': {
        renderMarkdown: (value: string) => parser.render(value),
        sanitizeRichHtml: (value: string) => value,
        withCodeCopyActions,
      },
      '@/services/message': {
        message: {
          success: (text: string) => notices.push(text),
          error: (text: string) => notices.push(text),
        },
      },
    },
    {
      uni: { setClipboardData: write },
      setTimeout: (callback: () => void) => {
        const id = ++sequence

        timers.set(id, callback)

        return id
      },
      clearTimeout: (id: number) => timers.delete(id),
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        source: source.value,
        onLink: (url: string) => links.push(url),
      }),
  })

  app.mount(root)
  const host = find(root, (item) => item.props.class === 'markdown-html')!

  return {
    app,
    host,
    source,
    notices,
    timers,
    links,
    click: host.props.onClick as (event: MouseEvent) => void,
  }
}

test('围栏和缩进代码各有独立复制按钮，普通行内代码不添加；保留转义、换行和列表结构', () => {
  const parser = new MarkdownIt({ html: false })
  const html = parser.render(
    'inline `code`\n\n1. list\n\n   ```json\n   {"a":"<script>&"}\n   ```\n\n结束列表\n\n    indented\n',
  )
  const decorated = withCodeCopyActions(html)

  assert.equal(
    (decorated.match(new RegExp('class="markdown-code-copy"', 'g')) || [])
      .length,
    2,
  )

  assert.equal(
    (decorated.match(new RegExp('type="button"', 'g')) || []).length,
    2,
  )

  assert.ok(decorated.includes('<code>code</code>'))

  assert.ok(decorated.includes('&lt;script&gt;&amp;'))

  assert.ok(decorated.includes('<ol>'))

  assert.equal(decorated.includes('<script>'), false)

  assert.equal(withCodeCopyActions('<p>没有代码块</p>'), '<p>没有代码块</p>')
})

test('点击复制 SVG 只写当前代码块，保留缩进及换行，重复点击不重复请求，成功后显示勾选', async () => {
  const requests: ClipboardRequest[] = []
  const view = mountedCopy((request) => requests.push(request))
  const text = '{\n\t"allLabel": "全部 <tag> & 🙂"\n}\n'
  const button = codeButton(text)
  const click = clickEvent(button)

  try {
    view.click(click.event)

    view.click(click.event)

    assert.equal(requests.length, 1)

    assert.equal(requests[0].data, text)

    assert.equal(requests[0].showToast, false)

    assert.equal(button.disabled, true)

    assert.equal(button.attributes['aria-busy'], 'true')

    assert.ok(click.prevented() && click.stopped())

    requests[0].success()

    await nextTick()

    assert.equal(button.disabled, false)

    assert.equal(button.dataset.copied, 'true')

    assert.deepEqual(view.notices, ['已复制'])

    view.timers.values().next().value!()

    assert.equal(button.attributes['aria-label'], '复制代码')

    assert.equal(button.dataset.copied, undefined)
  } finally {
    view.app.unmount()
  }
})

test('复制拒绝允许重试，不伪造成功；消息更新仍复制点击时快照，卸载清理反馈和计时器', async () => {
  const requests: ClipboardRequest[] = []
  const view = mountedCopy((request) => requests.push(request))
  const button = codeButton('old code\n')

  view.click(clickEvent(button).event)

  requests[0].fail()

  await nextTick()

  assert.deepEqual(view.notices, ['代码复制失败，请重试'])

  assert.equal(button.disabled, false)

  assert.equal(button.dataset.copied, undefined)

  view.click(clickEvent(button).event)

  view.source.value = '```\nnew code\n```'

  await nextTick()

  assert.equal(requests[1].data, 'old code\n')

  requests[1].success()

  await nextTick()

  assert.equal(view.timers.size, 1)

  view.click(clickEvent(codeButton('pending code')).event)

  view.app.unmount()

  assert.equal(view.timers.size, 0)

  requests[2].success()

  await nextTick()

  assert.deepEqual(view.notices, ['代码复制失败，请重试', '已复制'])
})

test('复制入口不改变网页和电脑文件链接的业务分流', () => {
  const view = mountedCopy(() => assert.fail('点击链接不能写入剪贴板'))

  try {
    const web = clickEvent(undefined, { href: 'https://example.com' })
    const file = clickEvent(undefined, {
      href: '#codex-file',
      'data-link-target': 'D:/Project/报告.docx',
    })

    view.click(web.event)

    view.click(file.event)

    assert.deepEqual(view.links, [
      'https://example.com',
      'D:/Project/报告.docx',
    ])

    assert.ok(web.prevented() && file.prevented())
  } finally {
    view.app.unmount()
  }
})

test('APP 代码复制入口保留嵌套结构和每块原文，SVG 与复制动作不触发链接跳转', () => {
  const parser = new MarkdownIt({ html: false })
  const source =
    'inline `code`\n\n1. list\n\n   ```json\n   {"a":"<script>& 🙂", "b":"\\*"}\n   ```\n\n结束列表\n\n    indented\n'
  const html = parser.render(source)
  const decorated = withNativeCodeCopyActions(html, '#aaaaaa', '#111111')
  const payloads = [
    ...decorated.matchAll(new RegExp('data-code-copy="([^"]*)"', 'g')),
  ]

  assert.deepEqual(
    payloads.map((match) => JSON.parse(decodeURIComponent(match[1]))),
    ['{"a":"<script>& 🙂", "b":"\\*"}\n', 'indented\n'],
  )

  assert.ok(decorated.includes('<code>code</code>'))

  assert.ok(decorated.includes('<ol>'))

  assert.ok(decorated.includes('data:image/svg+xml,'))

  assert.equal(decorated.includes('href='), false)

  assert.ok(decorated.includes('position:absolute;top:8px;right:8px'))

  assert.ok(decorated.includes('width:36px;height:36px'))

  assert.equal(
    withNativeCodeCopyActions('<p>无代码块</p>', '#aaa', '#111'),
    '<p>无代码块</p>',
  )

  const partial = withNativeCodeCopyActions(
    '<pre><code>\ud800 &amp;lt; &#x1F642; &#10;</code></pre>',
    '#aaa',
    '#111',
  )

  assert.equal(
    JSON.parse(
      decodeURIComponent(
        partial.match(new RegExp('data-code-copy="([^"]*)"'))![1],
      ),
    ),
    '\ud800 &lt; 🙂 \n',
  )
})

test('APP 富文本解析器保留 SVG 图片的复制事件，并将按钮暴露在独立代码滚动区外', () => {
  const require = createRequire(import.meta.url)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')
  const path =
    require.resolve('mp-html/dist/uni-app/components/mp-html/parser.js')

  initPreContext('app')
  const source = preJs(readFileSync(path, 'utf8'), path)
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const exports: Record<string, unknown> = {}

  new Script(javascript).runInNewContext({
    exports,
    uni: { getSystemInfoSync: () => ({ windowWidth: 360 }) },
  })
  type RichNode = {
    name: string
    attrs: Record<string, string>
    a?: Record<string, string>
    children: RichNode[]
    c?: number
  }
  const Parser = exports.default as new (options: object) => {
    parse: (html: string) => RichNode[]
  }
  const parser = new Parser({ nodes: [], previewImg: false })
  const [wrapper] = parser.parse(
    withNativeCodeCopyActions('<pre><code>test\n</code></pre>', '#aaa', '#111'),
  )
  const action = wrapper.children.find((child) => child.name === 'a')!
  const image = action.children[0]

  assert.ok(wrapper.c, '代码块包装层不能合并到不可交互的 rich-text 中')

  assert.match(action.attrs.style, new RegExp('position:absolute'))

  assert.equal(action.attrs.href, undefined)

  assert.equal(image.name, 'img')

  assert.ok(image.attrs.src.startsWith('data:image/svg+xml,'))

  assert.equal(image.a?.['data-code-copy'], action.attrs['data-code-copy'])

  assert.equal(
    JSON.parse(decodeURIComponent(image.a!['data-code-copy'])),
    'test\n',
  )

  assert.equal(wrapper.children.length, 2)

  const markdown = new MarkdownIt()

  installMarkdownMath(markdown)

  const [formula] = new Parser({ nodes: [], previewImg: false }).parse(
    markdown.render(String.raw`\[\ce{2H2 + O2 -> 2H2O}\]`, {
      mathColor: '#dddddd',
    }),
  )
  const formulaImage = formula.children[0]

  assert.equal(formulaImage.name, 'img')

  assert.match(
    formulaImage.attrs.src,
    new RegExp('^data:image\\/svg\\+xml.*fill="%23dddddd"'),
  )

  assert.match(formulaImage.attrs.style, new RegExp('width:\\s*[\\d.]+ex'))
})

test('APP 点击 SVG 复制对应代码快照，失败可重试，更新及卸载不产生错误反馈', async () => {
  const requests: ClipboardRequest[] = []
  const notices: string[] = []
  const links: string[] = []
  const source = ref('```json\n{"enabled":true}\n```\n\n```\nsecond\n```')
  const parser = new MarkdownIt({ html: false })
  const component = compileComponent(
    new URL('../src/components/MarkdownContent.vue', import.meta.url),
    {
      'mp-html/dist/uni-app/components/mp-html/mp-html.vue': {
        props: ['content'],
        setup:
          (props: { content: string }, { attrs }: { attrs: object }) =>
          () =>
            h('rich-text', { ...attrs, content: props.content }),
      },
      '@/services/markdown': {
        renderMarkdown: (value: string) => parser.render(value),
        markdownWebLinks: () => [],
        withNativeCodeCopyActions,
      },
      '@/composables/useTheme': {
        useTheme: () => ({ value: () => '#aaaaaa' }),
      },
      '@/services/message': {
        message: {
          success: (text: string) => notices.push(text),
          error: (text: string) => notices.push(text),
        },
      },
    },
    {
      uni: {
        setClipboardData: (request: ClipboardRequest) => requests.push(request),
      },
    },
    'app',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        source: source.value,
        onLink: (url: string) => links.push(url),
      }),
  })

  app.mount(root)
  const host = find(root, 'rich-text')!
  const tap = host.props.onLinktap as (attrs: Record<string, string>) => void
  const payloads = [
    ...String(host.props.content).matchAll(
      new RegExp('data-code-copy="([^"]*)"', 'g'),
    ),
  ]

  try {
    tap({ 'data-code-copy': payloads[1][1] })

    tap({ 'data-code-copy': payloads[1][1] })

    assert.equal(requests.length, 1)

    assert.equal(requests[0].data, 'second\n')

    assert.equal(requests[0].showToast, false)

    requests[0].fail()

    await nextTick()

    assert.deepEqual(notices, ['代码复制失败，请重试'])

    tap({ 'data-code-copy': payloads[0][1] })

    source.value = '```\nnew code\n```'

    await nextTick()

    assert.equal(requests[1].data, '{"enabled":true}\n')

    requests[1].success()

    await nextTick()

    assert.deepEqual(notices, ['代码复制失败，请重试', '已复制'])

    tap({ 'data-code-copy': '%malformed' })

    await nextTick()

    assert.equal(requests.length, 2)

    assert.deepEqual(links, [])

    tap({ 'data-code-copy': encodeURIComponent(JSON.stringify('last')) })
  } finally {
    app.unmount()
  }

  requests[2].success()

  await nextTick()

  assert.deepEqual(notices, [
    '代码复制失败，请重试',
    '已复制',
    '代码复制失败，请重试',
  ])
})
