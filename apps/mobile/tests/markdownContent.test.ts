import assert from 'node:assert/strict'
import { test } from 'node:test'
import { h, nextTick, ref } from 'vue'
import DOMPurify from 'dompurify'
import { richTextPresentation } from '../src/components/richTextPresentation'
import {
  markdownWebLinks,
  renderMarkdown,
  withNativeCodeCopyActions,
  withNativeFlowchartImages,
} from '../src/services/markdown'
import {
  themeValue,
  type ThemeName,
  type ThemeToken,
} from '../src/services/theme'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('文档的有序和无序列表交给混排，保留嵌套、起始编号和引用', () => {
  const source = [
    '## 标题',
    '',
    '- **正文** 使用[参考链接][ref]',
    '  - 子项',
    '- 第二项',
    '',
    '9. 从九开始',
    '10. 两位数',
    '',
    '[ref]: https://example.com/ "资料"',
  ].join('\n')
  const [{ blocks }] = richTextPresentation(source).sections

  assert.deepEqual(blocks.slice(0, 3).map(({ type }) => type), [
    'markdown', 'list', 'steps',
  ])

  const [, list, steps] = blocks

  assert.ok(list.type === 'list' && steps.type === 'steps')

  assert.equal(steps.start, 9)

  assert.match(list.items[0], new RegExp('\\*\\*正文\\*\\*'))

  assert.match(list.items[0], new RegExp('\\n- 子项'))

  assert.match(list.items[0], new RegExp('https://example.com/'))

  assert.deepEqual(
    richTextPresentation(list.items[0]).sections[0].blocks.slice(0, 2).map(({ type }) => type),
    ['markdown', 'list'],
  )
})

test('文档只渲染有效混排块，保留代码示例和无效块原文', () => {
  const fence = '```'
  const code = [fence + 'js', '- literal', fence].join('\n')
  const invalid = [fence + 'coder-mixed-v1', '{"type":"missing"}', fence].join('\n')
  const valid = [
    fence + 'coder-mixed-v1',
    '{"type":"list","items":["混排条目"]}',
    fence,
  ].join('\n')
  const source = [code, invalid, valid].join('\n\n')

  assert.deepEqual(richTextPresentation(source).sections[0].blocks, [
    { type: 'markdown', text: code + '\n\n' + invalid + '\n', citations: [] },
    { type: 'list', items: ['混排条目'], citations: [] },
  ])
})

test('混排显示 HTTPS 图片，加载失败时保留链接，其他正文不发起图片请求', (context) => {
  const sanitizer = Object.getOwnPropertyDescriptor(DOMPurify, 'sanitize')

  Reflect.set(DOMPurify, 'sanitize', (html: string) => html)

  context.after(() => {
    if (sanitizer) {
      Object.defineProperty(DOMPurify, 'sanitize', sanitizer)
    } else {
      Reflect.deleteProperty(DOMPurify, 'sanitize')
    }
  })

  const url = 'https://example.com/cover.jpg'
  const source = `![珊瑚礁](${url})`
  const html = renderMarkdown(source, undefined, { remoteImages: true })

  assert.match(
    html,
    new RegExp('<img src="https:\\/\\/example.com\\/cover.jpg" alt="珊瑚礁"'),
  )

  assert.match(html, new RegExp('referrerpolicy="no-referrer"'))

  assert.deepEqual(
    markdownWebLinks(`${source}\n\n[原文](https://example.com/article)`),
    ['https://example.com/article'],
  )

  for (const options of [
    {},
    { remoteImages: true, failedImageUrls: new Set([url]) },
  ]) {
    assert.match(
      renderMarkdown(source, undefined, options),
      new RegExp('<a href="https:\\/\\/example.com\\/cover.jpg">珊瑚礁<\\/a>'),
    )
  }

  const unsupported =
    '![图片](file:///C:/image.png)\n\n<img src="https://example.com/raw.jpg">'

  assert.doesNotMatch(
    renderMarkdown(unsupported, undefined, { remoteImages: true }),
    new RegExp('<img'),
  )

  const draftImage = '![截图](note-draft:sample "[width=180]")'
  const draft = renderMarkdown(draftImage, undefined, {
    images: { 'note-draft:sample': { src: 'blob:https://example.com/draft', label: '截图' } },
    previewImages: true,
  })

  assert.match(draft, new RegExp('<img[^>]*src="blob:https://example.com/draft"'))

  assert.match(draft, new RegExp('width="180"'))

  assert.match(
    draft,
    new RegExp('<p class="rich-text-image-row" style="display:inline-block;'),
  )

  assert.match(draft, new RegExp('<img[^>]*style="display:inline-block;'))

  assert.doesNotMatch(html, new RegExp('rich-text-image-row'))

  assert.doesNotMatch(renderMarkdown(draftImage), new RegExp('<img'))

  const lists = '- 第一项\n  1. 嵌套序号\n\n1. 有序列表'
  const native = renderMarkdown(lists, undefined, {
    unorderedItemStyle: 'padding:8px',
  })

  assert.equal(
    native.match(new RegExp('<li style="padding:8px">', 'g'))?.length,
    1,
  )

  assert.match(native, new RegExp('<ol>\\n<li>嵌套序号'))
})

test('知识库预览识别中文粗体标签，并保留代码和转义星号', (context) => {
  const sanitizer = Object.getOwnPropertyDescriptor(DOMPurify, 'sanitize')

  Reflect.set(DOMPurify, 'sanitize', (html: string) => html)

  context.after(() => {
    if (sanitizer) {
      Object.defineProperty(DOMPurify, 'sanitize', sanitizer)
    } else {
      Reflect.deleteProperty(DOMPurify, 'sanitize')
    }
  })

  const source = [
    '- **一阶问题： **具体问题。',
    '',
    '**调动表达思维：**描述、定义、思考。',
    '',
    '1. **先验证黑屏修复，1–3 天。** 在设备上记录结果。',
    '',
    '要有**<span data-text-color="#567fd7">练习感</span>**。再看**“结果”**。',
    '',
    '查看**[资料](https://example.com)**。',
    '',
    String.raw`\*\*字面星号：\*\*正文`,
    '',
    '`**代码：**正文`',
  ].join('\n')
  const html = renderMarkdown(source, undefined, { documentEmphasis: true })

  assert.match(html, new RegExp('<strong>一阶问题：<\\/strong> 具体问题。'))

  assert.match(
    html,
    new RegExp('<strong>调动表达思维：<\\/strong>描述、定义、思考。'),
  )

  for (const streaming of [true, false]) {
    const reply = renderMarkdown(source, undefined, {
      documentEmphasis: true,
      streaming,
    })

    assert.match(
      reply,
      new RegExp(
        '<li><strong>先验证黑屏修复，1–3 天。<\\/strong> 在设备上记录结果。',
      ),
    )

    assert.match(
      reply,
      new RegExp(
        '要有<strong><span [^>]+>练习感<\\/span><\\/strong>。再看<strong>“结果”<\\/strong>。',
      ),
    )

    assert.match(
      reply,
      new RegExp('查看<strong><a [^>]+>资料<\\/a><\\/strong>。'),
    )
  }

  assert.match(html, new RegExp('\\*\\*字面星号：\\*\\*正文'))

  assert.match(html, new RegExp('<code>\\*\\*代码：\\*\\*正文<\\/code>'))

  assert.doesNotMatch(renderMarkdown(source), new RegExp('<strong>一阶问题'))
})

test('会话渲染数学、物理和化学公式，保留代码及流式未闭合公式', (context) => {
  const sanitizer = Object.getOwnPropertyDescriptor(DOMPurify, 'sanitize')

  Reflect.set(DOMPurify, 'sanitize', (html: string) => html)

  context.after(() => {
    if (sanitizer) {
      Object.defineProperty(DOMPurify, 'sanitize', sanitizer)
    } else {
      Reflect.deleteProperty(DOMPurify, 'sanitize')
    }
  })

  const source = String.raw`\[
\boxed{\begin{aligned}
I(\alpha,\beta)
&=\int_0^1 x^{\alpha-1}(1-x)^{\beta-1}
\left(\ln\frac{x}{1-x}\right)^2\,\mathrm{d}x \\[4pt]
&=\frac{\Gamma(\alpha)\Gamma(\beta)}{\Gamma(\alpha+\beta)}
\left(\psi^{(1)}(\alpha)+\psi^{(1)}(\beta)\right).
\end{aligned}}
\]

物理 \(F=\dv{p}{t}\)，行内 $E=mc^2$。

$$\ce{2H2 + O2 -> 2H2O}$$
`
  const html = renderMarkdown(source, '#eeeeee')

  assert.equal((html.match(new RegExp('<svg ', 'g')) || []).length, 4)

  assert.equal(
    (html.match(new RegExp('class="message-math-block"', 'g')) || []).length,
    2,
  )

  assert.match(html, new RegExp('fill="#eeeeee"'))

  assert.doesNotMatch(html, new RegExp('message-math-source|merror'))

  assert.deepEqual(markdownWebLinks(source), [])

  const pending = String.raw`\[\frac{a}`
  const unfinished = renderMarkdown(pending)

  assert.doesNotMatch(unfinished, new RegExp('<svg'))

  assert.ok(unfinished.includes(pending))

  assert.match(renderMarkdown(pending + String.raw`{b}\]`), new RegExp('<svg'))

  const streaming = { streaming: true }
  const complete = pending + String.raw`{b}\]`
  const next = '\n\n' + String.raw`$$\ce{2H2 +`
  const partial = renderMarkdown(complete + next, undefined, streaming)

  assert.equal((partial.match(new RegExp('<svg ', 'g')) || []).length, 1)

  assert.match(partial, new RegExp('正在生成公式'))

  assert.doesNotMatch(partial, new RegExp('\\\\ce'))

  assert.doesNotMatch(
    renderMarkdown(
      complete + next + String.raw` O2 -> 2H2O}$$`,
      undefined,
      streaming,
    ),
    new RegExp('message-render-pending|message-math-source'),
  )

  for (const inline of [String.raw`物理 \(F=\dv{p}`, '行内 $E=mc^']) {
    assert.match(
      renderMarkdown(inline, undefined, streaming),
      new RegExp('正在生成公式'),
    )
  }

  assert.doesNotMatch(
    renderMarkdown('价格从 $5', undefined, streaming),
    new RegExp('message-render-pending'),
  )

  assert.match(
    renderMarkdown(String.raw`\[x+1\]。`, undefined, streaming),
    new RegExp('<svg'),
  )

  const literal = String.raw`\(x+1\)`
  const code = renderMarkdown(
    '`' + literal + '`\n\n~~~latex\n' + literal + '\n~~~',
  )

  assert.doesNotMatch(code, new RegExp('<svg'))

  assert.ok(code.includes(literal))

  assert.doesNotMatch(renderMarkdown('价格从 $5 到 $10'), new RegExp('<svg'))

  assert.match(
    renderMarkdown(String.raw`\[\unsupportedcommand{<img src=x>}\]`),
    new RegExp('message-math-source.*&lt;img src=x&gt;'),
  )
})

test('闭合的 Mermaid 流程图才标记渲染，流式正文及其他代码保持原样', (context) => {
  const sanitizer = Object.getOwnPropertyDescriptor(DOMPurify, 'sanitize')

  Reflect.set(DOMPurify, 'sanitize', (html: string) => html)

  context.after(() => {
    if (sanitizer) {
      Object.defineProperty(DOMPurify, 'sanitize', sanitizer)
    } else {
      Reflect.deleteProperty(DOMPurify, 'sanitize')
    }
  })

  const chart = 'flowchart TD\nA[开始] --> B{通过？}\nB -->|是| C[结束]'

  for (const language of ['mermaid', 'text', '']) {
    const source = '~~~' + language + '\n' + chart

    assert.doesNotMatch(
      renderMarkdown(source),
      new RegExp('data-message-flowchart'),
    )

    assert.match(
      renderMarkdown(source + '\n~~~'),
      new RegExp('data-message-flowchart'),
    )
  }

  assert.doesNotMatch(
    renderMarkdown('~~~javascript\n' + chart + '\n~~~'),
    new RegExp('data-message-flowchart'),
  )

  const flowcharts: string[] = []
  const stream = { streaming: true, flowcharts }
  const fence = '```mermaid\n%% 说明\n' + chart

  assert.match(
    renderMarkdown(fence, undefined, stream),
    new RegExp('正在生成流程图'),
  )

  assert.deepEqual(flowcharts, [])

  const ready = renderMarkdown(fence + '\n```', undefined, stream)

  assert.equal(flowcharts[0], '%% 说明\n' + chart + '\n')

  const image = 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E'

  assert.match(ready, new RegExp('data-message-flowchart="0"'))

  assert.equal(withNativeFlowchartImages(ready, [''], 'dark'), ready)

  const native = withNativeFlowchartImages(ready, [image], 'dark')
  const copied = native.match(new RegExp('data-code-copy="([^"]+)"'))?.[1]

  assert.ok(native.includes(image))

  assert.match(native, new RegExp('background:#191919'))

  assert.match(native, new RegExp('max-width:480px;height:240px'))

  assert.match(
    native,
    new RegExp('<a data-flowchart-preview="0">全屏预览<\\/a>'),
  )

  assert.match(
    withNativeFlowchartImages(ready, [image], 'light'),
    new RegExp('background:#ffffff'),
  )

  assert.equal(JSON.parse(decodeURIComponent(copied!)), flowcharts[0])
})

test('Codex 文件引用显示文件名，并通过现有文件链接传递原始路径', () => {
  const originalSanitize = DOMPurify.sanitize

  // Node 没有 DOM，仅检查交给清理器前的 Markdown 渲染结果。
  Reflect.set(DOMPurify, 'sanitize', (html: string) => html)

  try {
    const path = 'C:/Users/y2545.YZQ/Desktop/文案模板 en-US #100%.xlsx'
    const citation =
      ':codex-file-citation{path="' +
      path +
      '" artifact_kind="workbook" purpose="output"}'
    const otherPath = String.raw`D:\文档\报告 & <模板>.pdf`
    const other =
      ':codex-file-citation{purpose="output" path="' + otherPath + '"}'
    const html = renderMarkdown(citation + '\n\n- ' + other)
    const links = [
      ...html.matchAll(new RegExp('data-link-target="([^"]+)"', 'g')),
    ]

    assert.deepEqual(
      links.map((link) => decodeURIComponent(link[1])),
      [path, otherPath],
    )

    assert.equal(
      (html.match(new RegExp('href="#codex-file"', 'g')) || []).length,
      2,
    )

    assert.match(html, new RegExp('>文案模板 en-US #100%\\.xlsx<\\/a>'))

    assert.match(html, new RegExp('>报告 &amp; &lt;模板&gt;\\.pdf<\\/a>'))

    assert.doesNotMatch(html, new RegExp('codex-file-citation|artifact_kind'))

    assert.deepEqual(markdownWebLinks(citation), [])

    const ignored = [
      '`' + citation + '`',
      '```text\n' + citation + '\n```',
      citation.slice(0, -1),
      ':codex-file-citation{path="https://example.com/report.xlsx"}',
      ':codex-file-citation{path="/old.xlsx" path="/other.xlsx"}',
    ].join('\n\n')
    const ignoredHtml = renderMarkdown(ignored)

    assert.doesNotMatch(ignoredHtml, new RegExp('href="#codex-file"'))

    assert.match(ignoredHtml, new RegExp('<code[^>]*>:codex-file-citation'))
  } finally {
    if (originalSanitize) {
      Reflect.set(DOMPurify, 'sanitize', originalSanitize)
    } else {
      Reflect.deleteProperty(DOMPurify, 'sanitize')
    }
  }
})

test('提取网页链接兼容自动识别、实体和引用，排除代码并保留前 20 个不同链接', () => {
  const source = [
    '普通 **中文** 正文',
    'example.com',
    '<https://example.org>',
    '[本地服务](https&#58;//localhost)',
    '[引用][ref]',
    '[ref]: https://example.net',
    '`https://hidden.example`',
  ].join('\n\n')

  assert.deepEqual(markdownWebLinks(source), [
    'http://example.com',
    'https://example.org',
    'https://localhost',
    'https://example.net',
  ])
  const urls = Array.from(
    { length: 24 },
    (_, index) => `https://example.com/${index}`,
  )

  assert.deepEqual(
    markdownWebLinks([urls[0], ...urls].join('\n')),
    urls.slice(0, 20),
  )

  assert.deepEqual(markdownWebLinks('普通 **中文** 正文'), [])
})

test('隐藏读取网页入口时跳过链接扫描，实际富文本链接仍能点击', async () => {
  const links: string[] = []
  const hidden = ref(true)
  let scans = 0
  const component = compileComponent(
    new URL('../src/components/MarkdownContent.vue', import.meta.url),
    {
      'mp-html/dist/uni-app/components/mp-html/mp-html.vue': {
        props: ['content'],
        setup:
          (_props: unknown, { attrs }: { attrs: Record<string, unknown> }) =>
          () =>
            h('rich-text', attrs),
      },
      '@/services/markdown': {
        renderMarkdown: () => '<a>网页</a>',
        markdownWebLinks: () => {
          scans++

          return ['https://example.com']
        },
        withNativeCodeCopyActions,
      },
      '@/composables/useTheme': {
        useTheme: () => ({ value: () => '#aaaaaa' }),
      },
    },
    {},
    'app',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        source: '正文',
        hideWebpageAction: hidden.value,
        remoteImages: true,
        onLink: (url: string) => links.push(url),
      }),
  })

  app.mount(root)
  const richText = find(root, 'rich-text')

  assert.equal(scans, 0)

  assert.equal(find(root, 'button'), undefined)

  assert.ok(richText)

  assert.equal(richText.props['copy-link'], false)

  assert.equal(richText.props['lazy-load'], false)
  const tableStyles = richText.props['tag-style'] as Record<string, string>

  assert.match(
    tableStyles.th,
    new RegExp('text-align:left.*background:#aaaaaa'),
  )

  assert.match(
    tableStyles.td,
    new RegExp('min-width:84px.*border-bottom:1px solid'),
  )
  const tap = richText.props.onLinktap as (
    attributes: Record<string, string>,
  ) => void

  tap({ href: 'https://example.com' })

  tap({ href: '#codex-file', 'data-link-target': 'D:/Project/报告.docx' })

  assert.deepEqual(links, ['https://example.com', 'D:/Project/报告.docx'])

  hidden.value = false

  await nextTick()

  assert.equal(scans, 1)

  assert.ok(find(root, 'button'))

  app.unmount()
})

test('个人画像正文、雷达图说明和画像回答解析粗体与行内代码', (context) => {
  const sanitizer = Object.getOwnPropertyDescriptor(DOMPurify, 'sanitize')

  Reflect.set(DOMPurify, 'sanitize', (html: string) => html)

  context.after(() => {
    if (sanitizer) {
      Object.defineProperty(DOMPurify, 'sanitize', sanitizer)
    } else {
      Reflect.deleteProperty(DOMPurify, 'sanitize')
    }
  })

  const theme = { useTheme: () => ({ value: () => '#aaaaaa' }) }
  const markdown = compileComponent(
    new URL('../src/components/MarkdownContent.vue', import.meta.url),
    {
      'mp-html/dist/uni-app/components/mp-html/mp-html.vue': {
        render: () => h('rich-text'),
      },
      '@/composables/useTheme': theme,
    },
    {},
    'app',
  )
  const text = '**当时记录的结果。**助手报告 `Intl.NumberFormat` 异常。'
  const preview = {
    props: ['source', 'compact'],
    emits: ['link'],
    render(this: { source: string }) {
      const { blocks } = richTextPresentation(this.source).sections[0]

      return h('view', blocks.map((block) =>
        block.type === 'markdown' &&
        h(markdown, { source: block.text, documentEmphasis: true, documentLists: true }),
      ))
    },
  }
  const findings = [{ category: 'reasoning', markdown: text, sources: ['1'] }]
  const chat = { messages: [{ role: 'assistant', text }] }

  for (const [name, props] of [
    ['KnowledgeFindings', { findings, sources: [] }],
    ['KnowledgeProfileRadar', { analysis: { findings }, sources: [] }],
    ['KnowledgeProfileChat', { chat }],
  ] as const) {
    const component = compileComponent(
      new URL(
        `../src/pages/workspace/components/knowledge/${name}.vue`,
        import.meta.url,
      ),
      {
        '@/components/RichTextPreview.vue': preview,
        '@/components/AppInput.vue': { render: () => null },
        '@/composables/useTheme': theme,
      },
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () => h(component, { ...props, disabled: false }),
    })

    app.mount(root)

    context.after(() => app.unmount())

    const html = String(find(root, 'rich-text')?.props.content)

    assert.match(
      html,
      new RegExp('<strong>当时记录的结果。<\\/strong>助手报告'),
      name,
    )

    assert.match(html, new RegExp('<code>Intl\\.NumberFormat<\\/code>'), name)
  }
})

test('原生聊天的引用列表保留项目符号，关闭列表项卡片样式', (context) => {
  const source = [
    '> 您也可以自行查看：',
    '>',
    '> - [中国气象局](https://www.cma.gov.cn/)',
    '> - 手机自带的天气应用',
  ].join('\n')
  const render = context.mock.fn<typeof renderMarkdown>(
    () => '<blockquote><ul><li>正文</li></ul></blockquote>',
  )
  const component = compileComponent(
    new URL('../src/components/MarkdownContent.vue', import.meta.url),
    {
      'mp-html/dist/uni-app/components/mp-html/mp-html.vue': {
        render: () => h('rich-text'),
      },
      '@/services/markdown': {
        markdownWebLinks: () => [],
        renderMarkdown: render,
        withNativeCodeCopyActions,
      },
      '@/composables/useTheme': {
        useTheme: () => ({ value: () => '#aaaaaa' }),
      },
    },
    {},
    'app',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(component, { source, replyLayout: true }),
  })

  app.mount(root)

  context.after(() => app.unmount())

  const richText = find(root, 'rich-text')!
  const style = richText.props['tag-style'] as Record<string, string>

  assert.equal(render.mock.calls[0].arguments[0], source)

  assert.equal(render.mock.calls[0].arguments[2]?.unorderedItemStyle, undefined)

  assert.match(style.ul, new RegExp('list-style-type:disc'))

  assert.equal(style.li, 'margin:0 0 4px')

  assert.match(style.blockquote, new RegExp('border-left:2px solid'))
})

test('原生富文本正文保持不变时，分割线随主题切换', async (context) => {
  const theme = ref<ThemeName>('dark')
  const component = compileComponent(
    new URL('../src/components/MarkdownContent.vue', import.meta.url),
    {
      'mp-html/dist/uni-app/components/mp-html/mp-html.vue': {
        render: () => h('rich-text'),
      },
      '@/composables/useTheme': {
        useTheme: () => ({
          value: (token: ThemeToken) => themeValue(theme.value, token),
        }),
      },
    },
    {},
    'app',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(component, { source: '<p>正文</p><hr>', format: 'html' }),
  })

  app.mount(root)

  context.after(() => app.unmount())

  const dark = find(root, 'rich-text')!
  const darkStyle = dark.props['tag-style'] as Record<string, string>

  assert.equal(darkStyle.hr, 'border:0;border-top:1px solid #272727')

  theme.value = 'light'

  await nextTick()

  const light = find(root, 'rich-text')!
  const lightStyle = light.props['tag-style'] as Record<string, string>

  assert.notEqual(light, dark)

  assert.equal(light.props.content, dark.props.content)

  assert.equal(lightStyle.hr, 'border:0;border-top:1px solid #d8d8d8')
})
