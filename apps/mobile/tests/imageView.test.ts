import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive, ref } from 'vue'
import type { RemoteAttachment, RemoteItem } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const image: RemoteAttachment = {
  id: 'image',
  name: 'preview.png',
  kind: 'image',
  mime: 'image/png',
  size: 2048,
}

/** 编译真实消息、缩略图和附件逻辑，替换传输与大图容器。
 * @param request 图片元数据的服务请求。
 * @param preferences 当前代理的连接设置。
 * @param read 读取图片内容，可记录重复请求。
 * @param platform 可选的 uni-app 条件编译平台。
 */
function component(
  request: (action: string, payload: unknown) => Promise<RemoteAttachment>,
  preferences = reactive({ agentUrl: 'ws://test', agentToken: 'test-token' }),
  read = async (_project: string, file: RemoteAttachment) =>
    'data:image/png;base64,' + file.id,
  platform?: 'h5' | 'app',
) {
  const strip = compileComponent(
    new URL('../src/components/AttachmentStrip.vue', import.meta.url),
    {
      './AppIcon.vue': { render: () => h('icon') },
    },
    {},
    platform,
  )
  const attachments = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageAttachments.vue',
      import.meta.url,
    ),
    {
      '@/components/AttachmentStrip.vue': strip,
      '@/components/AttachmentPreview.vue': {
        props: ['source'],
        setup: (props: { source: string }) => () =>
          h('preview', { source: props.source }),
      },
      '@/services/attachments': { readAttachmentImage: read },
      '@/services/resourceLinks': { openStoredResource: async () => {} },
      '@/composables/useMessageError': { useMessageError: () => {} },
    },
    {},
    platform,
  )
  const card = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageImage.vue',
      import.meta.url,
    ),
    {
      './MessageAttachments.vue': attachments,
      '@/components/AppIcon.vue': { render: () => h('icon') },
      '@/services/transport': { transport: { request } },
      '@/store/preferences': { usePreferencesStore: () => preferences },
    },
    { Error },
    platform,
  )

  return compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageContent.vue',
      import.meta.url,
    ),
    {
      './MessageImage.vue': card,
      './MessageAttachments.vue': attachments,
      '@/components/MarkdownContent.vue': { render: () => null },
      '@/components/MixedAnswerContent.vue': { render: () => null },
      '@/components/CollapsePanel.vue': { render: () => h('collapse') },
      '@/composables/useWebPage': { useWebPage: () => ({ open: () => {} }) },
      '@/services/resourceLinks': { openMessageResource: () => {} },
    },
    {},
    platform,
  )
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 导入用户消息显示实际提问、图片预览和失效附件，不展示伪造大小',
    async () => {
      let reads = 0
      const view = component(
        async () => {
          throw new Error('用户附件不请求图片工具接口')
        },
        undefined,
        async (_project, file) => {
          reads++

          return 'data:image/png;base64,' + file.id
        },
        platform,
      )
      const expired: RemoteAttachment = {
        id: 'expired',
        name: '旧截图.png',
        mime: 'image/png',
        kind: 'image',
        size: 0,
        unavailableReason: '原文件已移动或删除',
      }
      const item = ref<RemoteItem>({
        id: 'desktop-user',
        type: 'userMessage',
        text: 'select得短一点',
        attachments: [image, expired],
      })
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(view, {
            item: item.value,
            expanded: false,
            projectId: 'project',
            threadId: 'thread',
          }),
      })

      app.mount(root)

      try {
        await settle()

        assert.equal(
          find(
            find(root, (element) => element.props.class === 'user-text')!,
            (element) => element.type === 'text',
          )?.text,
          'select得短一点',
        )

        assert.equal(
          find(root, 'image')?.props.src,
          'data:image/png;base64,image',
        )

        assert.equal(reads, 1, '失效附件不自动发起无效请求')

        assert.ok(
          find(root, (element) => element.text === '原文件已移动或删除'),
        )

        assert.equal(
          find(root, (element) => element.text === '1 KB'),
          undefined,
        )

        const preview = find(
          root,
          (element) => element.props['aria-label'] === '预览 preview.png',
        )!.props.onClick as () => void

        preview()

        await settle()

        assert.equal(
          find(root, 'preview')?.props.source,
          'data:image/png;base64,image',
        )

        assert.equal(reads, 1)

        const missing = find(
          root,
          (element) =>
            element.props['aria-label'] === '旧截图.png · 原文件已移动或删除',
        )!.props.onClick as () => void

        missing()

        await settle()

        assert.equal(
          find(root, (element) => element.props.class === 'error-text')?.text,
          '原文件已移动或删除',
        )

        item.value = {
          ...item.value,
          attachments: [
            image,
            { ...image, id: 'restored', name: expired.name },
          ],
        }

        await settle()

        assert.equal(reads, 2)

        assert.equal(
          find(root, (element) => element.props.class === 'error-text'),
          undefined,
          '恢复后移除旧错误',
        )
      } finally {
        app.unmount()
      }
    },
  )
}

/** 等待异步图片和真实 Vue 模板更新。 */
async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve))

  await nextTick()
}

test('imageView 自动展示输入框同款缩略图，点击复用图片并打开大图，不再显示工具占位正文', async () => {
  const calls: unknown[] = []
  let reads = 0
  const view = component(
    async (action, payload) => {
      calls.push([action, payload])

      return image
    },
    undefined,
    async () => {
      reads++

      return 'data:image/png;base64,picture'
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(view, {
        projectId: 'project',
        threadId: 'thread',
        item: { id: 'view', type: 'imageView', text: 'imageView' },
        expanded: false,
      }),
  })

  app.mount(root)

  try {
    await settle()

    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
      [
        'image.prepare',
        { projectId: 'project', threadId: 'thread', itemId: 'view' },
      ],
    ])

    assert.equal(
      find(root, 'image')?.props.src,
      'data:image/png;base64,picture',
    )

    assert.equal(find(root, 'collapse'), undefined)

    assert.equal(
      find(root, (item) => item.text === 'imageView'),
      undefined,
    )

    ;(
      find(root, (item) => item.props['aria-label'] === '预览 preview.png')!
        .props.onClick as () => void
    )()

    await settle()

    assert.equal(
      find(root, 'preview')?.props.source,
      'data:image/png;base64,picture',
    )

    assert.equal(reads, 1)
  } finally {
    app.unmount()
  }
})

test('图片不可用时显示原因并允许重试，读取中不重复发请求', async () => {
  let count = 0
  let finish!: (file: RemoteAttachment) => void
  const view = component(async () => {
    count++

    if (count === 1) {
      throw new Error('原图片已移动或删除，暂时无法预览')
    }

    return new Promise<RemoteAttachment>((resolve) => {
      finish = resolve
    })
  })
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(view, {
        projectId: 'project',
        threadId: 'thread',
        item: { id: 'view', type: 'imageView', text: '查看图片' },
        expanded: false,
      }),
  })

  app.mount(root)

  try {
    await settle()

    assert.ok(find(root, (item) => item.text.includes('原图片已移动或删除')))
    const retry = find(
      root,
      (item) => item.props['aria-label'] === '重新读取图片',
    )!.props.onClick as () => void

    retry()

    retry()

    assert.equal(count, 2)

    finish(image)

    await settle()

    assert.ok(find(root, 'image'))

    assert.equal(
      find(root, (item) => item.text.includes('原图片已移动或删除')),
      undefined,
    )
  } finally {
    app.unmount()
  }
})

test('旧电脑代理不支持预览接口时明确提示重启，仍保留重试入口', async () => {
  const view = component(async () => {
    throw new Error('暂不支持此操作：image.prepare')
  })
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(view, {
        projectId: 'project',
        threadId: 'thread',
        item: { id: 'view', type: 'imageView', text: '查看图片' },
        expanded: false,
      }),
  })

  app.mount(root)

  try {
    await settle()

    assert.ok(find(root, (item) => item.text.includes('请重启电脑代理')))

    assert.equal(
      find(root, (item) => item.props['aria-label'] === '重新读取图片')?.props
        .disabled,
      false,
    )
  } finally {
    app.unmount()
  }
})

test('切换会话或连接口令后丢弃迟到图片，卸载后不继续读取附件', async () => {
  const preferences = reactive({
    agentUrl: 'ws://test',
    agentToken: 'old-token',
  })
  const completions: ((file: RemoteAttachment) => void)[] = []
  const threadId = ref('old')
  const reads: string[] = []
  const view = component(
    () => new Promise<RemoteAttachment>((resolve) => completions.push(resolve)),
    preferences,
    async (_project, file) => {
      reads.push(file.id)

      return 'data:image/png;base64,' + file.id
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(view, {
        projectId: 'project',
        threadId: threadId.value,
        item: { id: 'view', type: 'imageView', text: '查看图片' },
        expanded: false,
      }),
  })

  app.mount(root)

  try {
    threadId.value = 'new'

    await nextTick()

    completions[1]({ ...image, id: 'new' })

    await settle()

    completions[0]({ ...image, id: 'old' })

    await settle()

    assert.equal(find(root, 'image')?.props.src, 'data:image/png;base64,new')

    assert.deepEqual(reads, ['new'])

    preferences.agentToken = 'new-token'

    await nextTick()

    assert.equal(find(root, 'image'), undefined)

    app.unmount()

    completions[2]({ ...image, id: 'after-unmount' })

    await settle()

    assert.deepEqual(reads, ['new'])
  } finally {
    app.unmount()
  }
})
