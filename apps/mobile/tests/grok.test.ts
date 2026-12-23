import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, h, nextTick, ref } from 'vue'
import { useCliAuthentication } from '../src/composables/useCliAuthentication'
import {
  cliLabel,
  defaultCliProfile,
  isCliProvider,
} from '../src/services/cliProfiles'
import { normalizePreferences } from '../src/store/preferencesPersistence'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import type { RemoteCliAuthentication } from '../src/types/protocol'

/** 点击真实编译模板中的按钮。
 * @param element 测试渲染的交互节点。
 */
function click(element: HostNode) {
  const handler = element.props.onClick as () => void

  handler()
}

test('Grok 设备授权使用官方地址并拒绝伪造链接', async () => {
  for (const authorizationUrl of [
    'https://auth.x.ai/device',
    'https://evil.com/device',
  ]) {
    const scope = effectScope()
    const auth = scope.run(() =>
      useCliAuthentication({
        context: () => 'grok',
        provider: () => 'grok',
        supported: () => true,
        active: () => false,
        authenticated: () => {},
        request: async () => ({
          state: 'pending',
          authorizationUrl,
          userCode: 'ABCD-EFGH',
          loginTarget: 'browser',
        }),
      }),
    )!

    try {
      await auth.login()

      assert.equal(
        auth.state.value?.state,
        authorizationUrl.includes('auth.x.ai') ? 'pending' : 'unavailable',
      )
    } finally {
      scope.stop()
    }
  }
})

test('Grok 自动兼容旧配置，并独立保存模型偏好', () => {
  assert.equal(isCliProvider('grok'), true)

  assert.equal(cliLabel('grok'), 'Grok')

  assert.deepEqual(
    normalizePreferences({}).cliProfiles?.grok,
    defaultCliProfile('grok'),
  )
  const saved = normalizePreferences({
    cliProvider: 'grok',
    cliProfiles: {
      grok: { modelId: 'grok-test', effort: 'high', fast: false },
    },
  })

  assert.equal(saved.cliProvider, 'grok')

  assert.equal(saved.cliProfiles?.grok.modelId, 'grok-test')

  assert.notEqual(saved.cliProfiles?.codex.modelId, 'grok-test')
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' Grok 登录沿用共用页面，仅显示标题、必要授权码、错误和操作',
    async () => {
      const state = ref<RemoteCliAuthentication>({ state: 'required' })
      const busy = ref(false)
      const connected = ref(true)
      const opened: string[] = []
      const copied: string[] = []
      const actions: string[] = []
      const installRequests: string[] = []
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/CliLoginPanel.vue',
          import.meta.url,
        ),
        {
          '@/services/transport': {
            transport: {
              request: async (action: string) => {
                installRequests.push(action)

                return [
                  {
                    provider: 'grok',
                    installed: false,
                    installable: true,
                    current: '',
                    latest: '1.2.3',
                    updating: action === 'cli.update',
                    error: '',
                  },
                ]
              },
            },
          },
          '@/components/AppIcon.vue': { render: () => null },
          '@/services/resourceLinks': {
            openWebBrowser: (url: string) => opened.push(url),
          },
        },
        {
          uni: {
            setClipboardData: ({ data }: { data: string }) => copied.push(data),
          },
        },
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: 'grok',
            state: state.value,
            busy: busy.value,
            connected: connected.value,
            onLogin: () => actions.push('login'),
            onRefresh: () => actions.push('refresh'),
            onSetup: () => actions.push('setup'),
          }),
      })

      app.mount(root)

      /** 从实际模板查找按钮，缺失时直接报告文案。
       * @param label 需要操作的按钮文案。
       */
      function button(label: string) {
        const result = find(
          root,
          (element) =>
            element.type === 'button' && element.text.trim() === label,
        )

        assert.ok(result, label)

        return result
      }

      try {
        assert.ok(find(root, (element) => element.text === '登录 Grok'))

        assert.equal(
          find(
            root,
            (element) => element.props.class === 'cli-login-description',
          ),
          undefined,
        )

        click(button('开始登录'))

        assert.deepEqual(actions, ['login'])

        busy.value = true

        await nextTick()

        assert.equal(button('打开中…').props.disabled, true)

        busy.value = false

        state.value = {
          state: 'pending',
          loginTarget: 'browser',
          authorizationUrl: 'https://auth.x.ai/device',
          userCode: 'ABCD-EFGH',
        }

        await nextTick()

        assert.ok(find(root, (element) => element.text === 'ABCD-EFGH'))

        click(button('前往登录'))

        click(
          find(
            root,
            (element) => element.props['aria-label'] === '复制授权码',
          )!,
        )

        assert.deepEqual(opened, ['https://auth.x.ai/device'])

        assert.deepEqual(copied, ['ABCD-EFGH'])

        state.value = { state: 'unavailable', message: '授权已过期' }

        await nextTick()

        assert.ok(
          find(
            root,
            (element) =>
              element.props.role === 'status' && element.text === '授权已过期',
          ),
        )

        assert.equal(
          find(root, (element) => element.props['aria-label'] === '复制授权码'),
          undefined,
        )

        click(button('开始登录'))

        click(button('重新检查'))

        state.value = {
          state: 'unavailable',
          installRequired: true,
          message: '尚未安装 Grok',
        }

        await nextTick()

        click(button('前往设置下载'))

        await new Promise<void>((resolve) => setImmediate(resolve))

        await nextTick()

        assert.deepEqual(opened, ['https://auth.x.ai/device'])

        assert.deepEqual(installRequests, [])

        assert.deepEqual(actions, ['login', 'login', 'refresh', 'setup'])

        connected.value = false

        await nextTick()

        assert.equal(button('前往设置下载').props.disabled, true)

        assert.equal(button('重新检查').props.disabled, true)
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform + ' Grok 位于第三个 Codex 下方、Codex2 上方，支持登录、切换和退出',
    async () => {
      const authentication = ref<RemoteCliAuthentication['state']>('required')
      const actions: string[] = []
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/connection/CliSwitcher.vue',
          import.meta.url,
        ),
        {
          '@/components/MotionPresence.vue': {
            props: ['visible'],
            setup:
              (
                props: { visible: boolean },
                { slots }: { slots: { default?: () => unknown } },
              ) =>
              () =>
                props.visible ? h('view', slots.default?.() as []) : null,
          },
          '@/composables/usePopoverPosition': {
            usePopoverPosition: () => ({
              anchorId: 'grok-menu',
              style: ref({}),
            }),
          },
          '@/composables/useOutsideDismiss': { useOutsideDismiss: () => {} },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: 'codex',
            providers: ['codex', 'codex2', 'codex3', 'grok', 'deepseek'],
            disabled: false,
            authentication: { grok: authentication.value },
            logoutProviders: ['grok'],
            onLogin: (provider: string) => actions.push('login:' + provider),
            onSelect: (provider: string) => actions.push('select:' + provider),
            onLogout: (provider: string) => actions.push('logout:' + provider),
          }),
      })

      app.mount(root)

      try {
        for (const state of ['required', 'authenticated'] as const) {
          authentication.value = state

          await nextTick()
          const trigger = find(
            root,
            (element) => element.props['aria-haspopup'] === 'menu',
          )!

          click(trigger)

          await nextTick()
          const option = find(
            root,
            (element) =>
              element.props.role === 'menuitemradio' &&
              element.children.some((child) => child.text === 'Grok'),
          )!

          assert.ok(option)

          assert.ok(
            find(
              option,
              (element) =>
                element.type === 'image' &&
                element.props.src ===
                  '/static/icons/grok.' + (platform === 'h5' ? 'svg' : 'png'),
            ),
          )
          const group = option.parent!.parent!

          const rows = group.children.filter((child) =>
            child.children.some(
              (button) => button.props.role === 'menuitemradio',
            ),
          )

          assert.equal(rows.indexOf(option.parent!), 3)

          assert.ok(
            find(
              rows[2],
              (element) =>
                element.type === 'image' &&
                element.props.src ===
                  '/static/icons/codex3.' + (platform === 'h5' ? 'svg' : 'png'),
            ),
          )

          assert.ok(find(rows[4], (element) => element.text === 'Deep Code'))

          if (state === 'authenticated') {
            const logout = find(
              root,
              (element) => element.props['aria-label'] === '退出 Grok 登录',
            )!

            click(logout)
          }

          click(option)

          await nextTick()
        }

        assert.deepEqual(actions, ['login:grok', 'logout:grok', 'select:grok'])
      } finally {
        app.unmount()
      }
    },
  )
}
