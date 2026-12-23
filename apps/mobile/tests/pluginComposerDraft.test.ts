import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { h, nextTick, reactive, ref, type SetupContext } from 'vue'
import {
  attachmentDraft,
  useAttachments,
  type AttachmentDraft,
} from '../src/composables/useAttachments'
import type { PluginView } from '../../../packages/plugin-sdk/src/index'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 等待请求和真实组件渲染完成。 */
async function flush() {
  await delay(0)

  await nextTick()
}

/** 收集按钮的可见文字。
 * @param root 当前渲染节点。
 */
function text(root: HostNode): string {
  if (root.type === '#comment') {
    return ''
  }

  return root.text + root.children.map(text).join('')
}

/** 点击真实组件按钮，兼容附件删除的停止冒泡事件。
 * @param root 当前渲染树。
 * @param label 按钮文字或无障碍名称。
 */
async function click(root: HostNode, label: string) {
  const button = find(
    root,
    (entry) =>
      entry.type === 'button' &&
      (text(entry).trim() === label || entry.props['aria-label'] === label),
  )

  assert.ok(button, '缺少按钮：' + label)

  await (button.props.onClick as (event: object) => unknown)({
    /** 模拟附件删除按钮的事件修饰符。 */
    stopPropagation() {},
  })

  await flush()
}

for (const platform of ['h5', 'app'] as const) {
  test(`${platform}: 定时表单实时带入聊天文字和附件，独立编辑、上传重试及会话隔离`, async () => {
    let disposed = 0
    let uploads = 0
    let uploadFailure = false
    let uploadGate: Promise<void> | undefined
    let submitFailure = false
    const invocations: Record<string, unknown>[] = []
    const requests: Record<string, unknown>[] = []
    const preview = 'blob:composer-picture'
    const picture = attachmentDraft({
      name: '截图.png',
      size: 4,
      mime: 'image/png',
      preview,
      read: async () => 'aW1n',
      dispose: () => {
        disposed++
      },
    })
    const document = attachmentDraft({
      name: '说明.txt',
      size: 3,
      mime: 'text/plain',
      preview: '',
      read: async () => 'dHh0',
      dispose: () => {
        disposed++
      },
    })
    let view: PluginView = {
      title: '定时发送',
      acceptAttachments: true,
      composerDraftField: 'text',
      fields: [
        { key: 'text', label: '消息', type: 'textarea', value: '旧快照' },
      ],
      actions: [{ id: 'create', label: '定时发送' }],
    }
    const surface = compileComponent(
      new URL(
        '../../../packages/plugin-ui/src/PluginSurface.vue',
        import.meta.url,
      ),
      {
        '@/composables/useAttachments': {
          /** 使用真实本地资源管理，仅替换上传接口。 */
          useAttachments: () => ({
            ...useAttachments(),
            /** 验证同步附件可读取，返回电脑端标识。
             * @param _project 当前项目。
             * @param files 本次上传的附件快照。
             */
            prepare: async (_project: string, files: AttachmentDraft[]) => {
              uploads++

              await uploadGate

              if (uploadFailure) {
                throw new Error('模拟上传失败')
              }

              for (const file of files) {
                assert.ok(await file.source.read())
              }

              return files.map((file) => ({ id: 'uploaded-' + file.name }))
            },
          }),
        },
      },
      {
        window: {
          /** 本例不处理 iframe 消息。 */
          addEventListener() {},
          /** 本例没有真实浏览器监听器。 */
          removeEventListener() {},
        },
      },
      platform,
    )
    const outlet = compileComponent(
      new URL(
        '../../../packages/plugin-ui/src/PluginOutlet.vue',
        import.meta.url,
      ),
      {
        './PluginSurface.vue': surface,
        '@/components/AppFormDialog.vue': (
          _props: object,
          { slots }: SetupContext,
        ) => h('view', slots.default?.()),
      },
      {},
      platform,
    )
    const props = reactive({
      connected: true,
      agentKey: 'agent',
      projectId: 'p',
      threadId: 't',
      draft: '看图分析',
      draftAttachments: [picture],
      subscribe: () => () => {},
      request: async (
        action: string,
        payload: Record<string, unknown> = {},
      ) => {
        requests.push(payload)

        if (action === 'plugins.list') {
          return [
            {
              manifest: { id: 'scheduler', name: '定时发送', configFields: [] },
              enabled: true,
              status: 'ready',
            },
          ]
        }

        if (action === 'plugins.invoke') {
          invocations.push(
            structuredClone(payload.input) as Record<string, unknown>,
          )

          if (submitFailure) {
            throw new Error('模拟保存失败')
          }

          return { saved: true }
        }

        return structuredClone(view)
      },
    })
    const root = node('root')
    const outletRef = ref<{ toggle: () => void }>()
    const app = renderer().createApp({
      render: () => h(outlet, { ...props, ref: outletRef }),
    })

    app.mount(root)

    try {
      outletRef.value!.toggle()

      await flush()

      await click(root, '定时发送')

      assert.equal(find(root, 'textarea')!.props.value, '看图分析')

      assert.ok(find(root, (entry) => entry.props.src === preview))

      assert.equal(uploads, 0, '打开表单不提前上传图片')

      props.draft = '更新后的消息'

      props.draftAttachments.push(document)

      await flush()

      assert.equal(find(root, 'textarea')!.props.value, '更新后的消息')

      assert.ok(text(root).includes('说明.txt'))

      ;(find(root, 'textarea')!.props.onInput as (event: object) => void)({
        detail: { value: '独立编辑' },
      })

      props.draft = '主输入框继续修改'

      await flush()

      assert.equal(find(root, 'textarea')!.props.value, '独立编辑')

      await click(root, '移除 截图.png')

      assert.equal(props.draftAttachments.length, 2)

      assert.equal(disposed, 0, '定时表单删除图片不释放输入框资源')

      props.draftAttachments = [picture]

      await flush()

      assert.equal(
        find(root, (entry) => entry.props['aria-label'] === '移除 说明.txt'),
        undefined,
      )

      assert.equal(
        find(root, (entry) => entry.props['aria-label'] === '移除 截图.png'),
        undefined,
        '同步变化不恢复手动移除的图片',
      )

      await click(root, '全部工具')

      await click(root, '定时发送')

      assert.equal(find(root, 'textarea')!.props.value, props.draft)

      assert.ok(find(root, (entry) => entry.props.src === preview))

      props.draftAttachments = Array.from({ length: 9 }, (_, index) => ({
        ...picture,
        key: 'extra-' + index,
      }))

      await flush()

      await click(root, '定时发送')

      assert.ok(text(root).includes('最多 8 个附件'))

      assert.equal(uploads, 0)

      props.draftAttachments = [picture]

      await flush()

      let finishUpload!: () => void

      uploadGate = new Promise<void>((resolve) => {
        finishUpload = resolve
      })

      const uploading = click(root, '定时发送')

      await flush()

      props.draftAttachments = []

      await flush()

      finishUpload()

      await uploading

      uploadGate = undefined

      assert.ok(text(root).includes('附件已变更'))

      assert.equal(invocations.length, 0, '上传时草稿变更不得保存旧附件')

      props.draftAttachments = [picture]

      await flush()

      uploadFailure = true

      await click(root, '定时发送')

      assert.ok(text(root).includes('模拟上传失败'))

      assert.equal(invocations.length, 0)

      assert.ok(find(root, (entry) => entry.props.src === preview))

      uploadFailure = false

      submitFailure = true

      await click(root, '定时发送')

      assert.ok(text(root).includes('模拟保存失败'))

      assert.equal(uploads, 3)

      submitFailure = false

      await click(root, '定时发送')

      assert.equal(uploads, 3, '保存失败重试复用已上传的附件')

      assert.deepEqual(invocations.at(-1)!.attachmentIds, ['uploaded-截图.png'])

      assert.equal(invocations.at(-1)!.text, props.draft)

      assert.equal(props.draftAttachments.length, 1)

      assert.equal(picture.removed, false)

      assert.equal(picture.status, 'ready')

      assert.equal(disposed, 0)

      assert.doesNotMatch(
        JSON.stringify(requests),
        new RegExp('blob:composer-picture|draftAttachments|source'),
      )

      view = {
        title: '定时发送',
        acceptAttachments: true,
        fields: [{ key: 'text', label: '消息', type: 'textarea', value: '' }],
        attachments: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            name: '已有.png',
            size: 4,
            mime: 'image/png',
            kind: 'image',
          },
        ],
        actions: [{ id: 'update', label: '保存修改' }],
      }

      await click(root, '全部工具')

      await click(root, '定时发送')

      assert.equal(find(root, 'textarea')!.props.value, '')

      assert.equal(
        find(root, (entry) => entry.props.src === preview),
        undefined,
        '编辑已有任务不带入聊天附件',
      )

      assert.ok(text(root).includes('已有.png'))

      view = { ...view, composerDraftField: 'text', attachments: [] }

      props.threadId = 'other'

      props.draft = '另一会话'

      props.draftAttachments = []

      await flush()

      assert.equal(find(root, 'textarea')!.props.value, '另一会话')

      assert.equal(
        find(root, (entry) => entry.props['aria-label'] === '移除 已有.png'),
        undefined,
      )
    } finally {
      app.unmount()

      assert.equal(disposed, 0, '关闭插件不释放主输入框的图片资源')
    }
  })
}
