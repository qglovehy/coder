import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import type { RemoteAttachment } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

const image: RemoteAttachment = {
  id: 'image',
  name: 'image.png',
  size: 2048,
  mime: 'image/png',
  kind: 'image',
}
const document: RemoteAttachment = {
  id: 'document',
  name: 'notes.txt',
  size: 1024,
  mime: 'text/plain',
  kind: 'file',
}

/** 编译消息附件及共用卡片，替换网络和大图弹窗。
 * @param readAttachmentImage 图片读取替身。
 */
function component(
  readAttachmentImage: (
    project: string,
    file: RemoteAttachment,
  ) => Promise<string>,
) {
  const strip = compileComponent(
    new URL('../src/components/AttachmentStrip.vue', import.meta.url),
    {
      './AppIcon.vue': { render: () => h('icon') },
    },
  )

  return compileComponent(
    new URL(
      '../src/pages/workspace/components/chat/MessageAttachments.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AttachmentStrip.vue': strip,
      '../../../../components/AttachmentPreview.vue': {
        props: ['source'],
        /** 暴露大图源，供测试验证点击预览结果。 */
        render() {
          return h('preview', { source: (this as { source: string }).source })
        },
      },
      '../../../../services/attachments': { readAttachmentImage },
      '../../../../services/resourceLinks': {
        openStoredResource: async () => {},
      },
      '../../../../composables/useMessageError': { useMessageError: () => {} },
    },
  )
}

/** 等待图片读取和 Vue 模板更新。 */
async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve))

  await nextTick()
}

test('桌面操作截图自动显示完整画面，不提供点击放大或预览弹层', async () => {
  let calls = 0
  const view = component(async () => {
    calls++

    return 'data:image/png;base64,picture'
  })
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(view, { projectId: 'project', files: [image], screenshots: true }),
  })

  app.mount(root)

  await settle()

  assert.equal(find(root, 'image')?.props.mode, 'aspectFit')

  assert.equal(
    find(root, (entry) => entry.props['aria-label'] === '预览 image.png'),
    undefined,
  )

  assert.equal(find(root, 'preview'), undefined)

  assert.equal(calls, 1)

  app.unmount()
})

test('操作截图自动读取失败仍可重试，成功后只显示截图，不打开弹层', async () => {
  let calls = 0
  const view = component(async () => {
    calls++

    if (calls === 1) {
      throw new Error('读取失败')
    }

    return 'retried-image'
  })
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(view, { projectId: 'project', files: [image], screenshots: true }),
  })

  app.mount(root)

  await settle()

  const click = find(
    root,
    (entry) => entry.props['aria-label'] === '重新读取 image.png',
  )!.props.onClick as () => void

  click()

  await settle()

  assert.equal(find(root, 'image')?.props.src, 'retried-image')

  assert.equal(find(root, 'preview'), undefined)

  assert.equal(calls, 2)

  app.unmount()
})

test('提问自动展示图片缩略图和普通附件，点击复用正在读取的图片', async () => {
  let finish!: (source: string) => void
  const calls: string[] = []
  const view = component(async (_project, file) => {
    calls.push(file.id)

    return new Promise<string>((resolve) => {
      finish = resolve
    })
  })
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(view, { projectId: 'project', files: [image, document] }),
  })

  app.mount(root)

  assert.deepEqual(calls, ['image'])
  const click = find(
    root,
    (item) => item.props['aria-label'] === '预览 image.png',
  )?.props.onClick as () => void

  click()

  assert.deepEqual(calls, ['image'])

  finish('data:image/png;base64,picture')

  await settle()

  assert.equal(find(root, 'image')?.props.src, 'data:image/png;base64,picture')

  assert.ok(find(root, (item) => item.text === 'notes.txt'))

  assert.equal(
    find(root, 'preview')?.props.source,
    'data:image/png;base64,picture',
  )

  app.unmount()
})

test('切换项目后旧图片读取结果不能覆盖新缩略图', async () => {
  const completions = new Map<string, (source: string) => void>()
  const view = component(
    (project) =>
      new Promise<string>((resolve) => {
        completions.set(project, resolve)
      }),
  )
  const projectId = ref('old')
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(view, { projectId: projectId.value, files: [image] }),
  })

  app.mount(root)

  projectId.value = 'new'

  await nextTick()

  completions.get('new')!('new-picture')

  await settle()

  completions.get('old')!('old-picture')

  await settle()

  assert.equal(find(root, 'image')?.props.src, 'new-picture')

  assert.equal(find(root, 'preview')?.props.source, '')

  app.unmount()
})
