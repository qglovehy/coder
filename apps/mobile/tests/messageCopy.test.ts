import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { h, nextTick, ref } from 'vue'
import { copyBrowserMessage } from '../src/services/browserClipboard'
import { copyChatMessage } from '../src/services/messageClipboard'
import { transport } from '../src/services/transport'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII='
const source = 'data:image/png;base64,' + png

/** Restore browser globals after exercising the real clipboard implementation.
 * @param context Test cleanup owner.
 * @param values Browser APIs supplied for this scenario.
 */
function globals(context: TestContext, values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)

    Object.defineProperty(globalThis, key, { configurable: true, value })

    context.after(() => {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    })
  }
}

/** Capture native item representations without granting system clipboard access. */
class ClipboardEntry {
  /** Retain browser payloads, including promises started inside the click event.
   * @param data MIME representations passed to ClipboardItem.
   */
  constructor(readonly data: Record<string, Blob | Promise<Blob>>) {}
}

test('图文复制立即发起一次剪贴板写入，保留全部图片、原始文字与 PNG 格式，HTML 内容转义', async (context) => {
  let written: ClipboardEntry[] = []
  let release!: (images: { source: string; name: string }[]) => void
  const pending = new Promise<{ source: string; name: string }[]>((resolve) => {
    release = resolve
  })
  const blobs = new Map<string, Blob>()

  globals(context, {
    ClipboardItem: ClipboardEntry,
    navigator: {
      clipboard: {
        write: async (items: ClipboardEntry[]) => {
          written = items

          for (const [type, value] of Object.entries(items[0].data)) {
            blobs.set(type, await value)
          }
        },
      },
    },
  })
  const text = '原始文字\n<script>alert("x")</script> & 🙂'
  const copy = copyBrowserMessage(
    text,
    () => pending,
    () => false,
  )

  assert.equal(
    written.length,
    1,
    '远程图片返回前就调用 write，以保留浏览器用户手势',
  )

  release([
    { source, name: '图"一.png' },
    { source, name: '图二.png' },
  ])

  await copy

  assert.equal(await blobs.get('text/plain')!.text(), text)
  const html = await blobs.get('text/html')!.text()

  assert.equal((html.match(new RegExp('<img ', 'g')) || []).length, 2)

  assert.ok(html.includes('data-coder-message="1"'))

  assert.ok(html.includes('图&quot;一.png'))

  assert.ok(html.includes('&lt;script&gt;'))

  assert.equal(html.includes('<script>'), false)

  assert.equal(blobs.get('image/png')!.type, 'image/png')
})

test('图片读取失败、切换消息和剪贴板拒绝都不能误报图文复制成功', async (context) => {
  globals(context, {
    ClipboardItem: ClipboardEntry,
    navigator: {
      clipboard: {
        write: async (items: ClipboardEntry[]) => {
          await Promise.all(Object.values(items[0].data))
        },
      },
    },
  })

  await assert.rejects(
    copyBrowserMessage(
      '正文',
      async () => {
        throw new Error('图片读取失败')
      },
      () => false,
    ),
    new RegExp('图片读取失败'),
  )

  await assert.rejects(
    copyBrowserMessage(
      '正文',
      async () => [{ source, name: '图片.png' }],
      () => true,
    ),
    new RegExp('复制已取消'),
  )

  context.mock.method(navigator.clipboard, 'write', async () => {
    throw new Error('NotAllowedError')
  })

  await assert.rejects(
    copyBrowserMessage(
      '正文',
      async () => [{ source, name: '图片.png' }],
      () => false,
    ),
    new RegExp('请允许剪贴板访问'),
  )
})

test('从同一项目按原顺序读取全部图片，不复制非图片附件内容，纯文字不读取图片', async (context) => {
  const reads: unknown[] = []
  let item: ClipboardEntry | undefined
  let text = ''

  globals(context, {
    ClipboardItem: ClipboardEntry,
    navigator: {
      clipboard: {
        write: async (items: ClipboardEntry[]) => {
          item = items[0]

          await Promise.all(Object.values(items[0].data))
        },
      },
    },
    uni: {
      setClipboardData: (options: { data: string; success: () => void }) => {
        text = options.data

        options.success()
      },
    },
  })

  context.mock.method(transport, 'request', async (action, payload) => {
    assert.equal(action, 'attachment.read')

    reads.push(payload)

    return { data: png, offset: Buffer.from(png, 'base64').length }
  })
  const image = {
    id: 'one',
    kind: 'image' as const,
    mime: 'image/png',
    size: Buffer.from(png, 'base64').length,
    name: '一.png',
  }
  const result = await copyChatMessage(
    'project',
    {
      id: 'message',
      type: 'userMessage',
      text: '文字',
      attachments: [
        image,
        { ...image, id: 'file', kind: 'file' },
        { ...image, id: 'two', name: '二.png' },
      ],
    },
    () => false,
  )

  assert.equal(result.images, 2)

  assert.deepEqual(reads, [
    { projectId: 'project', id: 'one', offset: 0 },
    { projectId: 'project', id: 'two', offset: 0 },
  ])

  assert.equal(
    (await (await item!.data['text/html']).text()).match(
      new RegExp('<img ', 'g'),
    )?.length,
    2,
  )

  await copyChatMessage(
    'project',
    { id: 'message', type: 'agentMessage', text: '**代码原文**\nnext' },
    () => false,
  )

  assert.equal(text, '**代码原文**\nnext')

  assert.equal(reads.length, 2)
})

test('图片读取失败或剪贴板拒绝时静默复制原文，纯图片失败不覆盖剪贴板', async (context) => {
  const copied: string[] = []

  globals(context, {
    ClipboardItem: ClipboardEntry,
    navigator: {
      clipboard: {
        write: async () => {
          throw new Error('NotAllowedError')
        },
      },
    },
    uni: {
      setClipboardData: (options: { data: string; success: () => void }) => {
        copied.push(options.data)

        options.success()
      },
    },
  })

  context.mock.method(transport, 'request', async () => {
    throw new Error('原图片已删除')
  })
  const item = {
    id: 'item',
    type: 'userMessage',
    text: '需要保留的原文',
    attachments: [
      {
        id: 'file',
        kind: 'image' as const,
        name: '图片.png',
        mime: 'image/png',
        size: 1,
      },
    ],
  }
  const result = await copyChatMessage('project', item, () => false)

  assert.equal(result.textOnly, true)

  assert.deepEqual(copied, ['需要保留的原文'])

  await copyChatMessage('project', { ...item, text: '' }, () => false)

  assert.deepEqual(copied, ['需要保留的原文'])
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' 复制按钮避免重复提交，只复制文本时不提示图片失败，切换会话后忽略旧结果',
    async () => {
      let calls = 0
      let release!: (value: { images: number; textOnly: boolean }) => void
      const notices: string[] = []
      const thread = ref('one')
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/MessageCopyButton.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => h('icon') },
          '@/services/messageClipboard': {
            copyChatMessage: async () => {
              calls++

              return await new Promise((resolve) => {
                release = resolve
              })
            },
          },
          '@/services/message': {
            message: {
              success: (text: string) => notices.push(text),
              warning: (text: string) => notices.push(text),
              error: (text: string) => notices.push(text),
            },
          },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            projectId: 'project',
            threadId: thread.value,
            item: {
              id: 'item',
              type: 'userMessage',
              text: '正文',
              attachments: [
                {
                  id: 'file',
                  kind: 'image',
                  name: '图片.png',
                  mime: 'image/png',
                  size: 1,
                },
              ],
            },
          }),
      })

      app.mount(root)

      try {
        const button = find(root, 'button')!
        const click = () =>
          (button.props.onClick as (event: unknown) => Promise<void>)({
            stopPropagation: () => {},
          })

        assert.equal(button.props['aria-label'], '复制文字和图片')
        const pending = click()

        await nextTick()

        assert.equal(button.props.disabled, true)

        await click()

        assert.equal(calls, 1)

        release({ images: 0, textOnly: true })

        await pending

        assert.equal(notices[0], '已复制')
        const stale = click()

        thread.value = 'two'

        await nextTick()

        release({ images: 2, textOnly: false })

        await stale

        assert.equal(notices.length, 1)
      } finally {
        app.unmount()
      }
    },
  )
}
