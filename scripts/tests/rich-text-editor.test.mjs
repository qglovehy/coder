import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { compileStyle, parse } from '@vue/compiler-sfc'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const mobile = fileURLToPath(new URL('../../apps/mobile/', import.meta.url))
const requireFromMobile = createRequire(resolve(mobile, 'package.json'))
const imageId = 'b02d0b11-b5a7-4968-86cd-a19530dcde3a'

/** 使用公共编辑器及其真实样式，在浏览器中编辑一张笔记截图。
 * @param context 测试生命周期。
 * @param touch 是否使用窄屏触控视口。
 */
async function editorFixture(context, touch = false) {
  const browser = await chromium.launch({
    ...(process.env.CODER_TEST_BROWSER
      ? { executablePath: process.env.CODER_TEST_BROWSER }
      : process.platform === 'win32'
        ? { channel: 'msedge' }
        : {}),
  })

  context.after(() => browser.close())
  const page = await browser.newPage(
    touch
      ? {
          hasTouch: true,
          isMobile: true,
          viewport: { width: 400, height: 760 },
        }
      : {},
  )
  const filename = resolve(mobile, 'src/components/TiptapSurface.vue')
  const { descriptor } = parse(await readFile(filename, 'utf8'))
  const style = compileStyle({
    source: descriptor.styles[0].content,
    filename,
    id: 'data-v-editor',
    scoped: true,
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])
  const script = await build({
    stdin: {
      resolveDir: mobile,
      contents: `
        import { mountTiptap } from './src/components/tiptapEditor'
        import { restoreNoteMarkdown } from './src/pages/workspace/components/knowledge/noteMarkdown'
        import { renderMarkdown } from './src/services/markdown'
        const id = '${imageId}'
        const source = './' + id
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240"><rect width="480" height="240" fill="steelblue"/></svg>'
        const initial = '前文\\n\\n![截图](' + source + ')\\n\\n后文'
        let surface
        window.openDocument = (markdown = initial, readonly = false) => {
          surface?.destroy()
          window.saved = restoreNoteMarkdown(markdown, [id])
          surface = mountTiptap(document.querySelector('.tiptap-surface'), {
            initialMarkdown: window.saved, label: '笔记正文', placeholder: '',
            readonly, disabled: false, imagePaste: true, formatImages: true,
            images: { [source]: { src: 'data:image/svg+xml,' + encodeURIComponent(svg), label: '截图' } },
          }, {
            change: (markdown) => { window.saved = markdown },
            state() {}, pasteImages() {}, link() {}, previewImage() {},
            format: (event) => { window.formatEvent = event },
          })
        }
        window.editorCommand = (action, value) => surface.execute({ action, value })
        window.renderPreview = (markdown) => {
          document.querySelector('.markdown-preview').innerHTML = renderMarkdown(markdown, undefined, { documentEmphasis: true })
        }
        window.openDocument()
      `,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
  })

  await page.setContent(
    '<meta name="viewport" content="width=device-width, initial-scale=1"><main class="tiptap-surface" data-v-editor style="width:620px;max-width:100%;color:white;background:#202020;--rich-text-body-min-height:450px;--focus-ring:#8ab4f8;--surface-dialog:#303030;--neutral-dd:#ddd;--radius-6:6px"></main><section class="markdown-preview"></section>',
  )

  await page.addStyleTag({ content: style.code })

  await page.addScriptTag({ content: script.outputFiles[0].text })

  await page.locator('.rich-text-image img').evaluate((image) => image.decode())

  return page
}

/** 用浏览器触摸输入拖动手柄。
 * @param page 当前浏览器页面。
 * @param handle 触控手柄。
 * @param destination 手指松开的位置。
 */
async function dragWithTouch(page, handle, destination) {
  const session = await page.context().newCDPSession(page)
  const bounds = await handle.boundingBox()
  const start = {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  }

  try {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [start],
    })

    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [destination],
    })

    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
  } finally {
    await session.detach()
  }
}

test('富文本预览可拖选带格式的正文', async (context) => {
  const page = await editorFixture(context)
  const baseStyles = await readFile(
    requireFromMobile.resolve('@dcloudio/uni-h5/style/framework/base.css'),
    'utf8',
  )

  await page.addStyleTag({ content: baseStyles })

  await page.evaluate(() =>
    window.openDocument('Select **formatted** text.', true),
  )

  const paragraph = page.getByText('Select formatted text.', { exact: true })
  const bounds = await paragraph.evaluate((element) => {
    const range = document.createRange()

    range.selectNodeContents(element)

    return range.getBoundingClientRect().toJSON()
  })

  await page.mouse.move(bounds.left, bounds.top + bounds.height / 2)

  await page.mouse.down()

  await page.mouse.move(bounds.right + 2, bounds.top + bounds.height / 2, {
    steps: 8,
  })

  await page.mouse.up()

  assert.equal(
    await page.evaluate(() => window.getSelection()?.toString()),
    'Select formatted text.',
  )

  assert.equal(
    await page.getByRole('textbox').getAttribute('contenteditable'),
    'false',
  )
})

test('图片拖放和缩放可保存，重新打开或预览时保留尺寸', async (context) => {
  const page = await editorFixture(context)
  const image = page.locator('.rich-text-image img')
  const before = await image.boundingBox()

  await image.click()
  const handle = page.getByRole('button', { name: '调整图片尺寸' })
  const corner = await handle.boundingBox()

  await page.mouse.move(
    corner.x + corner.width / 2,
    corner.y + corner.height / 2,
  )

  await page.mouse.down()

  await page.mouse.move(
    corner.x + corner.width / 2 + 90,
    corner.y + corner.height / 2 + 25,
    {
      steps: 5,
    },
  )

  await page.mouse.up()

  const resized = await image.boundingBox()

  assert.equal(Math.round(resized.width), Math.round(before.width + 90))

  assert.equal(Math.round(resized.width / resized.height), 2)

  assert.match(
    await page.evaluate(() => window.saved),
    new RegExp('\\[width=450\\]'),
  )

  await image.dragTo(page.locator('.tiptap > p').first(), {
    targetPosition: { x: 1, y: 10 },
  })

  assert.match(
    await page.evaluate(() => window.saved),
    new RegExp('^!\\[截图\\]'),
  )

  assert.equal(await image.count(), 1)

  await image.click()
  const grip = await page.locator('.rich-text-image-move').boundingBox()
  const last = await page.locator('.tiptap > p').last().boundingBox()

  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)

  await page.mouse.down()

  await page.mouse.move(last.x + 1, last.y + 10, { steps: 8 })

  await page.mouse.up()

  const saved = await page.evaluate(() => window.saved)

  assert.match(saved, new RegExp('^前文\\n+!\\[截图\\]\\([^\\n]+\\)后文$'))

  assert.equal(await image.count(), 1)

  await page.evaluate(() => window.openDocument(window.saved, true))

  await image.evaluate((picture) => picture.decode())

  assert.equal(await image.count(), 1)

  assert.equal(Math.round((await image.boundingBox()).width), 450)

  assert.equal(
    await page.getByRole('button', { name: '调整图片尺寸' }).count(),
    0,
  )
})

test('AI 富文本直接替换正文，保留截图和历史，可保存并恢复文字颜色', async (context) => {
  const page = await editorFixture(context)
  const editor = page.getByRole('textbox')
  const original = await page.evaluate(() => window.saved)

  await page.evaluate(() => window.editorCommand('formatSource'))
  const { source } = await page.evaluate(() => window.formatEvent)

  assert.match(source, new RegExp('<img data-note-image="1">'))

  assert.doesNotMatch(source, new RegExp(imageId))

  await page.evaluate(() =>
    window.editorCommand('applyFormat', '<h2>整理后的标题</h2><p>少了原图</p>'),
  )

  assert.match(
    await page.evaluate(() => window.formatEvent.error),
    new RegExp('图片'),
  )

  assert.equal(await page.evaluate(() => window.saved), original)

  await page.evaluate(() => {
    window.editorCommand('formatSource')

    window.editorCommand(
      'applyFormat',
      '<h2>整理后的标题</h2><p><strong><span data-text-color="#567fd7">总结</span>与<mark data-background-color="#d6b640">下一步</mark></strong><img data-note-image="1" src="https://ignored.example.invalid/x"></p><script>alert(1)</script>',
    )
  })

  assert.equal(await page.evaluate(() => window.formatEvent.error), '')

  assert.equal(await editor.getAttribute('contenteditable'), 'true')

  await editor.getByRole('heading', { name: '整理后的标题' }).waitFor()

  await editor.locator('.rich-text-image img').waitFor()

  assert.equal(await editor.locator('.rich-text-image img').count(), 1)

  assert.equal(await editor.locator('script').count(), 0)

  await page.evaluate(() => window.editorCommand('undo'))

  assert.equal(await page.evaluate(() => window.saved), original)

  await page.evaluate(() => window.editorCommand('redo'))
  const saved = await page.evaluate(() => window.saved)

  await page.evaluate((markdown) => window.openDocument(markdown, true), saved)

  assert.equal(
    await editor
      .locator('strong [data-text-color]')
      .evaluate((element) => getComputedStyle(element).color),
    'rgb(86, 127, 215)',
  )

  assert.equal(
    await editor
      .locator('strong [data-background-color]')
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    'rgb(214, 182, 64)',
  )
})

test('预览保留标题中嵌套的工具栏格式，仅识别成对且无额外属性的标签', async (context) => {
  const page = await editorFixture(context)
  const source = [
    '## <span data-text-color="#ce5353"><u>重点看智能体如何失败</u>： </span>',
    '<u>**加粗**与<mark data-background-color="#abcdef">高亮</mark></u>',
    '<s>旧文</s><br>换行',
    '`<u>代码</u>` <u onclick="bad()">属性</u> <u>未闭合',
  ].join('\n\n')

  await page.evaluate((text) => {
    window.openDocument(text, true)

    window.renderPreview(text)
  }, source)

  for (const root of ['.markdown-preview', '.tiptap']) {
    const heading = page.locator(root + ' h2 u')

    assert.equal(await heading.count(), 1, await page.locator(root).innerHTML())

    assert.equal(await heading.textContent(), '重点看智能体如何失败')

    assert.equal(
      await heading.evaluate(
        (el) => getComputedStyle(el.querySelector('span') ?? el).color,
      ),
      'rgb(206, 83, 83)',
    )
  }
  const preview = page.locator('.markdown-preview')

  assert.equal(await preview.locator('u strong').count(), 1)

  assert.equal(await preview.locator('u mark').count(), 1)

  assert.equal(await preview.locator('s + br').count(), 1)

  assert.equal(await preview.locator('u').count(), 2)

  assert.match(
    await preview.textContent(),
    new RegExp('<u>代码<\\/u> <u onclick="bad\\(\\)">属性<\\/u> <u>未闭合'),
  )
})

test('知识库预览显示文字颜色和高亮，代码和不受支持的标签保留原文', async (context) => {
  const page = await editorFixture(context)
  const preview = page.locator('.markdown-preview')
  const source = [
    '## 数字世界的用户类型',
    '',
    '- **知识需求者：**搜索、询问。<span data-text-color="#ce5353">（注：被动接受推送 ≠ 不学习）</span>',
    '',
    '> <span data-text-color="#567fd7"><mark data-background-color="#D6B640">**省下时间。**</mark></span>',
    '',
    '`<span data-text-color="#ce5353">行内代码</span>`',
    '',
    '```html',
    '<mark data-background-color="#d6b640">代码块</mark>',
    '```',
    '',
    '<span data-text-color="#ce5353" style="position:fixed">额外样式</span>',
    '',
    '<mark data-background-color="#d6b640">标签尚未闭合',
  ].join('\n')

  await page.evaluate((markdown) => window.renderPreview(markdown), source)

  const textColor = preview.locator('li span')
  const highlight = preview.locator('blockquote mark')

  assert.equal(await textColor.count(), 1)

  assert.equal(await textColor.innerText(), '（注：被动接受推送 ≠ 不学习）')

  assert.equal(
    await textColor.evaluate((element) => getComputedStyle(element).color),
    'rgb(206, 83, 83)',
  )

  assert.equal(await highlight.locator('strong').innerText(), '省下时间。')

  assert.equal(
    await highlight.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
    'rgb(214, 182, 64)',
  )

  assert.equal(
    await highlight.evaluate((element) => getComputedStyle(element).color),
    'rgb(86, 127, 215)',
  )

  assert.doesNotMatch(
    await preview.locator('li').innerText(),
    new RegExp('data-text-color'),
  )

  assert.match(
    await preview.locator('p > code').innerText(),
    new RegExp('<span data-text-color='),
  )

  assert.match(
    await preview.locator('pre code').innerText(),
    new RegExp('<mark data-background-color='),
  )

  assert.equal(await preview.locator('span[style], mark[style]').count(), 3)

  assert.match(await preview.innerText(), new RegExp('style="position:fixed"'))

  assert.match(
    await preview.innerText(),
    new RegExp('<mark data-background-color="#d6b640">标签尚未闭合'),
  )
})

test('AI 可以等分正文原图，预览与确认分别保留原稿和撤销记录', async (context) => {
  const page = await editorFixture(context)
  const editor = page.getByRole('textbox')
  const original = await editor.innerText()

  await page.evaluate(() => {
    window.editorCommand('formatSource', 'images')

    window.editorCommand(
      'applyFormat',
      '<p>排版后的介绍</p><p><img data-note-image="1" data-note-sharpen="1" data-note-split="rows:3"></p>',
    )

    window.editorCommand('previewFormat', {})
  })

  await page.waitForFunction(() => window.formatEvent.preview)

  assert.equal(await editor.innerText(), original)

  const dimensions = await page.evaluate(async () => {
    const result = []

    for (const { mime, data } of Object.values(
      window.formatEvent.preview.images,
    )) {
      const image = new Image()

      image.src = 'data:' + mime + ';base64,' + data

      await image.decode()

      result.push([image.naturalWidth, image.naturalHeight])
    }

    return result
  })

  assert.deepEqual(dimensions, [
    [480, 80],
    [480, 80],
    [480, 80],
  ])

  await page.evaluate(() => window.editorCommand('confirmFormat'))

  assert.equal(await editor.locator('.rich-text-image img').count(), 3)

  await page.evaluate(() => window.editorCommand('undo'))

  assert.equal(await editor.innerText(), original)

  assert.equal(await editor.locator('.rich-text-image img').count(), 1)
})

test('AI 响应到达时保留等待期间的编辑，并可重新格式化', async (context) => {
  const page = await editorFixture(context)
  const editor = page.getByRole('textbox')

  await page.evaluate(() => window.editorCommand('formatSource'))

  await editor.fill('等待期间的新正文')

  await page.evaluate(() =>
    window.editorCommand('applyFormat', '<p>过期结果</p>'),
  )

  assert.match(
    await page.evaluate(() => window.formatEvent.error),
    new RegExp('正文已更改'),
  )

  assert.equal(await editor.innerText(), '等待期间的新正文')

  await page.evaluate(() => {
    window.editorCommand('formatSource')

    window.editorCommand('applyFormat', '## Markdown 标题\n\n等待期间的新正文')
  })

  assert.match(
    await page.evaluate(() => window.formatEvent.error),
    new RegExp('富文本正文'),
  )

  assert.equal(await editor.innerText(), '等待期间的新正文')

  await page.evaluate(() => {
    window.editorCommand('formatSource')

    window.editorCommand('applyFormat', '<h2>等待期间的新正文</h2>')
  })

  await editor.getByRole('heading', { name: '等待期间的新正文' }).waitFor()
})

test('中文紧接带颜色的粗体时，编辑、保存重开和预览保留两种格式', async (context) => {
  const page = await editorFixture(context)
  const editor = page.getByRole('textbox')
  const source = '要有**<span data-text-color="#567fd7">练习感</span>**。'
  const filename = resolve(mobile, 'src/components/H5MarkdownContent.vue')
  const { descriptor } = parse(await readFile(filename, 'utf8'))
  const style = compileStyle({
    source: descriptor.styles[0].content,
    filename,
    id: 'data-v-preview',
    scoped: true,
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])

  await page.addStyleTag({ content: 'body { font-weight: 500 }' + style.code })

  await page.locator('.markdown-preview').evaluate((element) => {
    element.classList.add('markdown-html')

    element.setAttribute('data-v-preview', '')
  })

  await page.evaluate((text) => window.openDocument(text), source)

  assert.equal(await editor.locator('p').first().innerText(), '要有练习感。')

  assert.deepEqual(await editor.locator('strong').allTextContents(), ['练习感'])

  await editor.locator('p').first().click()

  await page.keyboard.press('End')

  await page.keyboard.insertText('继续')

  await page.evaluate(() => {
    window.renderPreview(window.saved)

    window.openDocument(window.saved)
  })

  for (const surface of [editor, page.locator('.markdown-preview')]) {
    assert.equal(
      await surface.locator('p').first().innerText(),
      '要有练习感。继续',
    )

    assert.deepEqual(await surface.locator('strong').allTextContents(), [
      '练习感',
    ])

    const color = surface.locator('[data-text-color="#567fd7"]')

    assert.deepEqual(await color.allTextContents(), ['练习感'])

    assert.equal(
      await surface
        .locator('p')
        .first()
        .evaluate((p) => getComputedStyle(p).fontWeight),
      '400',
    )

    assert.equal(
      await color.evaluate((span) => getComputedStyle(span).fontWeight),
      '700',
    )
  }
})

test('重新打开笔记保留中文粗体标签，星号和代码可作为正文保存', async (context) => {
  const page = await editorFixture(context)
  const editor = page.getByRole('textbox')

  await page.evaluate(() => {
    window.editorCommand('formatSource')

    window.editorCommand(
      'applyFormat',
      '<ul><li><p><strong>1 阶问题：</strong>具体问题。</p></li><li><p><strong>调动表达思维： </strong>描述、定义、思考。</p></li></ul><p>乘法 2 * 3，<code>**示例：**正文</code></p><p><img data-note-image="1"></p>',
    )
  })

  assert.equal(await page.evaluate(() => window.formatEvent.error), '')

  const saved = await page.evaluate(() => window.saved)

  await page.evaluate((markdown) => window.openDocument(markdown), saved)

  assert.deepEqual(await editor.locator('li strong').allTextContents(), [
    '1 阶问题：',
    '调动表达思维：',
  ])

  assert.match(await editor.innerText(), new RegExp('乘法 2 \\* 3'))

  assert.equal(await editor.locator('code').innerText(), '**示例：**正文')
})

test('旧 Markdown 和编辑后重开保留标题、引用、列表、表格及行内格式', async (context) => {
  const page = await editorFixture(context)
  const editor = page.getByRole('textbox')
  const source = [
    '## 笔记',
    '',
    '> 备注：*斜体：*说明，***粗斜体：***补充。',
    '',
    '3. **重点： **继续',
    '   - [原文](https://example.com/notes) 与 ~~待删~~',
    '',
    '- [x] 已完成',
    '- [ ] 待确认',
    '',
    '| 名称 | 数量 |',
    '| --- | ---: |',
    '| 示例 | 2 |',
    '',
    '---',
    '',
    '```text',
    '**代码：**内容',
    '```',
    '',
    '保留 \\*\\*字面文本：\\*\\*示例',
  ].join('\n')

  await page.evaluate((markdown) => window.openDocument(markdown), source)

  for (const reopen of [true, false]) {
    assert.equal(await editor.locator('h2').innerText(), '笔记')

    assert.equal(
      await editor.locator('blockquote em').first().innerText(),
      '斜体：',
    )

    assert.equal(
      await editor
        .locator('blockquote strong em, blockquote em strong')
        .innerText(),
      '粗斜体：',
    )

    assert.equal(await editor.locator('ol').getAttribute('start'), '3')

    assert.equal(await editor.locator('ol strong').innerText(), '重点：')

    assert.equal(
      await editor.getByRole('link', { name: '原文' }).getAttribute('href'),
      'https://example.com/notes',
    )

    assert.equal(await editor.locator('s').innerText(), '待删')

    assert.equal(await editor.locator('input[type="checkbox"]').count(), 2)

    assert.equal(
      await editor.locator('input[type="checkbox"]').first().isChecked(),
      true,
    )

    assert.equal(
      await editor
        .locator('td')
        .last()
        .evaluate((cell) => cell.style.textAlign),
      'right',
    )

    assert.equal(await editor.locator('pre code').innerText(), '**代码：**内容')

    assert.match(
      await editor.innerText(),
      new RegExp('\\*\\*字面文本：\\*\\*示例'),
      await editor.innerHTML(),
    )

    if (reopen) {
      await editor.locator('h2').click()

      await page.keyboard.press('End')

      await page.keyboard.insertText('已编辑')

      await page.evaluate(() =>
        window.openDocument(window.saved.replace('笔记已编辑', '笔记')),
      )
    }
  }
})

test('窄屏可用触控手柄缩小图片并拖到其他段落', async (context) => {
  const page = await editorFixture(context, true)
  const image = page.locator('.rich-text-image img')
  const bounds = await image.boundingBox()

  await image.tap()
  const resize = page.getByRole('button', { name: '调整图片尺寸' })
  const corner = await resize.boundingBox()

  await dragWithTouch(page, resize, {
    x: corner.x + corner.width / 2 - 60,
    y: corner.y + corner.height / 2,
  })

  assert.equal(
    Math.round((await image.boundingBox()).width),
    Math.round(bounds.width - 60),
  )

  const first = await page.locator('.tiptap > p').first().boundingBox()

  await dragWithTouch(page, page.locator('.rich-text-image-move'), {
    x: first.x + 1,
    y: first.y + 10,
  })

  assert.match(
    await page.evaluate(() => window.saved),
    new RegExp('^!\\[截图\\].*\\[width=300\\].*前文'),
  )

  assert.equal(await image.count(), 1)
})

test('选中图片后回车或点旁边空白，可以继续输入正文', async (context) => {
  const page = await editorFixture(context)
  const image = page.locator('.rich-text-image img')

  await image.click()

  await page.keyboard.press('Enter')

  await page.keyboard.insertText('图片后新一行')

  assert.match(
    await page.evaluate(() => window.saved),
    new RegExp('\\)\\n\\n图片后新一行\\n\\n后文'),
  )

  await image.click()
  const bounds = await image.boundingBox()

  await page.mouse.click(
    bounds.x + bounds.width + 30,
    bounds.y + bounds.height / 2,
  )

  await page.keyboard.insertText('图片旁')

  assert.match(await page.evaluate(() => window.saved), new RegExp('\\)图片旁'))

  const editor = await page
    .getByRole('textbox', { name: '笔记正文' })
    .boundingBox()

  await page.mouse.click(editor.x + 20, editor.y + editor.height - 10)

  await page.keyboard.press('Enter')

  await page.keyboard.insertText('末尾新一行')

  assert.match(
    await page.evaluate(() => window.saved),
    new RegExp('后文\\n\\n末尾新一行$'),
  )
})
