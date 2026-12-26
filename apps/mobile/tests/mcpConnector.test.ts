import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive } from 'vue'
import { setTimeout as delay } from 'node:timers/promises'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { PluginView } from '../../../packages/plugin-sdk/src/index'
import { pluginView } from '../../../packages/plugin-ui/src/view'

/** 收集真实组件的可见文字。
 * @param root 当前渲染树。
 */
function text(root: HostNode): string {
  return root.text + root.children.map(text).join('')
}

/** 点击插件的实际操作按钮并等待渲染。
 * @param root 当前渲染树。
 * @param label 按钮文字。
 */
async function click(root: HostNode, label: string) {
  const button = find(
    root,
    (entry) => entry.type === 'button' && text(entry).trim() === label,
  )

  assert.ok(button, '缺少按钮：' + label)

  await (button.props.onClick as () => Promise<void>)()

  await delay(0)

  await nextTick()
}

/** 定位具名字段对应的真实输入框。
 * @param root 当前渲染树。
 * @param label 字段标签。
 */
function field(root: HostNode, label: string) {
  const wrapper = find(
    root,
    (entry) =>
      entry.props.class === 'plugin-field' && text(entry).includes(label),
  )

  assert.ok(wrapper, '缺少字段：' + label)

  return find(
    wrapper,
    (entry) => entry.type === 'input' || entry.type === 'textarea',
  )!
}

/** 编译 MCP 的可移植视图。
 * @param platform 需要验证的 H5 或 APP 模板。
 */
function surface(platform: 'h5' | 'app') {
  return compileComponent(
    new URL(
      '../../../packages/plugin-ui/src/PluginSurface.vue',
      import.meta.url,
    ),
    {},
    {
      window: {
        /** 测试不接收隔离视图消息。 */
        addEventListener() {},
        /** 测试没有真实的浏览器监听器。 */
        removeEventListener() {},
      },
    },
    platform,
  )
}

for (const platform of ['h5', 'app'] as const) {
  test(`${platform}: 独立 MCP 抽屉点击服务后只显示该服务的配置和工具`, async () => {
    const { connectionView } = await import(
      new URL('../../../plugins/mcp-connector/views.mjs', import.meta.url).href
    )
    const servers = [
      {
        id: 'docs',
        name: '文档',
        enabled: true,
        disabledTools: [],
        connection: JSON.stringify({
          url: 'https://example.org/mcp',
          headers: { Authorization: 'Bearer private-test-value' },
        }),
      },
      {
        id: 'notes',
        name: '笔记',
        enabled: false,
        disabledTools: [],
        connection: JSON.stringify({ url: 'https://example.org/notes' }),
      },
    ]
    const connections = new Map([
      [
        'docs',
        { state: { status: 'ready', tools: [{ name: 'read_documents' }] } },
      ],
    ])
    const render = (kind: string, input = {}) =>
      pluginView(
        connectionView(
          servers,
          connections,
          { ...input, kind },
          JSON.parse,
          undefined,
          new Map(),
          undefined,
          [],
          true,
        ),
      )
    const props = reactive({
      view: render('home'),
      busy: false,
      disabled: false,
      invoke: async (action: string, input: object) => {
        props.view = render(action === 'edit' ? 'form' : action, input)

        return props.view
      },
    })
    const root = node('root')
    const component = surface(platform)
    const app = renderer().createApp({ render: () => h(component, props) })

    app.mount(root)

    try {
      assert.equal(props.view.cardLayout, 'grid')

      assert.doesNotMatch(text(root), new RegExp('read_documents'))

      await click(root, '文档已连接 · 1 个工具')

      assert.match(text(root), new RegExp('接入配置.*read_documents', 's'))

      assert.doesNotMatch(text(root), new RegExp('笔记|private-test-value'))

      await click(root, '编辑')

      assert.ok(field(root, 'Bearer 令牌'))

      assert.doesNotMatch(
        JSON.stringify(props.view),
        new RegExp('private-test-value'),
      )

      await click(root, '取消')

      assert.match(text(root), new RegExp('read_documents'))

      await click(root, '全部 MCP')

      await click(root, '笔记已停用')

      assert.match(text(root), new RegExp('接入配置.*服务已停用', 's'))

      assert.doesNotMatch(text(root), new RegExp('read_documents'))
    } finally {
      app.unmount()
    }
  })

  test(`${platform}: 编辑项目修复指令和操作开关后保存，取消丢弃草稿`, async () => {
    const { createPlugin } = await import(
      new URL('../../../plugins/mcp-connector/index.mjs', import.meta.url).href
    )
    let saved: unknown
    const context = {
      projectId: 'app',
      projectName: '订单系统',
      threadId: 'thread',
      ticket: 'test-grant',
    }
    const plugin = createPlugin({
      load: () => saved,
      save: (value: unknown) => {
        saved = value
      },
      changed: () => {},
    })
    const errors: string[] = []
    const props = reactive({
      view: pluginView(plugin.view(context)),
      busy: false,
      disabled: false,
      invoke: async (action: string, input: object) => {
        const result = await plugin.invoke(action, input, context)

        props.view = pluginView(result)

        return result
      },
      onError: (message: string) => errors.push(message),
    })
    const component = surface(platform)
    const root = node('root')
    const app = renderer().createApp({
      /** 以真实插件视图驱动输入和操作。 */
      render: () => h(component, props),
    })

    app.mount(root)

    try {
      await click(root, '修复设置')

      assert.match(text(root), new RegExp('订单系统'))

      assert.match(
        String(field(root, '修复指令').props.value),
        new RegExp('相关测试'),
      )

      assert.doesNotMatch(text(root), new RegExp('打包命令|发布命令'))

      const instructions = '按订单系统约定验证修复'
      const packageCommand = 'npm run bundle'
      const releaseCommand = 'npm run publish:internal'
      const packageReleaseCommand = 'npm run bundle-and-publish'

      ;(field(root, '修复指令').props.onInput as (event: object) => void)({
        detail: { value: instructions },
      })

      const labels = ['Git 推送', 'Git 提交', '打包', '发布']

      for (const [index, label] of labels.entries()) {
        const toggle = find(
          root,
          (entry) =>
            entry.props.role === 'switch' &&
            entry.props['aria-label'] === label,
        )

        assert.ok(toggle)

        assert.equal(toggle.props['aria-checked'], index < 2)

        ;(toggle.props.onClick as () => void)()

        await nextTick()

        assert.equal(toggle.props['aria-checked'], index >= 2)
      }

      assert.equal(field(root, '打包命令').props.placeholder, '留空由 AI 查找')

      assert.equal(field(root, '发布命令').props.value, '')

      ;(field(root, '打包命令').props.onInput as (event: object) => void)({
        detail: { value: packageCommand },
      })

      ;(field(root, '发布命令').props.onInput as (event: object) => void)({
        detail: { value: releaseCommand },
      })

      const combined = find(
        root,
        (entry) =>
          entry.props.role === 'switch' &&
          entry.props['aria-label'] === '一键打包发布',
      )!

      ;(combined.props.onClick as () => void)()

      await nextTick()

      for (const label of ['打包', '发布']) {
        assert.equal(
          find(
            root,
            (entry) =>
              entry.props.role === 'switch' &&
              entry.props['aria-label'] === label,
          )?.props['aria-checked'],
          false,
        )
      }

      assert.doesNotMatch(
        text(root).replace('一键打包发布命令', ''),
        new RegExp('打包命令|发布命令'),
      )

      ;(
        field(root, '一键打包发布命令').props.onInput as (event: object) => void
      )({
        detail: { value: packageReleaseCommand },
      })

      await click(root, '保存设置')

      assert.deepEqual(errors, [])

      assert.deepEqual(saved, {
        servers: [],
        policies: {
          app: {
            instructions,
            commit: false,
            push: false,
            package: false,
            packageCommand,
            release: false,
            releaseCommand,
            packageRelease: true,
            packageReleaseCommand,
          },
        },
      })

      await click(root, '修复设置')

      assert.equal(
        field(root, '一键打包发布命令').props.value,
        packageReleaseCommand,
      )

      const savedRelease = find(
        root,
        (entry) =>
          entry.props.role === 'switch' && entry.props['aria-label'] === '发布',
      )!

      ;(savedRelease.props.onClick as () => void)()

      await nextTick()

      assert.equal(field(root, '发布命令').props.value, releaseCommand)

      assert.doesNotMatch(text(root), new RegExp('一键打包发布命令'))

      assert.equal(field(root, '修复指令').props.value, instructions)

      ;(field(root, '修复指令').props.onInput as (event: object) => void)({
        detail: { value: '未保存的草稿' },
      })

      await click(root, '取消')

      await click(root, '修复设置')

      assert.equal(field(root, '修复指令').props.value, instructions)
    } finally {
      app.unmount()

      await plugin.stop()
    }
  })

  test(`${platform}: MCP 工具按应用展开并显示描述原文`, async () => {
    const { connectionView } = await import(
      new URL('../../../plugins/mcp-connector/views.mjs', import.meta.url).href
    )
    const description =
      '<b>接口说明</b>\n' + '操作说明。'.repeat(80) + '查询标记'
    const servers = [
      { id: 'api', name: '接口工作台', enabled: true, disabledTools: [] },
      { id: 'docs', name: '文档应用', enabled: true, disabledTools: [] },
    ]
    const connections = new Map([
      [
        'api',
        {
          state: {
            status: 'ready',
            tools: [
              { name: 'list_apis', description },
              { name: 'list_groups' },
            ],
          },
        },
      ],
      [
        'docs',
        {
          state: {
            status: 'ready',
            tools: [
              { name: 'list_docs', description: '查看文档' },
              ...Array.from({ length: 30 }, (_, index) => ({
                name: 'document_tool_' + (index + 1),
              })),
            ],
          },
        },
      ],
    ])
    const props = reactive({
      view: pluginView(connectionView(servers, connections, { kind: 'home' })),
      busy: false,
      disabled: false,
      /** 使用组件产生的操作重建实际插件视图。
       * @param action 展开、搜索或收起操作。
       * @param input 当前应用及查询词。
       */
      invoke: async (action: string, input: object) => {
        props.view = pluginView(
          connectionView(servers, connections, {
            ...input,
            kind: action.startsWith('tools') ? 'tools' : action,
          }),
        )

        return props.view
      },
    })
    const component = surface(platform)
    const root = node('root')
    const app = renderer().createApp({
      /** 随插件视图变化重新渲染。 */
      render: () => h(component, props),
    })

    app.mount(root)

    try {
      assert.doesNotMatch(text(root), new RegExp('list_apis|list_docs'))

      await click(root, '接口工作台已连接 · 2 个工具')

      assert.ok(text(root).includes(description))

      assert.ok(text(root).includes('list_groups'))

      assert.doesNotMatch(text(root), new RegExp('list_docs'))

      assert.equal(
        find(root, (entry) => entry.type === 'b'),
        undefined,
      )

      const searchRow = find(
        root,
        (entry) => entry.props.class === 'plugin-form-inline',
      )
      const serviceActions = find(
        root,
        (entry) =>
          entry.props.class === 'plugin-actions plugin-form-actions' &&
          text(entry).includes('清除认证'),
      )

      assert.ok(searchRow, '搜索栏应使用单行表单')

      assert.ok(
        find(
          searchRow,
          (entry) => entry.type === 'button' && text(entry) === '搜索',
        ),
      )

      assert.ok(serviceActions, '服务操作应右对齐')

      const toolRow = find(
        root,
        (entry) =>
          entry.props.class === 'plugin-card plugin-card-heading-actions' &&
          text(entry).includes('list_apis'),
      )

      assert.ok(toolRow, '工具操作应与标题同行')

      assert.match(text(toolRow), new RegExp('已启用'))

      assert.ok(
        find(
          toolRow,
          (entry) => entry.type === 'button' && text(entry) === '停用',
        ),
      )

      ;(field(searchRow, '搜索工具').props.onInput as (event: object) => void)({
        detail: { value: '查询标记' },
      })

      await click(root, '搜索')

      assert.ok(text(root).includes('list_apis'))

      assert.doesNotMatch(text(root), new RegExp('list_groups'))

      await click(root, '文档应用已连接 · 31 个工具')

      assert.ok(text(root).includes('查看文档'))

      assert.doesNotMatch(text(root), new RegExp('list_apis'))

      assert.doesNotMatch(text(root), new RegExp('document_tool_30'))

      const pagedSearchRow = find(
        root,
        (entry) => entry.props.class === 'plugin-form-inline',
      )

      assert.ok(pagedSearchRow)

      assert.doesNotMatch(text(pagedSearchRow), new RegExp('下一页'))

      await click(root, '下一页')

      assert.ok(text(root).includes('document_tool_30'))

      assert.doesNotMatch(text(root), new RegExp('list_docs'))

      await click(root, '文档应用已连接 · 31 个工具')

      assert.doesNotMatch(text(root), new RegExp('list_docs|查看文档'))
    } finally {
      app.unmount()
    }
  })

  test(`${platform}: MCP 添加、重新选择方式、密码遮蔽、失败保留输入、编辑与删除`, async () => {
    const { createPlugin } = await import(
      new URL('../../../plugins/mcp-connector/index.mjs', import.meta.url).href
    )
    let saved = [
      {
        id: 'a'.repeat(24),
        name: '接口工作台',
        enabled: false,
        disabledTools: [],
        connection: JSON.stringify({
          type: 'http',
          url: 'http://localhost:47821/mcp',
          headers: { Authorization: 'Bearer never-render-this' },
        }),
      },
    ]
    const plugin = createPlugin({
      load: () => saved,
      save: (value: typeof saved) => {
        saved = value
      },
      seal: JSON.stringify,
      unseal: JSON.parse,
      changed: () => {},
    })
    const errors: string[] = []
    const props = reactive({
      view: pluginView(plugin.view()) as PluginView,
      busy: false,
      disabled: false,
      invoke: async (action: string, input: object) => {
        const result = await plugin.invoke(action, input)

        props.view = pluginView(result)

        return result
      },
      onError: (message: string) => errors.push(message),
    })
    const component = surface(platform)
    const root = node('root')
    const app = renderer().createApp({
      /** 让真实插件返回的新视图触发组件更新。 */
      render: () => h(component, props),
    })

    app.mount(root)

    try {
      assert.ok(text(root).includes('接口工作台'))

      for (const label of ['添加 HTTP', '添加 stdio', '导入配置', '添加 SSE']) {
        await click(root, label)

        await click(root, label === '导入配置' ? '导入并连接' : '保存并连接')

        assert.match(errors.pop()!, new RegExp('请填写'))

        await click(root, '重新选择方式')

        assert.deepEqual(errors, [], '空表单返回不校验必填项')

        assert.ok(text(root).includes('添加 HTTP'))

        assert.ok(text(root).includes('添加 stdio'))

        assert.ok(text(root).includes('导入配置'))

        assert.ok(text(root).includes('添加 SSE'))

        assert.equal(saved.length, 1, '返回不会保存或停用已有服务')
      }

      await click(root, '导入配置')

      ;(
        field(root, 'mcpServers JSON').props.onInput as (event: object) => void
      )({
        detail: { value: 'invalid-json' },
      })

      await nextTick()

      await click(root, '导入并连接')

      assert.ok(errors.pop(), '无效配置仍需校验')

      assert.equal(field(root, 'mcpServers JSON').props.value, 'invalid-json')

      await click(root, '重新选择方式')

      assert.deepEqual(errors, [], '返回不校验未提交的配置')

      await click(root, '导入配置')

      assert.equal(field(root, 'mcpServers JSON').props.value, '')

      await click(root, '重新选择方式')

      await click(root, '添加 HTTP')

      assert.equal(field(root, 'Bearer 令牌').props.password, true)

      ;(field(root, '名称').props.onInput as (event: object) => void)({
        detail: { value: '新服务' },
      })

      ;(field(root, '服务地址').props.onInput as (event: object) => void)({
        detail: { value: 'not-a-url' },
      })

      await nextTick()

      await click(root, '保存并连接')

      assert.match(errors[0], new RegExp('完整.*地址'))

      assert.equal(field(root, '服务地址').props.value, 'not-a-url')

      assert.equal(saved.length, 1)

      await click(root, '重新选择方式')

      await click(root, '编辑')

      assert.equal(field(root, 'Bearer 令牌').props.value, '')

      assert.doesNotMatch(
        JSON.stringify(props.view),
        new RegExp('never-render-this'),
      )

      ;(field(root, '名称').props.onInput as (event: object) => void)({
        detail: { value: '' },
      })

      await nextTick()

      await click(root, '取消')

      assert.equal(saved[0].name, '接口工作台')

      await click(root, '删除')

      assert.equal(saved.length, 1)

      await click(root, '确认删除')

      assert.equal(saved.length, 0)

      assert.ok(text(root).includes('暂无 MCP 服务'))
    } finally {
      app.unmount()

      await plugin.stop()
    }
  })
}
