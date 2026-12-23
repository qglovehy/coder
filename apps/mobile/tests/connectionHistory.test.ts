import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp, h, nextTick, reactive } from 'vue'
import { usePreferencesStore } from '../src/store/preferences'
import {
  persistPreferences,
  normalizePreferences,
} from '../src/plugins/persist'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

test('成功连接按地址保存独立口令、去重更新、重新加载后保留并可删除', () => {
  const storage = new Map<string, string>()

  Object.assign(globalThis, {
    uni: {
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: string) => storage.set(key, value),
    },
  })
  /** 使用真实持久化插件模拟重启。 */
  function reload() {
    const pinia = createPinia().use(persistPreferences)

    createSSRApp({}).use(pinia)

    setActivePinia(pinia)

    return usePreferencesStore()
  }
  const preferences = reload()

  preferences.rememberConnection('ws://local:8787', 'local-token')

  preferences.rememberConnection('ws://relay:8099/ws/pc', 'relay-token')

  preferences.rememberConnection('ws://local:8787', 'updated-token')

  const restored = reload()

  assert.deepEqual(restored.connectionHistory, [
    { url: 'ws://local:8787', token: 'updated-token' },
    { url: 'ws://relay:8099/ws/pc', token: 'relay-token' },
  ])

  restored.forgetConnection('ws://local:8787')

  assert.deepEqual(reload().connectionHistory, [
    { url: 'ws://relay:8099/ws/pc', token: 'relay-token' },
  ])

  for (let index = 0; index < 25; index++) {
    restored.rememberConnection(`ws://pc-${index}:8787`, 'fixture')
  }

  assert.equal(restored.connectionHistory.length, 20)

  assert.deepEqual(normalizePreferences({}).connectionHistory, [])

  assert.deepEqual(
    normalizePreferences({
      connectionHistory: [null, {}, { url: 'https://pc', token: 'bad' }],
    }).connectionHistory,
    [],
  )
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform}: 清空地址、点击展开历史、选择后恢复对应口令并自动连接，加载时禁止重复提交`, async () => {
    setActivePinia(createPinia())
    const preferences = usePreferencesStore()

    preferences.agentUrl = 'ws://local:8787'

    preferences.agentToken = 'local-token'

    preferences.rememberConnection('ws://local:8787', 'local-token')

    preferences.rememberConnection('ws://relay:8099/ws/pc', 'relay-token')

    const connections: string[][] = []
    const state = reactive({ visible: true, loading: false })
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
          ...state,
          error: '',
          connected: true,
          onConnect: (url: string, token: string) =>
            connections.push([url, token]),
        }),
    })

    app.mount(root)

    try {
      const address = find(
        root,
        (item) => item.props['aria-label'] === 'WebSocket 地址',
      )!
      const clear = find(
        root,
        (item) => item.props['aria-label'] === '清空地址',
      )!

      ;(clear.props.onClick as (event: unknown) => void)({
        stopPropagation: () => {},
      })

      await nextTick()

      assert.equal(address.props.value, '')

      assert.equal(preferences.connectionHistory.length, 2)

      ;(address.props.onFocus as () => void)()

      await nextTick()

      assert.ok(
        find(root, (item) => item.props['aria-label'] === '已保存的连接'),
      )
      const select = find(
        root,
        (item) => item.props['aria-label'] === '连接 ws://relay:8099/ws/pc',
      )!

      ;(select.props.onClick as () => void)()

      await nextTick()

      assert.deepEqual(connections, [['ws://relay:8099/ws/pc', 'relay-token']])

      assert.equal(address.props.value, 'ws://relay:8099/ws/pc')

      assert.equal(
        find(root, (item) => item.props['aria-label'] === '连接口令')!.props
          .value,
        'relay-token',
      )

      assert.equal(
        find(root, (item) => item.props['aria-label'] === '已保存的连接'),
        undefined,
      )

      state.loading = true

      await nextTick()

      ;(select.props.onClick as () => void)()

      assert.equal(connections.length, 1)

      assert.equal(address.props.disabled, true)

      state.loading = false

      await nextTick()

      ;(address.props.onFocus as () => void)()

      await nextTick()

      const remove = find(
        root,
        (item) => item.props['aria-label'] === '删除已保存连接 ws://local:8787',
      )!

      ;(remove.props.onClick as () => void)()

      await nextTick()

      assert.equal(preferences.connectionHistory.length, 1)

      state.visible = false

      await nextTick()

      state.visible = true

      await nextTick()

      assert.equal(
        find(root, (item) => item.props['aria-label'] === '已保存的连接'),
        undefined,
      )
    } finally {
      app.unmount()
    }
  })
}
