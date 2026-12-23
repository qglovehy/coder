import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MockAgent } from 'undici'
import { AttachmentStore } from '../src/services/AttachmentStore'
import { openChatFile } from '../src/services/ChatFiles'
import { readAssistantWebPage } from '../src/services/AssistantWebPage'
import {
  extractWebPage,
  publicWebAddress,
  readMediaMetadata,
  readWebPage,
  sanitizeRichText,
  webPageUrl,
} from '../src/services/WebPage'

test('网页地址拒绝执行协议、登录凭据、内网和无效输入', () => {
  for (const input of [
    'file:///D:/secret.txt',
    'javascript:alert(1)',
    'https://user:secret@example.com',
    'http://127.0.0.1',
    'http://[::1]',
    'http://192.168.1.1',
    'https://localhost',
    'https://example.local',
    'https://example.com:8787',
    null,
  ]) {
    assert.throws(() => webPageUrl(input))
  }

  assert.equal(
    webPageUrl('https://example.com/docs#section').href,
    'https://example.com/docs',
  )

  assert.equal(publicWebAddress('8.8.8.8'), true)

  assert.equal(publicWebAddress('2001:4860:4860::8888'), true)

  assert.equal(publicWebAddress('::ffff:127.0.0.1'), false)
})

test('静态阅读保留隐藏标签页正文，清理导航和脚本，并明确截断', () => {
  const page = extractWebPage(
    '<title>文档</title><nav>导航</nav><article>短摘要</article><main><h1>CLI</h1><section hidden><p>codex login status</p><pre>  第一行\n  第二行</pre></section><script>secret</script></main>',
    'https://example.com',
  )

  assert.match(page.text, new RegExp('codex login status'))

  assert.doesNotMatch(page.text, new RegExp('导航|secret|短摘要'))

  assert.match(page.text, new RegExp('第一行\\n第二行'))

  assert.equal(
    extractWebPage('x'.repeat(60001), 'https://example.com', false).truncated,
    true,
  )

  assert.throws(
    () => extractWebPage('<script>only script</script>', 'https://example.com'),
    new RegExp('正文'),
  )
})

test('HTML 富文本保留格式，移除资源、事件和执行协议', () => {
  const html = sanitizeRichText(
    '<h1 onclick="bad()">标题</h1><p><strong>加粗</strong><a href="javascript:bad()">恶意</a><a href="https://example.com" onclick="bad()">网页</a></p><img src="https://track.example.com"><script>bad()</script>',
  )

  assert.match(html, new RegExp('<strong>加粗<\\/strong>'))

  assert.match(html, new RegExp('href="https:\\/\\/example.com"'))

  assert.doesNotMatch(html, new RegExp('onclick|javascript|<img|<script'))
})

test('电脑网页读取支持相对重定向和 UTF-8 正文', async (context) => {
  const network = new MockAgent()

  context.after(() => network.close())

  network.disableNetConnect()

  network
    .get('https://example.com')
    .intercept({ path: '/old' })
    .reply(302, '', { headers: { location: '/new' } })

  network
    .get('https://example.com')
    .intercept({ path: '/new' })
    .reply(200, '<main><p>中文正文</p></main>', {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  const page = await readWebPage('https://example.com/old', network)

  assert.equal(page.url, 'https://example.com/new')

  assert.equal(page.text, '中文正文')
})

test('作品信息读取省略分享参数，仅提取公开标题和简介', async (context) => {
  const network = new MockAgent()

  context.after(() => network.close())

  network.disableNetConnect()

  network
    .get('https://example.com')
    .intercept({ path: '/work' })
    .reply(
      200,
      '<meta property="og:title" content="作品标题"><meta name="description" content="作品简介 https://example.com/share"><main>不传递正文</main>',
      {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      },
    )

  assert.deepEqual(
    await readMediaMetadata(
      'https://example.com/work?share=private',
      AbortSignal.timeout(5000),
      network,
    ),
    { title: '作品标题', description: '作品简介' },
  )
})

test('小R只读本轮明确提供的公开链接，返回正文及最终网址', async (context) => {
  const network = new MockAgent()
  const signal = new AbortController().signal
  const args = { url: 'https://example.com/document' }

  context.after(() => network.close())

  network.disableNetConnect()

  network
    .get('https://example.com')
    .intercept({ path: '/document' })
    .reply(
      200,
      '<title>测试文档</title><main>网页正文</main><script>隐藏脚本</script>',
      {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      },
    )

  await assert.rejects(
    readAssistantWebPage(args, '总结这段文字', signal, network),
    new RegExp('本轮用户消息'),
  )

  await assert.rejects(
    readAssistantWebPage(
      { url: 'http://127.0.0.1' },
      '阅读 http://127.0.0.1',
      signal,
      network,
    ),
    new RegExp('公网'),
  )

  assert.deepEqual(
    await readAssistantWebPage(args, '请阅读 ' + args.url, signal, network),
    { text: '测试文档\n\nhttps://example.com/document\n\n网页正文' },
  )
})

test('电脑网页读取拒绝重定向内网、二进制响应、HTTP 错误和超大内容', async (context) => {
  for (const scenario of ['private', 'binary', 'forbidden', 'large']) {
    const network = new MockAgent()

    context.after(() => network.close())

    network.disableNetConnect()
    const request = network.get('https://example.com').intercept({ path: '/' })

    if (scenario === 'private') {
      request.reply(302, '', { headers: { location: 'http://127.0.0.1' } })
    } else if (scenario === 'binary') {
      request.reply(200, 'binary', {
        headers: { 'content-type': 'application/pdf' },
      })
    } else if (scenario === 'forbidden') {
      request.reply(403, '')
    } else {
      request.reply(200, 'x'.repeat(4 * 1024 * 1024 + 1), {
        headers: { 'content-type': 'text/plain' },
      })
    }

    const expected =
      scenario === 'private'
        ? new RegExp('公网')
        : scenario === 'binary'
          ? new RegExp('HTML')
          : scenario === 'forbidden'
            ? new RegExp('HTTP 403')
            : new RegExp('4 MB')

    await assert.rejects(readWebPage('https://example.com', network), expected)
  }
})

test('项目文档副本保留原始字节、拒绝越界路径，富文本预览不会执行 HTML', () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-resource-'))
  const project = join(root, 'project')

  mkdirSync(project)
  const store = new AttachmentStore(join(root, 'attachments'))

  try {
    writeFileSync(
      join(project, '报告.docx'),
      Buffer.from([80, 75, 3, 4, 0, 255]),
    )

    writeFileSync(join(root, 'outside.txt'), 'outside')
    const file = store.snapshot('project', project, '报告.docx')

    assert.equal(file.name, '报告.docx')

    assert.deepEqual(
      Buffer.from(
        store.read('project', { id: file.id, offset: 0 }).data,
        'base64',
      ),
      readFileSync(join(project, '报告.docx')),
    )

    assert.throws(
      () => store.snapshot('project', project, '../outside.txt'),
      new RegExp('当前项目'),
    )

    assert.throws(
      () => store.read('other-project', { id: file.id, offset: 0 }),
      new RegExp('不可用'),
    )

    writeFileSync(
      join(project, 'preview.html'),
      '<p><strong>富文本</strong></p><script>bad()</script>',
    )
    const rich = store.snapshot('project', project, 'preview.html')
    const preview = store.previewText('project', rich.id)

    assert.equal(preview.format, 'html')

    assert.match(preview.text, new RegExp('<strong>富文本<\\/strong>'))

    assert.doesNotMatch(preview.text, new RegExp('script|bad\\(\\)'))
  } finally {
    store.close()

    rmSync(root, { recursive: true, force: true })
  }
})

test('聊天文件可预览，打开目录时选中文件，目录链接直接进入目录', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'coder-chat-files-')))
  const project = join(root, '项目')
  const outside = join(root, 'Maven 缓存')
  const store = new AttachmentStore(join(root, 'attachments'))
  const opened: [string, boolean][] = []

  /** 模拟电脑桌面操作。
   * @param path 已验证的真实路径。
   * @param selectFile 是否选中文件。
   */
  async function launch(path: string, selectFile: boolean) {
    opened.push([path, selectFile])
  }

  /** 按真实协议打开链接，仅替换操作系统入口。
   * @param path 客户端文件链接。
   * @param reveal 是否直接打开目录。
   */
  function openFile(path: string, reveal = false) {
    return openChatFile(store, 'project', project, path, reveal, launch)
  }

  try {
    mkdirSync(project)

    mkdirSync(outside)

    writeFileSync(join(project, '笔记 #1.markdown'), '# 标题')

    writeFileSync(join(project, '空.log'), '')

    writeFileSync(
      join(project, '配置.ini'),
      Buffer.from('\uFEFF[设置]', 'utf16le'),
    )

    writeFileSync(join(project, '坏图.png'), 'not an image')

    writeFileSync(join(project, '大文件.txt'), Buffer.alloc(1024 * 1024 + 1))

    writeFileSync(join(outside, 'lc-protocol.jar'), '只定位')

    writeFileSync(join(outside, 'secret.txt'), '项目外正文')

    symlinkSync(
      outside,
      join(project, '链接'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )

    const note = await openFile(
      pathToFileURL(join(project, '笔记 #1.markdown')).href,
    )

    assert.equal(note.kind === 'text' && note.page.format, 'markdown')

    assert.equal(note.kind === 'text' && note.page.text, '# 标题')
    const empty = await openFile('空.log')

    assert.equal(empty.kind === 'text' && empty.page.text, '')
    const config = await openFile('配置.ini')

    assert.equal(config.kind === 'text' && config.page.text, '[设置]')

    assert.deepEqual(opened, [])

    for (const path of [
      join(outside, 'lc-protocol.jar'),
      '链接/secret.txt',
      outside,
      '坏图.png',
      '大文件.txt',
    ]) {
      assert.deepEqual(await openFile(path), { kind: 'folder' })
    }

    assert.deepEqual(await openFile('笔记 #1.markdown', true), {
      kind: 'folder',
    })

    assert.deepEqual(opened, [
      [join(outside, 'lc-protocol.jar'), true],
      [join(outside, 'secret.txt'), true],
      [outside, false],
      [join(project, '坏图.png'), true],
      [join(project, '大文件.txt'), true],
      [join(project, '笔记 #1.markdown'), true],
    ])

    await assert.rejects(
      openFile('file://server/share/a.txt'),
      new RegExp('文件链接|无法打开'),
    )

    await assert.rejects(
      openFile('javascript:alert(1)'),
      new RegExp('无法打开'),
    )

    await assert.rejects(openFile('missing.txt'), new RegExp('不可访问'))

    assert.equal(opened.length, 6)
  } finally {
    store.close()

    rmSync(root, { recursive: true, force: true })
  }
})

test('无项目的聊天链接只在电脑上定位完整的本地路径', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'coder-local-link-')))
  const store = new AttachmentStore(join(root, 'attachments'))
  const opened: [string, boolean][] = []
  const openFile = (target: string) =>
    openChatFile(store, '', undefined, target, false, async (path, selectFile) => {
      opened.push([path, selectFile])
    })

  try {
    const pdf = join(root, '报告 #1.pdf')
    const note = join(root, '资料.md')

    writeFileSync(pdf, '%PDF-1.7\n')

    writeFileSync(note, '# 本地资料')

    assert.deepEqual(await openFile(pathToFileURL(pdf).href), { kind: 'folder' })

    assert.deepEqual(await openFile(note), { kind: 'folder' })

    assert.deepEqual(await openFile(root), { kind: 'folder' })

    await assert.rejects(openFile('资料.md'), new RegExp('完整的本地文件路径'))

    await assert.rejects(
      openFile(join(root, '已移动.pdf')),
      new RegExp('不可访问'),
    )

    await assert.rejects(
      openFile('file://server/share/report.pdf'),
      new RegExp('文件链接|无法打开'),
    )

    assert.deepEqual(opened, [
      [pdf, true],
      [note, true],
      [root, false],
    ])
  } finally {
    store.close()

    rmSync(root, { recursive: true, force: true })
  }
})

test('项目外仅预览当前助手答复明确链接的 Markdown，不能借目录链接读取其他文件', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'coder-reply-')))
  const project = join(root, '项目')
  const desktop = join(root, '桌面')
  const name = 'CodeR 小R - 本地助理业务需求.MD'
  const path = join(desktop, name)
  const store = new AttachmentStore(join(root, 'attachments'))
  const opened: string[] = []
  const launch = async (target: string) => {
    opened.push(target)
  }
  const openReply = (target: string, text: string, type = 'agentMessage') =>
    openChatFile(store, 'project', project, target, false, launch, [
      { id: 'turn', status: 'completed', items: [{ id: 'item', type, text }] },
    ])

  try {
    mkdirSync(project)

    mkdirSync(desktop)

    writeFileSync(path, '# 需求\n\n- 待办')

    symlinkSync(
      desktop,
      join(project, '链接'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    const url = pathToFileURL(path).href
    const reply = '[打开文档](' + url + ')'
    const preview = await openReply(path, reply)

    assert.equal(preview.kind, 'text')

    assert.equal(preview.page.format, 'markdown')

    assert.equal(preview.page.text, '# 需求\n\n- 待办')

    assert.deepEqual(opened, [])

    assert.equal((await openReply(path, reply, 'userMessage')).kind, 'folder')

    assert.equal((await openReply(path, '`' + reply + '`')).kind, 'folder')

    assert.equal(
      (await openReply(path, '[其他](' + url + '.bak)')).kind,
      'folder',
    )

    const alias = join(project, '链接', name)

    assert.equal(
      (await openReply(alias, '[链接](' + pathToFileURL(alias).href + ')'))
        .kind,
      'folder',
    )
    const other = path + '.txt'

    writeFileSync(other, '其他文件')

    assert.equal(
      (await openReply(other, '[文本](' + url + '.txt)')).kind,
      'folder',
    )

    assert.deepEqual(opened, [path, path, path, path, other])
  } finally {
    store.close()

    rmSync(root, { recursive: true, force: true })
  }
})
