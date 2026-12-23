import assert from 'node:assert/strict'
import test from 'node:test'
import { h, markRaw, nextTick, reactive, ref, type SetupContext } from 'vue'
import { setTimeout as delay } from 'node:timers/promises'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import {
  fieldValues,
  formInput,
  frameDocument,
  pluginView,
} from '../../../packages/plugin-ui/src/view'
import type { PluginView } from '../../../packages/plugin-sdk/src/index'
import type { PickedAttachment } from '../src/services/attachmentPicker'
import { useAttachments } from '../src/composables/useAttachments'

/** 等待真实组件中的异步请求及渲染完成。 */
async function flush() {
  await delay(0)

  await nextTick()
}

/** 收集真实模板中的动态文本节点。
 * @param root 当前渲染节点。
 */
function text(root: HostNode): string {
  if (root.type === '#comment') {
    return ''
  }

  return root.text + root.children.map(text).join('')
}

/** 点击真实模板按钮。
 * @param root 已挂载组件树。
 * @param label 按钮显示文案。
 */
async function click(root: HostNode, label: string) {
  const button = find(
    root,
    (element) =>
      element.type === 'button' &&
      text(element).trim() === label &&
      element.parent?.props.class !== 'plugin-tabs',
  )

  assert.ok(button, '缺少按钮：' + label)

  await (button.props.onClick as () => unknown)()

  await flush()
}

/** 点击工具抽屉的遮罩，模拟平台的停止冒泡事件。
 * @param root 当前组件树。
 */
async function dismiss(root: HostNode) {
  const backdrop = find(
    root,
    (element) => element.props.class === 'app-form-dialog-dismiss',
  )!

  ;(backdrop.props.onClick as (event: unknown) => void)({
    /** 模拟 Vue 事件修饰符所需的停止冒泡方法。 */
    stopPropagation() {},
  })

  await flush()
}

/** 编译真实工具弹窗，动画容器使用即时呈现以便检查交互状态。
 * @param pick 测试系统文件选择结果。
 */
function pluginOutlet(
  pick: () => Promise<PickedAttachment[]> = async () => [],
) {
  const dialog = compileComponent(
    new URL('../src/components/AppFormDialog.vue', import.meta.url),
    {
      './MotionPresence.vue': (
        props: { visible: boolean },
        { slots }: SetupContext,
      ) => (props.visible ? h('view', slots.default?.()) : null),
    },
    {},
    'app',
  )

  return compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginOutlet.vue',
      import.meta.url,
    ),
    {
      '@/components/AppFormDialog.vue': dialog,
      '@/components/AppSwitch.vue': compileComponent(
        new URL('../src/components/AppSwitch.vue', import.meta.url),
        {},
        {},
        'app',
      ),
      '@/services/attachmentPicker': { pickAttachments: pick },
    },
    {},
    'app',
  )
}

test('插件表单保留本地时区，校验必填项；自定义 HTML 容器不开放网络及同源权限', () => {
  const fields = [
    {
      key: 'at',
      label: '时间',
      type: 'datetime' as const,
      required: true,
      value: '2030-01-02T03:04:00.000Z',
    },
  ]
  const values = fieldValues(fields)

  assert.equal(formInput(fields, values).at, fields[0].value)

  assert.throws(() => formInput(fields, {}), new RegExp('请填写时间'))

  assert.throws(
    () => pluginView({ title: '错误插件', fields: {} }),
    new RegExp('格式'),
  )

  assert.throws(
    () =>
      pluginView({
        title: '错误插件',
        fields: [{ key: 'x', label: 'x', type: 'unsupported' }],
      }),
    new RegExp('格式'),
  )
  const html = frameDocument('<h1>自定义视图</h1>', 'private-channel')

  assert.match(html, new RegExp("connect-src 'none'"))

  assert.match(html, new RegExp("form-action 'none'"))

  assert.match(html, new RegExp('event.source !== parent'))

  assert.match(html, new RegExp('private-channel'))
})

test('真实会话插件界面：启用、独立表单提交、修改视图和失败保留输入', async () => {
  const requests: { action: string; payload: Record<string, unknown> }[] = []
  let enabled = false
  let startingFailed = true
  let failing = false
  const returnedView: PluginView = {
    title: '定时发送',
    fields: [
      {
        key: 'text',
        label: '消息',
        type: 'textarea',
        required: true,
        value: '普通会话草稿',
      },
    ],
    actions: [{ id: 'create', label: '定时发送' }],
    cards: [],
  }
  const component = pluginOutlet()
  const root = node('root')
  const app = renderer().createApp(component, {
    connected: true,
    agentKey: 'agent',
    projectId: 'p',
    threadId: 't',
    draft: '普通会话草稿',
    subscribe: () => () => {},
    request: async (action: string, payload: Record<string, unknown> = {}) => {
      requests.push({ action, payload })

      if (action === 'plugins.list') {
        return [
          {
            manifest: {
              id: 'scheduler',
              name: '定时发送',
              version: '1',
              configFields: [],
            },
            enabled,
            status: enabled ? 'ready' : 'disabled',
          },
        ]
      }

      if (action === 'plugins.enable') {
        if (startingFailed) {
          return [
            {
              manifest: { id: 'scheduler', name: '定时发送', version: '1' },
              enabled: true,
              status: 'error',
              error: '工具启动失败',
            },
          ]
        }

        enabled = true

        return []
      }

      if (action === 'plugins.view') {
        return structuredClone(returnedView)
      }

      if (action === 'plugins.invoke') {
        if (failing) {
          throw new Error('电脑保存失败')
        }

        return { saved: true }
      }

      return {}
    },
  })

  const outlet = app.mount(root) as unknown as { toggle: () => void }

  assert.equal(
    find(root, (element) => element.props.role === 'dialog'),
    undefined,
  )

  outlet.toggle()

  await flush()

  assert.equal(
    find(root, (element) => element.props.class === 'plugin-tabs'),
    undefined,
  )

  assert.equal(find(root, 'input'), undefined, '业务界面不应展示目录导入')

  assert.ok(!text(root).includes('版本'))

  const toggle = find(
    root,
    (element) => element.props['aria-label'] === '启用定时发送',
  )!

  assert.equal(toggle.props['aria-checked'], false)

  ;(toggle.props.onClick as () => void)()

  await flush()

  assert.match(text(root), new RegExp('工具启动失败'))

  assert.equal(find(root, 'textarea'), undefined)

  assert.equal(
    requests.some(({ action }) => action === 'plugins.view'),
    false,
  )

  startingFailed = false

  await click(root, '定时发送重试')

  const textarea = find(root, 'textarea')!

  assert.equal(textarea.props.value, '普通会话草稿')

  ;(textarea.props.onInput as (event: unknown) => void)({
    detail: { value: '插件自己的消息' },
  })

  await flush()

  failing = true

  await click(root, '定时发送')

  assert.equal(find(root, 'textarea')?.props.value, '插件自己的消息')

  assert.ok(find(root, (element) => element.text === '电脑保存失败'))

  failing = false

  await click(root, '定时发送')
  const invocation = requests
    .filter((entry) => entry.action === 'plugins.invoke')
    .at(-1)!

  assert.equal(
    (invocation.payload.input as { text: string }).text,
    '插件自己的消息',
  )

  assert.equal(invocation.payload.threadId, 't')

  assert.equal(invocation.payload.draft, '普通会话草稿')

  app.unmount()
})

test('切换会话时丢弃迟到插件视图；原生端支持可移植视图并明确自定义视图限制', async () => {
  let resolveOld: (value: unknown) => void = () => {}
  const props = reactive({
    connected: true,
    agentKey: 'agent',
    projectId: 'p',
    threadId: 'old',
  })
  const component = pluginOutlet()
  const root = node('root')
  const outlet = ref<{ toggle: () => void } | null>(null)
  const mounted = renderer().createApp({
    render: () =>
      h(component, {
        ...props,
        ref: outlet,
        subscribe: () => () => {},
        request: async (
          action: string,
          payload: Record<string, unknown> = {},
        ) => {
          if (action === 'plugins.list') {
            return [
              {
                manifest: { id: 'custom', name: '自定义', version: '1' },
                enabled: true,
                status: 'ready',
              },
            ]
          }

          if (payload.threadId === 'old') {
            return new Promise((resolve) => {
              resolveOld = resolve
            })
          }

          return {
            title: '新会话',
            html: '<h1>自定义页面</h1>',
            fallback: '请在网页版查看仓储视图',
          }
        },
      }),
  })

  mounted.mount(root)

  outlet.value!.toggle()

  await flush()

  await click(root, '自定义')

  props.threadId = 'new'

  await flush()

  resolveOld({
    title: '旧会话',
    cards: [{ id: 'old', title: '不应显示的旧内容' }],
  })

  await flush()

  assert.equal(find(root, 'iframe'), undefined)

  assert.equal(
    find(root, (element) => element.text === '不应显示的旧内容'),
    undefined,
  )

  assert.ok(text(root).includes('请在网页版查看仓储视图'), text(root))

  mounted.unmount()
})

test('工具列表保护内置工具，确认后停用并删除，失败时允许重试', async () => {
  const writes: string[] = []
  const root = node('root')
  let removed = false
  const app = renderer().createApp(pluginOutlet(), {
    connected: true,
    agentKey: 'agent',
    subscribe: () => () => {},
    request: async (
      action: string,
      input?: { pluginId: string; enabled?: boolean },
    ) => {
      if (action === 'plugins.list') {
        return [
          {
            manifest: { id: 'scheduler', name: '定时发送' },
            enabled: true,
            builtin: true,
          },
          ...(removed
            ? []
            : [
                {
                  manifest: { id: 'ext', name: '库存' },
                  enabled: true,
                  status: 'ready',
                },
              ]),
        ]
      }

      assert.equal(input?.pluginId, 'ext')

      writes.push(action)

      if (action === 'plugins.enable') {
        assert.equal(input?.enabled, false)

        return []
      }

      assert.equal(action, 'plugins.remove')

      if (writes.length === 2) {
        throw new Error('删除失败')
      }

      removed = true

      return []
    },
  })
  const outlet = app.mount(root) as unknown as { toggle: () => void }

  outlet.toggle()

  await flush()
  const remove = (name: string) =>
    find(root, (element) => element.props['aria-label'] === '删除' + name)

  assert.equal(remove('定时发送'), undefined)
  const requestRemoval = async () => {
    await (remove('库存')!.props.onClick as () => void)()

    await flush()

    assert.match(text(root), new RegExp('所有会话'))
  }

  await requestRemoval()

  await click(root, '取消')

  assert.equal(writes.length, 0)

  await requestRemoval()

  await click(root, '确认删除')

  assert.match(text(root), new RegExp('删除失败'))

  await click(root, '确认删除')

  assert.deepEqual(writes, [
    'plugins.enable',
    'plugins.remove',
    'plugins.remove',
  ])

  assert.equal(remove('库存'), undefined)

  assert.match(text(root), new RegExp('工具已删除'))

  app.unmount()
})

test('添加工具直接选择文件，失败可重试，提交中不能关闭，取消不安装', async () => {
  let finish!: () => void
  let fail = true
  const requests: { action: string; payload: unknown }[] = []
  let picks = 0
  let disposed = 0
  const file: PickedAttachment = {
    name: '库存.zip',
    size: 1,
    mime: 'application/zip',
    preview: '',
    read: async () => 'YQ==',
    dispose: () => {
      disposed++
    },
  }
  const root = node('root')
  const app = renderer().createApp(
    pluginOutlet(async () => {
      picks++

      return picks === 1 ? [file] : []
    }),
    {
      connected: true,
      agentKey: 'agent',
      threadId: 't',
      subscribe: () => () => {},
      request: async (action: string, payload: unknown) => {
        if (action === 'plugins.list') {
          return [
            {
              manifest: {
                id: 'scheduler',
                name: '定时发送',
                version: '0.1.0',
                configFields: [{ key: 'url', label: '地址', type: 'text' }],
              },
              enabled: true,
              builtin: true,
              status: 'ready',
            },
          ]
        }

        if (action === 'plugins.view') {
          return { title: '定时发送', fields: [], cards: [] }
        }

        requests.push({ action, payload: structuredClone(payload) })

        if (action === 'plugins.configure') {
          return []
        }

        if (action === 'plugins.install.begin') {
          return { id: 'upload' }
        }

        if (action === 'plugins.install.chunk') {
          return { offset: 1 }
        }

        if (action === 'plugins.install.cancel') {
          return {}
        }

        if (fail) {
          throw new Error('暂时无法安装')
        }

        await new Promise<void>((resolve) => {
          finish = resolve
        })

        return []
      },
    },
  )
  const outlet = app.mount(root) as unknown as {
    toggle: () => void
    close: () => void
    opened: boolean
  }

  outlet.toggle()

  await flush()

  assert.equal(find(root, 'input'), undefined)

  await click(root, '添加工具')

  assert.ok(text(root).includes('库存.zip'))

  assert.ok(text(root).includes('暂时无法安装'))

  fail = false

  const saving = click(root, '重试添加')

  await flush()

  await dismiss(root)

  assert.equal(outlet.opened, true)

  finish()

  await saving

  assert.equal(picks, 1)

  assert.equal(
    requests.filter((item) => item.action === 'plugins.install.finish').length,
    2,
  )

  assert.equal(disposed, 1)

  assert.ok(!text(root).includes('管理工具'))
  const settings = find(
    root,
    (element) => element.props['aria-label'] === '设置定时发送',
  )!

  ;(settings.props.onClick as () => void)()

  await flush()

  assert.ok(text(root).includes('版本 0.1.0'))

  assert.equal(
    find(root, (element) => element.props.role === 'switch')!.props[
      'aria-checked'
    ],
    true,
  )
  const field = find(root, 'input')!

  ;(field.props.onInput as (event: unknown) => void)({
    detail: { value: 'local' },
  })

  await flush()

  await click(root, '保存配置')

  assert.deepEqual(requests.at(-1), {
    action: 'plugins.configure',
    payload: { pluginId: 'scheduler', config: { url: 'local' } },
  })

  assert.ok(!text(root).includes('保存配置'))

  await click(root, '添加工具')

  assert.equal(picks, 2)

  assert.equal(
    requests.filter((item) => item.action === 'plugins.install.begin').length,
    2,
  )

  await dismiss(root)

  assert.equal(
    find(root, (element) => element.props.role === 'dialog'),
    undefined,
  )

  outlet.toggle()

  await flush()

  assert.equal(find(root, 'input'), undefined)

  assert.ok(!text(root).includes('版本'))

  app.unmount()
})

test('定时任务复用日期时间组件，提交本地选择的绝对时间，失败后保留选择', async () => {
  const calls: Record<string, unknown>[] = []
  const root = node('root')
  const component = compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginSurface.vue',
      import.meta.url,
    ),
    {},
    {},
    'app',
  )
  const app = renderer().createApp(component, {
    view: {
      title: '定时发送',
      fields: [
        {
          key: 'at',
          label: '发送时间',
          type: 'datetime',
          value: '2030-01-02T03:04:00Z',
          required: true,
        },
      ],
      actions: [{ id: 'create', label: '定时发送' }],
    },
    busy: false,
    disabled: false,
    invoke: async (_action: string, input: Record<string, unknown>) => {
      calls.push(structuredClone(input))

      throw new Error('暂时无法发送')
    },
  })

  app.mount(root)

  try {
    for (const [mode, value] of [
      ['date', '2030-06-07'],
      ['time', '18:45'],
    ]) {
      const picker = find(
        root,
        (element) => element.type === 'picker' && element.props.mode === mode,
      )!

      ;(picker.props.onChange as (event: unknown) => void)({
        detail: { value },
      })

      await nextTick()
    }

    await click(root, '定时发送')

    assert.deepEqual(calls, [
      { at: new Date('2030-06-07T18:45').toISOString() },
    ])

    assert.equal(
      find(
        root,
        (element) => element.type === 'picker' && element.props.mode === 'date',
      )!.props.value,
      '2030-06-07',
    )

    assert.equal(
      find(
        root,
        (element) => element.type === 'picker' && element.props.mode === 'time',
      )!.props.value,
      '18:45',
    )
  } finally {
    app.unmount()
  }
})

test('定时卡片立即发送只提交所选任务，防止重复点击且失败保留当前表单', async () => {
  const root = node('root')
  const calls: { action: string; input: unknown }[] = []
  const errors: string[] = []
  let reject!: (cause: Error) => void
  const component = compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginSurface.vue',
      import.meta.url,
    ),
    {},
    {},
    'app',
  )
  const app = renderer().createApp(component, {
    view: {
      title: '定时发送',
      fields: [
        {
          key: 'text',
          label: '消息',
          type: 'textarea',
          value: '尚未提交的另一条消息',
        },
      ],
      cards: [
        {
          id: 'scheduled',
          title: '定时消息',
          status: '待发送',
          actions: [
            { id: 'retry', label: '立即发送', input: { id: 'scheduled' } },
          ],
        },
      ],
    },
    busy: false,
    disabled: false,
    onError: (error: string) => errors.push(error),
    invoke: async (action: string, input: unknown) => {
      calls.push({ action, input: structuredClone(input) })

      return new Promise((_resolve, rejectRequest) => {
        reject = rejectRequest
      })
    },
  })

  app.mount(root)

  try {
    const pending = click(root, '立即发送')

    await flush()

    const button = find(
      root,
      (item) => item.type === 'button' && text(item).trim() === '立即发送',
    )!

    assert.equal(button.props.disabled, true)

    await click(root, '立即发送')

    assert.deepEqual(calls, [{ action: 'retry', input: { id: 'scheduled' } }])

    reject(new Error('队列已满'))

    await pending

    assert.deepEqual(errors, ['队列已满'])

    assert.equal(button.props.disabled, false)

    assert.equal(find(root, 'textarea')!.props.value, '尚未提交的另一条消息')
  } finally {
    app.unmount()
  }
})

test('定时表单不再显示上传按钮，已取消任务仍可恢复和删除', async () => {
  const calls: Record<string, unknown>[] = []
  const root = node('root')
  const component = compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginSurface.vue',
      import.meta.url,
    ),
    {},
    {},
    'app',
  )
  const app = renderer().createApp(component, {
    view: {
      title: '定时发送',
      acceptAttachments: true,
      fields: [
        {
          key: 'text',
          label: '消息',
          type: 'textarea',
          value: '看图',
        },
      ],
      actions: [{ id: 'create', label: '定时发送' }],
      cards: [
        {
          id: 'gone',
          title: '旧消息',
          status: '已取消',
          files: [{ name: '图.png' }],
          actions: [
            { id: 'restore', label: '恢复', input: { id: 'gone' } },
            { id: 'remove', label: '删除', input: { id: 'gone' } },
          ],
        },
      ],
    },
    busy: false,
    disabled: false,
    projectId: 'p',
    invoke: async (_action: string, input: Record<string, unknown>) => {
      calls.push(structuredClone(input))

      return { saved: true }
    },
  })

  app.mount(root)

  try {
    assert.ok(!text(root).includes('添加图片'))

    assert.ok(!text(root).includes('添加文件'))

    assert.ok(
      find(
        root,
        (element) =>
          element.props.class === 'plugin-actions plugin-form-actions',
      ),
    )

    assert.ok(text(root).includes('图.png'))

    await click(root, '恢复')

    assert.deepEqual(calls[0], { id: 'gone' })

    await click(root, '定时发送')

    assert.deepEqual(calls[1].attachmentIds, [])

    assert.equal(calls[1].text, '看图')
  } finally {
    app.unmount()
  }
})

test('定时消息支持粘贴截图和拖入文件，框内预览可移除，读取失败保留草稿，离开后丢弃迟到图片', async (context) => {
  const root = node('root')
  const calls: Record<string, unknown>[] = []
  const errors: string[] = []
  const preparing: boolean[] = []
  let state!: ReturnType<typeof useAttachments>
  const component = compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginSurface.vue',
      import.meta.url,
    ),
    {
      '@/composables/useAttachments': {
        /** 使用真实附件草稿和图片资源管理，仅替换电脑上传。 */
        useAttachments: () => {
          state = useAttachments()

          return {
            ...state,
            /** 将实际粘贴的文件转换为测试上传标识。 */
            prepare: async () =>
              state.files.value.map((file) => ({ id: file.name })),
          }
        },
      },
      '@/components/AttachmentPreview.vue': {
        props: ['source', 'name'],
        /** 记录真实附件条触发的预览入口。 */
        render() {
          return h('image-preview')
        },
      },
    },
    {
      window: {
        /** 本例不处理隔离视图消息。 */
        addEventListener() {},
        /** 本例没有真实浏览器监听器。 */
        removeEventListener() {},
      },
    },
    'h5',
  )
  const props = reactive({
    view: {
      title: '定时发送',
      acceptAttachments: true,
      fields: [
        { key: 'text', label: '消息', type: 'textarea' as const, value: '' },
      ],
      actions: [{ id: 'create', label: '定时发送' }],
    },
    busy: false,
    disabled: false,
    projectId: 'p',
  })
  const app = renderer().createApp({
    render: () =>
      h(component, {
        ...props,
        invoke: async (_action: string, input: Record<string, unknown>) => {
          calls.push(structuredClone(input))
        },
        onError: (value: string) => errors.push(value),
        onPreparing: (value: boolean) => preparing.push(value),
      }),
  })

  app.mount(root)

  try {
    const textarea = find(root, 'textarea')!
    const paste = textarea.props.onPaste as (event: unknown) => void
    let prevented = false
    const screenshot = new File(
      [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
      '截图.png',
      { type: 'image/png' },
    )
    const clipboardData = {
      files: [],
      items: [{ kind: 'file', getAsFile: () => screenshot }],
      getData: () => '',
    }

    paste({
      clipboardData,
      preventDefault: () => {
        prevented = true
      },
    })

    assert.equal(prevented, true)

    await nextTick()

    assert.equal(textarea.props.disabled, true, '读取图片时禁止重复提交')

    await flush()

    assert.equal(state.files.value.length, 1)

    assert.deepEqual(preparing, [true, false])

    const editor = textarea.parent!

    assert.match(editor.props.class, new RegExp('\\bplugin-editor\\b'))

    assert.ok(find(editor, 'image'), '图片缩略图应显示在消息框内')

    const preview = find(
      editor,
      (element) => element.props['aria-label'] === '预览 截图.png',
    )!

    ;(preview.props.onClick as () => void)()

    await nextTick()

    assert.ok(find(root, 'image-preview'))

    const remove = find(
      editor,
      (element) => element.props['aria-label'] === '移除 截图.png',
    )!

    ;(remove.props.onClick as (event: unknown) => void)({
      /** 模拟 Vue 点击修饰符。 */
      stopPropagation() {},
    })

    await nextTick()

    assert.equal(state.files.value.length, 0)

    assert.equal(find(root, 'image-preview'), undefined)

    prevented = false

    paste({
      clipboardData: {
        files: [],
        items: [],
        getData: (kind: string) => (kind === 'text/plain' ? '保留文字' : ''),
      },
      preventDefault: () => {
        prevented = true
      },
    })

    assert.equal(prevented, false)

    ;(textarea.props.onInput as (event: unknown) => void)({
      target: { value: '保留文字' },
    })

    await nextTick()

    assert.equal(textarea.props.value, '保留文字')

    const drop = textarea.props.onDrop as (event: unknown) => void

    drop({
      dataTransfer: {
        files: [screenshot, new File(['data'], '说明.txt')],
        getData: () => '',
      },
      /** 本例只验证拖入后生成草稿。 */
      preventDefault() {},
    })

    await flush()

    assert.equal(state.files.value.length, 2)

    props.busy = true

    await nextTick()

    paste({
      clipboardData,
      /** 忙碌期间不会接收本次粘贴。 */
      preventDefault() {},
    })

    await flush()

    assert.equal(state.files.value.length, 2, '提交期间不得追加附件')

    props.busy = false

    await nextTick()

    await click(root, '定时发送')

    assert.deepEqual(calls, [
      { text: '保留文字', attachmentIds: ['截图.png', '说明.txt'] },
    ])

    assert.equal(state.files.value.length, 0)

    assert.deepEqual(errors, [])

    drop({
      dataTransfer: { files: [new File([], '空图.png')], getData: () => '' },
      /** 空文件也不应让浏览器打开新页面。 */
      preventDefault() {},
    })

    await flush()

    assert.match(errors[0], new RegExp('为空'))

    assert.equal(textarea.props.value, '保留文字')

    assert.equal(textarea.props.disabled, false)

    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const header = screenshot.slice(0, 16)
    const readHeader = header.arrayBuffer.bind(header)

    context.mock.method(header, 'arrayBuffer', async () => {
      await pending

      return readHeader()
    })

    context.mock.method(screenshot, 'slice', () => header)

    paste({
      clipboardData,
      /** 截图没有需要原生粘贴的文字。 */
      preventDefault() {},
    })

    await nextTick()

    assert.equal(preparing.at(-1), true)

    app.unmount()

    const signals = preparing.length

    finish()

    await flush()

    assert.equal(state.files.value.length, 0, '离开后不得新增图片预览')

    assert.equal(preparing.length, signals, '迟到的图片不得改变新会话的提交锁')
  } finally {
    app.unmount()
  }
})

test('定时附件上传锁住重复操作，提交失败后复用上传重试', async () => {
  const root = node('root')
  const drafts = ref<
    { key: string; name: string; size: number; mime: string }[]
  >([])
  const uploading = ref(false)
  let completeUpload!: () => void
  let pending = new Promise<void>((resolve) => {
    completeUpload = resolve
  })
  let uploads = 0
  const calls: Record<string, unknown>[] = []
  const preparing: boolean[] = []
  const errors: string[] = []
  const component = compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginSurface.vue',
      import.meta.url,
    ),
    {
      '@/composables/useAttachments': {
        /** 模拟耗时上传，视图和调用链使用真实组件。 */
        useAttachments: () => ({
          files: drafts,
          error: ref(''),
          uploading,
          /** 本例直接注入选择好的文件。 */
          pick: async () => {},
          /** 本例通过禁用状态验证删除入口。 */
          remove: () => {},
          /** 等待测试放行上传，返回稳定的电脑附件标识。 */
          prepare: async () => {
            uploads++

            uploading.value = true

            await pending

            uploading.value = false

            return [{ id: '11111111-1111-1111-1111-111111111111' }]
          },
          /** 成功提交或卸载时清理本地文件。 */
          clear: () => {
            drafts.value = []
          },
        }),
      },
    },
    {},
    'app',
  )
  const app = renderer().createApp(component, {
    view: {
      title: '定时发送',
      acceptAttachments: true,
      fields: [],
      actions: [{ id: 'create', label: '定时发送' }],
      cards: [
        {
          id: 'old',
          title: '旧任务',
          actions: [{ id: 'edit', label: '修改' }],
        },
      ],
    },
    busy: false,
    disabled: false,
    projectId: 'p',
    /** 首次模拟服务端拒绝，第二次提交成功。
     * @param _action 当前表单操作。
     * @param input 当前表单内容。
     */
    invoke: async (_action: string, input: Record<string, unknown>) => {
      calls.push(structuredClone(input))

      if (calls.length === 1) {
        throw new Error('请选择未来时间')
      }

      return { saved: true }
    },
    /** 记录供抽屉使用的上传锁。
     * @param value 是否正在准备提交。
     */
    onPreparing: (value: boolean) => preparing.push(value),
    /** 记录用户看到的错误。
     * @param value 错误消息。
     */
    onError: (value: string) => errors.push(value),
  })

  app.mount(root)

  try {
    drafts.value = [
      { key: 'draft', name: '图.png', size: 4, mime: 'image/png' },
    ]

    const first = click(root, '定时发送')

    await flush()

    assert.equal(preparing.at(-1), true)

    for (const label of ['定时发送', '修改']) {
      const button = find(
        root,
        (element) =>
          element.type === 'button' && text(element).trim() === label,
      )!

      assert.equal(button.props.disabled, true, label)
    }

    await click(root, '定时发送')

    await click(root, '修改')

    assert.equal(uploads, 1)

    assert.equal(calls.length, 0)

    completeUpload()

    await first

    assert.deepEqual(errors, ['请选择未来时间'])

    assert.equal(drafts.value.length, 1)

    assert.equal(preparing.at(-1), false)

    await click(root, '定时发送')

    assert.equal(uploads, 1)

    assert.deepEqual(
      calls.map((input) => input.attachmentIds),
      [
        ['11111111-1111-1111-1111-111111111111'],
        ['11111111-1111-1111-1111-111111111111'],
      ],
    )

    assert.equal(drafts.value.length, 0)

    pending = new Promise<void>((resolve) => {
      completeUpload = resolve
    })

    const abandonedRoot = node('root')
    const abandoned = renderer().createApp(component, {
      view: {
        title: '定时发送',
        acceptAttachments: true,
        actions: [{ id: 'create', label: '定时发送' }],
      },
      busy: false,
      disabled: false,
      projectId: 'p',
      /** 离开会话后不得继续提交到新的上下文。 */
      invoke: async () => assert.fail('已卸载视图继续提交了任务'),
    })

    abandoned.mount(abandonedRoot)

    drafts.value = [{ key: 'late', name: '图.png', size: 4, mime: 'image/png' }]

    const late = click(abandonedRoot, '定时发送')

    await flush()

    abandoned.unmount()

    completeUpload()

    await late
  } finally {
    completeUpload()

    app.unmount()
  }
})

test('多工具可按名称筛选和切换，表单及操作始终属于选中的工具', async () => {
  const names = ['定时发送', '仓储', '报表', '审批', '日历', '邮件', '客户']
  const requests: { action: string; payload?: { pluginId?: string } }[] = []
  const root = node('root')
  const app = renderer().createApp(pluginOutlet(), {
    connected: true,
    agentKey: 'agent',
    threadId: 't',
    subscribe: () => () => {},
    request: async (action: string, payload?: { pluginId?: string }) => {
      requests.push({ action, payload })

      if (action === 'plugins.list') {
        return names.map((name, index) => ({
          manifest: { id: String(index), name, version: '1' },
          enabled: true,
          status: 'ready',
        }))
      }

      return {
        title: names[Number(payload?.pluginId)],
        fields: [
          {
            key: 'text',
            type: 'textarea',
            label: '内容',
            value: '工具 ' + payload?.pluginId,
          },
        ],
        actions: [{ id: 'save', label: '保存' }],
      }
    },
  })
  const outlet = app.mount(root) as unknown as { toggle: () => void }

  outlet.toggle()

  await flush()

  const before = requests.length
  const search = find(root, 'input')!

  ;(search.props.onInput as (value: unknown) => void)({
    detail: { value: '仓储' },
  })

  await flush()

  assert.equal(requests.length, before, '搜索只筛选当前列表')

  assert.ok(!text(root).includes('报表'))

  await click(root, '仓储')

  assert.equal(find(root, 'textarea')!.props.value, '工具 1')

  await click(root, '全部工具')

  ;(find(root, 'input')!.props.onInput as (value: unknown) => void)({
    detail: { value: '' },
  })

  await flush()

  await click(root, '报表')

  assert.equal(find(root, 'textarea')!.props.value, '工具 2')

  await click(root, '保存')

  assert.equal(
    requests.findLast((entry) => entry.action === 'plugins.invoke')?.payload
      ?.pluginId,
    '2',
  )

  assert.equal(
    requests.filter((entry) => entry.action === 'plugins.enable').length,
    0,
  )

  app.unmount()
})

test('H5 自定义插件视图隔离来源，不向 iframe 下发会话授权，伪造消息不能调用插件', async () => {
  let listener: (event: unknown) => Promise<void> = async () => {}
  const delivered: unknown[] = []
  const invoked: string[] = []
  const contentWindow = markRaw({
    postMessage: (value: unknown) => delivered.push(value),
  })
  const component = compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginSurface.vue',
      import.meta.url,
    ),
    {},
    {
      window: {
        addEventListener: (_name: string, callback: typeof listener) => {
          listener = callback
        },
        removeEventListener: () => {},
      },
    },
    'h5',
  )
  const root = node('root')
  const app = renderer((type) =>
    Object.assign(node(type), type === 'iframe' ? { contentWindow } : {}),
  ).createApp(component, {
    view: { title: '库存', html: '<h1>库存</h1>' },
    busy: false,
    disabled: false,
    invoke: async (action: string) => {
      invoked.push(action)

      return { stock: 128 }
    },
  })

  app.mount(root)
  const iframe = find(root, 'iframe')!

  assert.equal(iframe.props.sandbox, 'allow-scripts')

  ;(iframe.props.onLoad as () => void)()
  const state = delivered[0] as { channel: string }

  assert.doesNotMatch(
    JSON.stringify(delivered),
    new RegExp('ticket|settings|token'),
  )

  await listener({
    source: {},
    data: {
      channel: state.channel,
      kind: 'invoke',
      id: 1,
      action: 'refresh',
      input: {},
    },
  })

  assert.deepEqual(invoked, [])

  await listener({
    source: contentWindow,
    data: {
      channel: state.channel,
      kind: 'invoke',
      id: 1,
      action: 'refresh',
      input: {},
    },
  })

  assert.deepEqual(invoked, ['refresh'])

  assert.match(JSON.stringify(delivered), new RegExp('128'))

  app.unmount()
})
