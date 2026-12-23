import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileStyle, parse } from '@vue/compiler-sfc'
import { h, nextTick, reactive } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

for (const platform of ['h5', 'app'] as const) {
  test(`${platform}: 插件密码独立显示隐藏、保留输入、禁用时不可切换，切换表单恢复隐藏`, async () => {
    const component = compileComponent(
      new URL(
        '../../../packages/plugin-ui/src/PluginFields.vue',
        import.meta.url,
      ),
      {},
      {},
      platform,
    )
    const changes: string[][] = []
    const state = reactive({
      fields: [
        { key: 'name', type: 'text' as const, label: '名称' },
        { key: 'token', type: 'secret' as const, label: 'Bearer 令牌' },
        { key: 'headers', type: 'secret' as const, label: '其他请求头 JSON' },
      ],
      values: { name: 'API Workbench', token: 'test-token', headers: '{}' },
      disabled: false,
    })
    const root = node('root')
    const app = renderer().createApp({
      /** 跟随表单状态更新真实密码字段。 */
      render: () =>
        h(component, {
          ...state,
          onChange: (key: keyof typeof state.values, value: string) => {
            changes.push([key, value])

            state.values[key] = value
          },
        }),
    })

    app.mount(root)

    try {
      const token = find(
        root,
        (entry) => entry.props['aria-label'] === 'Bearer 令牌',
      )!
      const headers = find(
        root,
        (entry) => entry.props['aria-label'] === '其他请求头 JSON',
      )!
      const button = find(
        root,
        (entry) => entry.props['aria-label'] === '显示Bearer 令牌',
      )!
      const icon = find(button, 'image')!

      assert.equal(
        find(root, (entry) => entry.props['aria-label'] === '显示名称'),
        undefined,
      )

      assert.equal(token.props.password, true)

      assert.equal(headers.props.password, true)

      assert.equal(
        icon.props.src,
        `/static/icons/eye.${platform === 'h5' ? 'svg' : 'png'}`,
      )

      ;(token.props.onInput as (event: object) => void)({
        detail: { value: 'edited-token' },
      })

      await nextTick()

      ;(button.props.onClick as (event: object) => void)({
        stopPropagation: () => {},
      })

      await nextTick()

      assert.equal(token.props.password, false)

      assert.equal(token.props.value, 'edited-token')

      assert.equal(headers.props.password, true)

      assert.equal(button.props['aria-label'], '隐藏Bearer 令牌')

      assert.equal(button.props['aria-pressed'], true)

      assert.equal(
        icon.props.src,
        `/static/icons/eye-off.${platform === 'h5' ? 'svg' : 'png'}`,
      )

      assert.deepEqual(changes, [['token', 'edited-token']])

      ;(button.props.onClick as (event: object) => void)({
        stopPropagation: () => {},
      })

      await nextTick()

      assert.equal(token.props.password, true)

      state.disabled = true

      await nextTick()

      ;(button.props.onClick as (event: object) => void)({
        stopPropagation: () => {},
      })

      await nextTick()

      assert.equal(button.props.disabled, true)

      assert.equal(token.props.disabled, true)

      assert.equal(token.props.password, true)

      state.disabled = false

      await nextTick()

      ;(button.props.onClick as (event: object) => void)({
        stopPropagation: () => {},
      })

      await nextTick()

      state.fields = state.fields.map((entry) => ({ ...entry }))

      await nextTick()

      assert.equal(token.props.password, true)

      assert.equal(token.props.value, 'edited-token')

      assert.equal(button.props['aria-pressed'], false)
    } finally {
      app.unmount()
    }
  })
}

test('H5 定时消息框编译后仍覆盖原生 textarea 默认样式，不露出内层边框和拖拽角', () => {
  const path = new URL(
    '../../../packages/plugin-ui/src/PluginFields.vue',
    import.meta.url,
  )
  const component = compileComponent(path, {}, {}, 'h5')
  const root = node('root')
  const app = renderer().createApp(component, {
    fields: [{ key: 'text', type: 'textarea', label: '消息' }],
    values: { text: '消息草稿' },
    disabled: false,
  })
  const require = createRequire(import.meta.url)
  const {
    default: uniapp,
  } = require('@dcloudio/uni-cli-shared/dist/postcss/plugins/uniapp')
  const previousPlatform = process.env.UNI_PLATFORM

  process.env.UNI_PLATFORM = 'h5'

  app.mount(root)

  try {
    const textarea = find(root, 'textarea')!

    assert.ok(textarea.props.class, '真实原生 textarea 必须通过 class 接收样式')

    assert.equal(textarea.props.value, '消息草稿')

    const { descriptor } = parse(readFileSync(path, 'utf8'))
    const style = compileStyle({
      source: descriptor.styles[0].content,
      filename: path.pathname,
      id: 'data-v-plugin-fields',
      scoped: true,
      postcssPlugins: [uniapp()],
    })

    assert.deepEqual(style.errors, [])
    const declarations = new Map<string, string>()
    const selector = `.${textarea.props.class}[data-v-plugin-fields]`

    style.rawResult!.root.walkRules((rule) => {
      if (rule.selectors.includes(selector)) {
        rule.walkDecls((declaration) => {
          declarations.set(declaration.prop, declaration.value)
        })
      }
    })

    assert.equal(declarations.get('width'), '100%')

    assert.equal(declarations.get('box-sizing'), 'border-box')

    assert.equal(declarations.get('border'), '0')

    assert.equal(declarations.get('background'), 'var(--transparent)')

    assert.equal(declarations.get('color'), 'var(--neutral-ee)')

    assert.equal(declarations.get('resize'), 'none')

    assert.equal(declarations.get('outline'), 'none')
  } finally {
    app.unmount()

    if (previousPlatform === undefined) {
      delete process.env.UNI_PLATFORM
    } else {
      process.env.UNI_PLATFORM = previousPlatform
    }
  }
})
