import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resourceType } from '@coder/protocol/resources'
import {
  openMessageResource,
  resourceLink,
} from '../src/services/resourceLinks'
import { resourceTooltip } from '../src/services/resourceTarget'
import { markdownWebLinks } from '../src/services/markdown'
import { useWebPage } from '../src/composables/useWebPage'
import { transport } from '../src/services/transport'
import { message, messageNotice } from '../src/services/message'

test('资源分类保留 Office 原格式，识别图片、富文本和未知文件', () => {
  assert.equal(resourceType('报告.docx').kind, 'document')

  assert.equal(resourceType('slides.PPTX?download=1').kind, 'document')

  assert.equal(resourceType('report', 'application/pdf').kind, 'document')

  assert.equal(resourceType('photo.png').kind, 'image')

  assert.equal(resourceType('preview.html').kind, 'html')

  assert.equal(resourceType('README.md').kind, 'markdown')

  assert.equal(resourceType('data.unknown').kind, 'file')
})

test('消息链接区分网页与项目路径，保留 Windows 路径并拒绝执行协议', () => {
  assert.deepEqual(resourceLink('https://example.com/doc'), {
    kind: 'web',
    target: 'https://example.com/doc',
  })

  assert.deepEqual(resourceLink('D:/Project/report.docx:12'), {
    kind: 'local',
    target: 'D:/Project/report.docx',
  })

  assert.deepEqual(resourceLink('/tmp/report%20name.pdf'), {
    kind: 'local',
    target: '/tmp/report name.pdf',
  })

  for (const url of [
    'javascript:alert(1)',
    'data:text/html,bad',
    'mailto:test@example.com',
    '#fragment',
    'https://user:secret@example.com',
  ]) {
    assert.throws(() => resourceLink(url))
  }

  assert.deepEqual(
    markdownWebLinks(
      '[官方](https://example.com) [重复](https://example.com) [文件](D:/Project/a.docx)',
    ),
    ['https://example.com'],
  )
})

test('关闭阅读后旧网页请求不会覆盖新打开的富文本内容', async () => {
  const reader = useWebPage()
  const previous = transport.request
  let complete: ((value: unknown) => void) | undefined

  transport.request = <T>() =>
    new Promise<T>((resolve) => {
      complete = (value) => resolve(value as T)
    })

  try {
    const pending = reader.open('https://example.com')

    reader.close()

    reader.show({
      title: '文档',
      url: 'preview.html',
      text: '<strong>最新</strong>',
      format: 'html',
      truncated: false,
    })

    complete?.({
      title: '旧网页',
      url: 'https://example.com',
      text: '旧正文',
      truncated: false,
    })

    await pending

    assert.equal(reader.page.value?.title, '文档')

    assert.equal(reader.loading.value, false)
  } finally {
    transport.request = previous

    reader.close()
  }
})

test('聊天文件提示保留完整路径，文件 URL 的转义交给电脑解析', () => {
  const target = 'file:///D:/Project/a%20%23b.markdown:12'

  assert.deepEqual(resourceLink(target), {
    kind: 'local',
    target: 'file:///D:/Project/a%20%23b.markdown',
  })

  assert.equal(
    resourceTooltip(target),
    '预览文件，无法预览时打开目录\nfile:///D:/Project/a #b.markdown',
  )

  assert.equal(
    resourceTooltip('/Users/test/.m2/example.jar'),
    '在电脑上打开目录\n/Users/test/.m2/example.jar',
  )

  assert.equal(resourceTooltip('https://example.com'), '')
})

test('知识库图片复用文件阅读器，关闭后忽略迟到的附件分块', async (context) => {
  const reader = useWebPage()
  const target = {
    id: 'article',
    kind: 'source' as const,
    attachmentId: 'original',
    name: '附件.png',
    nativeOpen: true,
  }
  const reading = Promise.withResolvers<void>()
  const chunk = Promise.withResolvers<{ data: string; offset: number }>()

  context.after(reader.close)

  context.mock.method(transport, 'request', async (action, payload) => {
    assert.deepEqual(payload, {
      id: target.id,
      kind: target.kind,
      attachmentId: target.attachmentId,
      ...(action === 'knowledge.articleAttachmentRead' && { offset: 0 }),
    })

    if (action === 'knowledge.articleAttachmentPreview') {
      return {
        kind: 'image',
        file: { id: target.attachmentId, mime: 'image/png', size: 3, name: target.name, kind: 'image' },
        canReveal: true,
      }
    }

    assert.equal(action, 'knowledge.articleAttachmentRead')

    reading.resolve()

    return chunk.promise
  })

  const load = reader.openArticleFile(target)

  await reading.promise

  reader.close()

  chunk.resolve({ data: 'AAEC', offset: 3 })

  await load

  assert.equal(reader.visible.value, false)

  assert.equal(reader.image.value, undefined)

  await reader.openArticleFile(target)

  assert.deepEqual(reader.image.value, {
    source: 'data:image/png;base64,AAEC',
    name: target.name,
  })
})

test('聊天文件由电脑侧判定预览或目录，切换链接后忽略旧预览', async () => {
  const reader = useWebPage()
  const previous = transport.request
  let complete: ((value: unknown) => void) | undefined

  transport.request = <T>(action: string, payload: unknown) => {
    assert.equal(action, 'file.open')
    const fields = payload as {
      projectId: string
      path: string
      reveal?: boolean
    }

    assert.equal(fields.projectId, 'project')

    if (fields.path === '/work/old.md') {
      return new Promise<T>((resolve) => {
        complete = (value) => resolve(value as T)
      })
    }

    if (fields.path === '/maven/example.jar' || fields.reveal) {
      return Promise.resolve({ kind: 'folder' } as T)
    }

    assert.equal(fields.path, '/work/notes.md')

    return Promise.resolve({
      kind: 'text',
      canReveal: true,
      page: {
        title: 'notes.md',
        url: fields.path,
        text: '# 笔记',
        format: 'markdown',
        truncated: false,
      },
    } as T)
  }

  try {
    const old = openMessageResource('/work/old.md', 'project')

    assert.equal(reader.loading.value, true)

    await openMessageResource('notes.md', 'project', '/work/index.md')

    assert.equal(reader.page.value?.text, '# 笔记')

    assert.equal(reader.canReveal.value, true)

    complete?.({ kind: 'folder' })

    await old

    assert.equal(reader.visible.value, true)

    await reader.reveal()

    assert.equal(reader.visible.value, false)

    assert.equal(messageNotice.value?.text, '已在电脑上打开目录')

    await openMessageResource('/maven/example.jar', 'project')

    assert.equal(reader.visible.value, false)

    assert.equal(reader.page.value, null)
  } finally {
    transport.request = previous

    reader.close()

    message.close()
  }
})

test('小R回复里的桌面 PDF 无需项目即可在电脑上定位', async (context) => {
  const reader = useWebPage()
  const path = 'C:/Users/test/Desktop/巨人的工具（黑底白字）.pdf'
  const request = context.mock.method(transport, 'request', async () => ({
    kind: 'folder',
  }))

  context.after(reader.close)

  context.after(message.close)

  await openMessageResource(encodeURI(path), '')

  assert.equal(request.mock.callCount(), 1)

  assert.deepEqual(request.mock.calls[0].arguments, [
    'file.open',
    { projectId: '', path },
  ])

  assert.equal(reader.visible.value, false)

  assert.equal(messageNotice.value?.text, '已在电脑上打开目录')
})

test('无项目链接失败后可以重试，旧版代理不会收到项目附件读请求', async (context) => {
  const reader = useWebPage()
  const actions: string[] = []

  context.after(reader.close)

  context.after(message.close)

  context.mock.method(transport, 'request', async (action: string) => {
    actions.push(action)

    if (actions.length === 1) {
      throw new Error('暂不支持此操作：file.open')
    }

    return { kind: 'folder' }
  })

  await openMessageResource('/桌面/报告.pdf', '')

  assert.equal(reader.error.value, '暂不支持此操作：file.open')

  assert.deepEqual(actions, ['file.open'])

  reader.retry()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.deepEqual(actions, ['file.open', 'file.open'])

  assert.equal(reader.visible.value, false)
})

test('旧电脑代理仍能通过原接口预览 Markdown 文件', async () => {
  const reader = useWebPage()
  const previous = transport.request
  const actions: string[] = []

  transport.request = async <T>(action: string) => {
    actions.push(action)

    switch (action) {
      case 'file.open':
        throw new Error('会话无效')
      case 'file.prepare':
        return { id: 'file', name: '旧文件.md', mime: 'text/markdown' } as T
      case 'file.preview':
        return {
          title: '旧文件.md',
          url: '/work/旧文件.md',
          text: '**历史内容**',
          format: 'markdown',
          truncated: false,
        } as T
      default:
        assert.fail(action)
    }
  }

  try {
    await reader.openFile('project', '旧文件.md')

    assert.deepEqual(actions, ['file.open', 'file.prepare', 'file.preview'])

    assert.equal(reader.page.value?.text, '**历史内容**')

    assert.equal(reader.canReveal.value, false)
  } finally {
    transport.request = previous

    reader.close()
  }
})

test('图片解码失败时保留路径，目录打开失败后可以重试', async () => {
  const reader = useWebPage()
  const previous = transport.request
  let opens = 0

  transport.request = async <T>(action: string, fields: unknown) => {
    if (action === 'attachment.read') {
      return { data: 'YQ==', offset: 1 } as T
    }

    assert.equal(action, 'file.open')

    if ((fields as { reveal?: boolean }).reveal) {
      opens++

      if (opens === 1) {
        throw new Error('电脑桌面未登录')
      }

      return { kind: 'folder' } as T
    }

    return {
      kind: 'image',
      canReveal: true,
      file: {
        id: 'file',
        name: '坏图.png',
        mime: 'image/png',
        kind: 'image',
        size: 1,
      },
    } as T
  }

  try {
    await reader.openFile('project', '坏图.png')

    assert.equal(reader.image.value?.source, 'data:image/png;base64,YQ==')

    reader.onImageError()

    await new Promise<void>((resolve) => setImmediate(resolve))

    assert.equal(reader.error.value, '此图片无法预览')

    assert.equal(reader.url.value, '坏图.png')

    assert.equal(messageNotice.value?.text, '电脑桌面未登录')

    assert.equal(reader.visible.value, true)

    await reader.reveal()

    assert.equal(opens, 2)

    assert.equal(reader.visible.value, false)
  } finally {
    transport.request = previous

    reader.close()

    message.close()
  }
})
