import assert from 'node:assert/strict'
import test from 'node:test'
import { h } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('模型重试次数直接显示在会话正文，不进入折叠详情', () => {
  const stub = { render: () => h('stub') }
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageContent.vue',
      import.meta.url,
    ),
    {
      '@/components/AppScrollView.vue': stub,
      '@/components/MarkdownContent.vue': stub,
      '@/components/MixedAnswerContent.vue': stub,
      '@/components/CollapsePanel.vue': stub,
      '@/components/AppIcon.vue': stub,
      './MessageImage.vue': stub,
      './MessageAttachments.vue': stub,
      '@/composables/useWebPage': { useWebPage: () => ({ open: () => {} }) },
      '@/services/resourceLinks': { openMessageResource: () => {} },
    },
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(component, {
        projectId: 'project',
        expanded: false,
        item: {
          id: 'retry:turn',
          type: 'retry',
          text: '正在重试 2',
          status: 'inProgress',
        },
      }),
  })

  app.mount(root)

  assert.equal(
    find(root, (item) => item.props.role === 'status')?.props['aria-live'],
    'polite',
  )

  assert.ok(find(root, (item) => item.text === '正在重试 2'))

  app.unmount()
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 操作详情折叠时截图仍直接显示在会话中`, () => {
    const stub = { render: () => h('stub') }
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/chat/MessageContent.vue',
        import.meta.url,
      ),
      {
        '@/components/AppScrollView.vue': stub,
        '@/components/MarkdownContent.vue': stub,
        '@/components/MixedAnswerContent.vue': stub,
        '@/components/CollapsePanel.vue': {
          render: () => h('collapsed-details'),
        },
        '@/components/AppIcon.vue': stub,
        './MessageImage.vue': stub,
        './MessageAttachments.vue': {
          props: { files: Array, projectId: String, screenshots: Boolean },
          /** 暴露截图属性，确认图片不在被折叠的详情插槽中。 */
          render() {
            const props = this as unknown as {
              files: unknown[]
              screenshots: boolean
              projectId: string
            }

            return h('screenshots', {
              count: props.files.length,
              large: props.screenshots,
              project: props.projectId,
            })
          },
        },
        '@/composables/useWebPage': { useWebPage: () => ({ open: () => {} }) },
        '@/services/resourceLinks': { openMessageResource: () => {} },
        '@/services/toolPresentation': { toolHeading: () => '电脑操作 · 点击' },
      },
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          projectId: 'project',
          expanded: false,
          item: {
            id: 'computer',
            type: 'mcpToolCall',
            text: '电脑操作 · 点击',
            attachments: [
              {
                id: 'screenshot',
                name: '截图.jpg',
                kind: 'image',
                mime: 'image/jpeg',
                size: 10,
              },
            ],
          },
        }),
    })

    app.mount(root)

    assert.ok(find(root, 'collapsed-details'))

    assert.equal(find(root, 'screenshots')?.props.count, 1)

    assert.equal(find(root, 'screenshots')?.props.large, true)

    assert.equal(find(root, 'screenshots')?.props.project, 'project')

    app.unmount()
  })
}
