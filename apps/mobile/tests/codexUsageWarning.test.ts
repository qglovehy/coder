import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp, effectScope, h, nextTick, ref } from 'vue'
import { useCodexUsageWarning } from '../src/composables/useCodexUsageWarning'
import { usePreferencesStore } from '../src/store/preferences'
import { useUsageStore } from '../src/store/usage'
import {
  normalizePreferences,
  persistPreferences,
} from '../src/store/preferencesPersistence'
import { message } from '../src/services/message'
import { transport } from '../src/services/transport'
import type { RemoteUsage } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 创建真实五小时窗口，已用比例与剩余比例遵循协议。
 * @param remaining 剩余百分比。
 * @param resetsAt 秒级重置时间。
 * @param fetchedAt 快照版本时间。
 */
function snapshot(
  remaining: number,
  resetsAt = Math.floor(Date.now() / 1000) + 18000,
  fetchedAt = Date.now(),
): RemoteUsage {
  return {
    fetchedAt,
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        primary: {
          usedPercent: 100 - remaining,
          windowDurationMins: 300,
          resetsAt,
        },
        secondary: {
          usedPercent: 100,
          windowDurationMins: 10080,
          resetsAt: resetsAt + 604800,
        },
      },
    ],
  }
}

test('五小时额度跨过 10% 时提醒，每周期一次，刷新、旧推送及关闭重开不重复', async (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const usage = useUsageStore()
  const warning = context.mock.method(message, 'warning', () => {})
  const scope = effectScope()
  const cycle = Math.floor(Date.now() / 1000) + 18000

  scope.run(() => useCodexUsageWarning(() => true))

  try {
    usage.update(snapshot(10.1, cycle, 1))

    await nextTick()

    assert.equal(warning.mock.callCount(), 0, '周额度耗尽不触发五小时提醒')

    usage.update(snapshot(10, cycle, 2))

    await nextTick()

    assert.deepEqual(warning.mock.calls[0].arguments, [
      'Codex 5 小时额度仅剩 10%',
    ])

    usage.update(snapshot(8, cycle, 3))

    await nextTick()

    usage.update(snapshot(10, cycle, 2))

    await nextTick()

    preferences.codexUsageWarningEnabled = false

    await nextTick()

    preferences.codexUsageWarningEnabled = true

    await nextTick()

    const cycleAfterReset = cycle + 18000

    usage.update(snapshot(100, cycleAfterReset, 4))

    await nextTick()

    assert.equal(warning.mock.callCount(), 1)

    context.mock.method(transport, 'request', async () =>
      snapshot(7, cycleAfterReset, 5),
    )

    await usage.refresh(true)

    await nextTick()

    assert.equal(warning.mock.callCount(), 2, '查询返回的低额度同样提醒')

    usage.update(snapshot(0, cycleAfterReset, 6))

    await nextTick()

    assert.equal(warning.mock.callCount(), 2)
  } finally {
    scope.stop()
  }
})

test('默认开启，首次读到低额度也提醒；关闭或页面不可见时不消费提醒', async (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const usage = useUsageStore()
  const active = ref(false)
  const warning = context.mock.method(message, 'warning', () => {})
  const scope = effectScope()

  assert.equal(preferences.codexUsageWarningEnabled, true)

  preferences.codexUsageWarningEnabled = false

  usage.update(snapshot(5))

  scope.run(() => useCodexUsageWarning(() => active.value))

  try {
    active.value = true

    await nextTick()

    assert.equal(warning.mock.callCount(), 0)

    active.value = false

    preferences.codexUsageWarningEnabled = true

    await nextTick()

    assert.equal(warning.mock.callCount(), 0)

    assert.deepEqual(preferences.codexUsageWarningCycles, {})

    active.value = true

    await nextTick()

    assert.equal(warning.mock.callCount(), 1)

    scope.stop()

    usage.update(snapshot(5, Math.floor(Date.now() / 1000) + 36000))

    await nextTick()

    assert.equal(warning.mock.callCount(), 1, '卸载后不再监听')
  } finally {
    scope.stop()
  }
})

test('额度从 12% 直接跳到 9% 仍提醒，后续降到 0% 不重复提醒', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()
  const warning = context.mock.method(message, 'warning', () => {})
  const scope = effectScope()
  const cycle = Math.floor(Date.now() / 1000) + 18000

  scope.run(() => useCodexUsageWarning(() => true))

  try {
    usage.update(snapshot(12, cycle, 1))

    await nextTick()

    assert.equal(warning.mock.callCount(), 0)

    usage.update(snapshot(9, cycle, 2))

    await nextTick()

    assert.deepEqual(warning.mock.calls[0].arguments, [
      'Codex 5 小时额度仅剩 9%',
    ])

    usage.update(snapshot(0, cycle, 3))

    await nextTick()

    assert.equal(warning.mock.callCount(), 1)
  } finally {
    scope.stop()
  }
})

test('Codex 各入口与电脑独立去重，其他 CLI 和 API Key 不提醒', async (context) => {
  setActivePinia(createPinia())
  const preferences = usePreferencesStore()
  const usage = useUsageStore()
  const warning = context.mock.method(message, 'warning', () => {})
  const scope = effectScope()
  const cycle = Math.floor(Date.now() / 1000) + 18000

  scope.run(() => useCodexUsageWarning(() => true))

  try {
    preferences.agentUrl = 'ws://first:8787'

    usage.update(snapshot(0, cycle))

    await nextTick()

    for (const provider of ['deepseek', 'grok', 'api-' + 'a'.repeat(32)]) {
      preferences.cliProvider = provider as typeof preferences.cliProvider

      await nextTick()
    }

    assert.equal(warning.mock.callCount(), 1)

    for (const provider of ['codex2', 'codex3', 'codex'] as const) {
      preferences.cliProvider = provider

      await nextTick()
    }

    assert.equal(warning.mock.callCount(), 3, '切回已提醒账号不再弹出')

    preferences.agentUrl = 'ws://second:8787'

    usage.reset()

    usage.update(snapshot(9, cycle))

    await nextTick()

    assert.equal(warning.mock.callCount(), 4)

    preferences.agentUrl = 'ws://first:8787'

    usage.reset()

    usage.update(snapshot(9, cycle))

    await nextTick()

    assert.equal(warning.mock.callCount(), 4)
  } finally {
    scope.stop()
  }
})

test('缺失、过期、不可用及异常五小时数据不误报，窗口顺序按持续时间识别', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()
  const warning = context.mock.method(message, 'warning', () => {})
  const scope = effectScope()

  scope.run(() => useCodexUsageWarning(() => true))

  try {
    const invalid = [
      { ...snapshot(5), buckets: [] },
      { ...snapshot(5), unavailableReason: '额度读取失败' },
      { ...snapshot(5), accountAvailable: false },
      snapshot(5, Math.floor(Date.now() / 1000) - 1),
      snapshot(5, Number.NaN),
      snapshot(Number.NaN),
      snapshot(-1),
      snapshot(101),
    ]
    const weekOnly = snapshot(5)

    weekOnly.buckets[0].primary = null

    invalid.push(weekOnly)

    for (const [index, value] of invalid.entries()) {
      usage.reset()

      usage.update({ ...value, fetchedAt: index + 1 })

      await nextTick()
    }

    assert.equal(warning.mock.callCount(), 0)

    const swapped = snapshot(5)
    const bucket = swapped.buckets[0]

    ;[bucket.primary, bucket.secondary] = [bucket.secondary, bucket.primary]

    usage.update(swapped)

    await nextTick()

    assert.equal(warning.mock.callCount(), 1)
  } finally {
    scope.stop()
  }
})

test('开关和周期去重持久化，旧配置默认启用，损坏记录不传播', async (context) => {
  const storage = new Map<string, string>()
  const cycle = Math.floor(Date.now() / 1000) + 18000

  const previousUni = Object.getOwnPropertyDescriptor(globalThis, 'uni')

  context.after(() => {
    if (previousUni) {
      Object.defineProperty(globalThis, 'uni', previousUni)
    } else {
      Reflect.deleteProperty(globalThis, 'uni')
    }
  })

  Object.defineProperty(globalThis, 'uni', {
    value: {
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: string) => storage.set(key, value),
    },
    configurable: true,
  })
  const warning = context.mock.method(message, 'warning', () => {})

  /** 模拟重启页面后重新加载偏好与监听。 */
  function restart() {
    const pinia = createPinia().use(persistPreferences)

    createSSRApp({}).use(pinia)

    setActivePinia(pinia)
    const scope = effectScope()

    scope.run(() => useCodexUsageWarning(() => true))

    return {
      preferences: usePreferencesStore(),
      usage: useUsageStore(),
      scope,
    }
  }

  const first = restart()

  first.usage.update(snapshot(10, cycle))

  await nextTick()

  first.scope.stop()

  const second = restart()

  second.usage.update(snapshot(9, cycle))

  await nextTick()

  assert.equal(warning.mock.callCount(), 1, '页面重启后同周期不重复')

  second.preferences.codexUsageWarningEnabled = false

  second.scope.stop()

  const third = restart()

  try {
    assert.equal(third.preferences.codexUsageWarningEnabled, false)

    third.usage.update(snapshot(5, cycle + 18000))

    await nextTick()

    assert.equal(warning.mock.callCount(), 1)

    assert.equal(normalizePreferences({}).codexUsageWarningEnabled, true)

    assert.equal(
      normalizePreferences({ codexUsageWarningEnabled: 'false' })
        .codexUsageWarningEnabled,
      true,
    )

    assert.deepEqual(
      normalizePreferences({
        codexUsageWarningCycles: { bad: '123', expired: 1, invalid: NaN },
      }).codexUsageWarningCycles,
      {},
    )
  } finally {
    third.scope.stop()
  }
})

for (const platform of ['h5', 'app'] as const) {
  test(
    platform + ' 功能页默认开启额度提醒，点击立即关闭并保留其他未保存草稿',
    async (context) => {
      setActivePinia(createPinia())
      const preferences = usePreferencesStore()
      const saved: unknown[] = []

      context.mock.method(transport, 'request', async () => ({
        configured: false,
      }))
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/settings/UserSettingsPanel.vue',
          import.meta.url,
        ),
        {
          '@/store/appLock': { useAppLockStore: () => ({ native: false }) },
          '@/composables/useTheme': {
            useTheme: () => ({
              mode: ref('dark'),
              name: ref('dark'),
              color: ref('blue'),
              setColor: () => {},
              setMode: () => {},
            }),
          },
          '@/composables/usePhoneNotificationSettings': {
            usePhoneNotificationSettings: () => ({ visible: ref(false) }),
          },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            settings: preferences.userSettings,
            visible: true,
            connected: false,
            screenshot: { supported: ref(false) },
            codexUsageWarningEnabled: preferences.codexUsageWarningEnabled,
            onToggleCodexUsageWarning: (enabled: boolean) => {
              preferences.codexUsageWarningEnabled = enabled
            },
            onSave: (settings: unknown) => saved.push(settings),
          }),
      })

      app.mount(root)

      try {
        await nextTick()
        const toggle = find(
          root,
          (element) => element.props['aria-label'] === 'Codex 额度提醒',
        )!

        assert.equal(toggle.props['aria-checked'], true)

        const featuresPanel = find(
          root,
          (element) => element.props.class === 'settings-features',
        )!

        assert.equal(featuresPanel.style.display, 'none')

        const prompt = find(
          root,
          (element) => element.props['aria-label'] === '智能体提示词',
        )!

        ;(prompt.props.onInput as (event: unknown) => void)({
          detail: { value: '尚未保存的提示词' },
        })
        const features = find(
          root,
          (element) => element.props['aria-label'] === '功能',
        )!

        ;(features.props.onClick as () => void)()

        await nextTick()

        assert.notEqual(featuresPanel.style.display, 'none')

        assert.equal(toggle.props.disabled, false, '离线也可修改本地开关')

        ;(toggle.props.onClick as () => void)()

        await nextTick()

        assert.equal(preferences.codexUsageWarningEnabled, false)

        assert.equal(toggle.props['aria-checked'], false)

        assert.equal(prompt.props.value, '尚未保存的提示词')

        assert.deepEqual(saved, [])

        ;(toggle.props.onClick as () => void)()

        await nextTick()

        assert.equal(preferences.codexUsageWarningEnabled, true)
      } finally {
        app.unmount()
      }
    },
  )
}
