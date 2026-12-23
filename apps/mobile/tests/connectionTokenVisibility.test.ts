import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { h, nextTick, reactive, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('口令按钮的悬停背景贴齐输入框右侧内边缘，不留空隙或越过边框', () => {
  const inputSource = readFileSync(
    new URL('../src/components/AppInput.vue', import.meta.url),
    'utf8',
  )
  const dialogSource = readFileSync(
    new URL(
      '../src/pages/workspace/components/connection/ConnectionDialog.vue',
      import.meta.url,
    ),
    'utf8',
  )
  const inputStyle = inputSource.match(
    new RegExp('\\.app-input\\s*\\{([^}]+)\\}'),
  )![1]
  const buttonStyle = dialogSource.match(
    new RegExp('\\.token-visibility-button\\s*\\{([^}]+)\\}'),
  )![1]
  const paddingRight = Number(
    inputStyle.match(new RegExp('padding:\\s*0\\s+(\\d+)px'))![1],
  )
  const marginRight = Number(
    buttonStyle.match(new RegExp('margin-right:\\s*(-?\\d+)px'))![1],
  )

  assert.equal(
    paddingRight + marginRight,
    0,
    '悬停区域右边缘必须与输入框内边缘重合',
  )
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform}: 连接口令可显示和隐藏，切换保留输入，重新打开恢复隐藏`, async () => {
    const connections: string[][] = []
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/connection/ConnectionDialog.vue',
        import.meta.url,
      ),
      {
        '@/components/MotionPresence.vue': {
          setup:
            (_: unknown, { slots }: { slots: { default?: () => unknown } }) =>
            () =>
              h('view', slots.default?.()),
        },
        '@/composables/useConnectionAddress': {
          useConnectionAddress: () => ({
            url: ref('ws://pc:8787'),
            switchingLabel: ref('切换地址'),
            rememberAddress: () => {},
            switchAddress: () => {},
          }),
        },
        '@/store/preferences': {
          usePreferencesStore: () => ({ agentToken: 'saved-token' }),
        },
        '@/services/connectionDiagnostics': {
          connectionDiagnosticReport: () => '',
        },
        '@/services/message': { message: {} },
      },
      {},
      platform,
    )
    const state = reactive({ visible: true, loading: false })
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          ...state,
          error: '',
          connected: true,
          onConnect: (url: string, token: string) =>
            connections.push([url, token]),
        }),
    })

    app.mount(root)

    try {
      const input = find(
        root,
        (element) => element.props['aria-label'] === '连接口令',
      )!
      const button = find(
        root,
        (element) => element.props['aria-label'] === '显示口令',
      )!
      const icon = find(button, 'image')!

      assert.ok(input)

      assert.ok(button)

      assert.equal(input.props.value, 'saved-token')

      assert.equal(
        platform === 'h5' ? input.props.type : input.props.password,
        platform === 'h5' ? 'password' : true,
      )

      assert.equal(
        icon.props.src,
        `/static/icons/eye.${platform === 'h5' ? 'svg' : 'png'}`,
      )

      ;(input.props.onInput as (event: unknown) => void)({
        detail: { value: 'edited-token' },
      })

      await nextTick()

      ;(button.props.onClick as () => void)()

      await nextTick()

      assert.equal(button.props['aria-label'], '隐藏口令')

      assert.equal(button.props['aria-pressed'], true)

      assert.equal(input.props.value, 'edited-token')

      assert.equal(
        platform === 'h5' ? input.props.type : input.props.password,
        platform === 'h5' ? 'text' : false,
      )

      assert.equal(
        icon.props.src,
        `/static/icons/eye-off.${platform === 'h5' ? 'svg' : 'png'}`,
      )

      assert.deepEqual(connections, [])

      ;(button.props.onClick as () => void)()

      await nextTick()

      assert.equal(button.props['aria-label'], '显示口令')

      assert.equal(input.props.value, 'edited-token')

      ;(button.props.onClick as () => void)()

      await nextTick()

      state.visible = false

      await nextTick()

      state.visible = true

      await nextTick()

      assert.equal(button.props['aria-pressed'], false)

      assert.equal(
        platform === 'h5' ? input.props.type : input.props.password,
        platform === 'h5' ? 'password' : true,
      )

      state.loading = true

      await nextTick()

      assert.equal(button.props.disabled, true)

      assert.equal(input.props.disabled, true)

      state.loading = false

      await nextTick()
      const submit = find(
        root,
        (element) => element.props.class === 'primary-button',
      )!

      ;(submit.props.onClick as () => void)()

      assert.deepEqual(connections, [['ws://pc:8787', 'edited-token']])
    } finally {
      app.unmount()
    }
  })

  test(`${platform}: Codex 退出时连接按钮合并为重启并连接`, async () => {
    let restarted = 0
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/connection/ConnectionDialog.vue',
        import.meta.url,
      ),
      {
        '@/components/MotionPresence.vue': {
          setup:
            (_: unknown, { slots }: { slots: { default?: () => unknown } }) =>
            () =>
              h('view', slots.default?.()),
        },
        '@/composables/useConnectionAddress': {
          useConnectionAddress: () => ({
            url: ref('ws://pc:8787'),
            switchingLabel: ref('切换地址'),
            rememberAddress: () => {},
            switchAddress: () => {},
          }),
        },
        '@/store/preferences': {
          usePreferencesStore: () => ({ agentToken: 'saved-token' }),
        },
        '@/services/connectionDiagnostics': {
          connectionDiagnosticReport: () => '',
        },
        '@/services/message': { message: {} },
      },
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          visible: true,
          loading: false,
          connected: true,
          error: 'Codex 进程已退出，请重启电脑代理',
          restartRequired: true,
          onRestart: () => restarted++,
        }),
    })

    app.mount(root)

    try {
      const submit = find(
        root,
        (element) => element.props.class === 'primary-button',
      )!

      assert.ok(find(root, (element) => element.text === '重启并连接'))

      ;(submit.props.onClick as () => void)()

      assert.equal(restarted, 1)
    } finally {
      app.unmount()
    }
  })
}
