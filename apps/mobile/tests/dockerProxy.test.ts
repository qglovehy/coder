import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('代理配置读取当前订阅，保存失败可重试，重复点击不会重复提交', async () => {
  let fail = true
  let saves = 0
  let submitted: unknown
  let selectedNode = 'Auto'
  const component = compileComponent(
    new URL(
      '../src/pages/workspace/components/settings/DockerProxyCard.vue',
      import.meta.url,
    ),
    {
      '@/components/AppInput.vue': compileComponent(
        new URL('../src/components/AppInput.vue', import.meta.url),
        {},
        {},
        'h5',
      ),
      '@/components/AppSwitch.vue': compileComponent(
        new URL('../src/components/AppSwitch.vue', import.meta.url),
      ),
      '@/services/attachmentPicker': {
        pickAttachments: async () => [
          {
            name: 'proxy.yml',
            size: 9,
            blob: { text: async () => 'proxies:\n' },
            /** 浏览器测试文件不持有临时资源。 */
            dispose() {},
          },
        ],
      },
      '@/services/transport': {
        transport: {
          request: async (action: string, payload: unknown) => {
            if (action === 'device.selectProxy') {
              selectedNode = (payload as { name: string }).name
            }

            if (action === 'device.configureProxy') {
              saves++

              submitted = payload

              await new Promise<void>((ready) => setImmediate(ready))

              if (fail) {
                throw new Error('重载失败，原配置已保留')
              }
            }

            return {
              enabled: true,
              subscription: 'https://example.test/clash',
              nodes: ['Auto', '日本'],
              selectedNode,
            }
          },
        },
      },
    },
    { Error },
    'h5',
  )
  const root = node('root')
  const app = renderer().createApp({
    render: () => h(component, { visible: true, connected: true }),
  })

  app.mount(root)

  try {
    await new Promise<void>((ready) => setImmediate(ready))
    const input = find(root, (entry) => entry.type === 'input')!

    assert.equal(input.props.value, 'https://example.test/clash')
    const scroll = find(root, (entry) => entry.type === 'scroll-view')!
    const grid = find(
      scroll,
      (entry) => entry.props['aria-label'] === '代理节点',
    )!
    const automatic = find(
      grid,
      (entry) => entry.type === 'text' && entry.text === '自动选择',
    )!.parent!
    const japan = find(
      grid,
      (entry) => entry.type === 'text' && entry.text === '日本',
    )!.parent!

    assert.equal(automatic.props['aria-pressed'], true)

    await (japan.props.onClick as () => Promise<void>)()

    await nextTick()

    assert.equal(selectedNode, '日本')

    assert.equal(japan.props['aria-pressed'], true)

    assert.equal(automatic.props['aria-pressed'], false)

    assert.equal(saves, 0)

    const button = find(
      root,
      (entry) => entry.type === 'button' && entry.text.includes('保存并应用'),
    )!

    assert.ok(button)

    assert.equal(
      find(scroll, (entry) => entry === button),
      undefined,
    )

    ;(button.props.onClick as () => void)()

    ;(button.props.onClick as () => void)()

    await new Promise<void>((ready) => setImmediate(ready))

    await nextTick()

    assert.equal(saves, 1)

    assert.ok(
      find(
        root,
        (entry) =>
          entry.props.role === 'alert' && entry.text.includes('重载失败'),
      ),
    )

    fail = false

    ;(button.props.onClick as () => void)()

    await new Promise<void>((ready) => setImmediate(ready))

    await nextTick()

    assert.equal(saves, 2)

    assert.ok(
      find(
        root,
        (entry) =>
          entry.props.role === 'status' && entry.text.includes('已保存'),
      ),
    )

    const upload = find(
      root,
      (entry) => entry.type === 'button' && entry.text.includes('上传 .yml'),
    )!

    await (upload.props.onClick as () => Promise<void>)()

    await nextTick()

    await (button.props.onClick as () => Promise<void>)()

    assert.deepEqual(JSON.parse(JSON.stringify(submitted)), {
      enabled: true,
      subscription: 'https://example.test/clash',
      file: { name: 'proxy.yml', content: 'proxies:\n' },
    })

    const actions = find(
      root,
      (entry) => entry.props.class === 'proxy-file-actions',
    )!
    const replace = find(
      actions,
      (entry) => entry.text.trim() === '更换 .yml 文件',
    )!
    const useSubscription = find(
      actions,
      (entry) => entry.text.trim() === '改用订阅地址',
    )!

    for (const action of [replace, useSubscription]) {
      assert.equal(action.type, 'button')

      assert.equal(action.props.class, 'secondary-button proxy-file-button')
    }

    const changeSource = useSubscription.props.onClick as () => void

    changeSource()

    await nextTick()

    assert.equal(find(root, 'input')?.props.value, 'https://example.test/clash')

    assert.equal(
      find(root, (entry) => entry === useSubscription),
      undefined,
    )

    await (button.props.onClick as () => Promise<void>)()

    assert.deepEqual(JSON.parse(JSON.stringify(submitted)), {
      enabled: true,
      subscription: 'https://example.test/clash',
    })
  } finally {
    app.unmount()
  }
})
