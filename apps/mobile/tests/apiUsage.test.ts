import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, nextTick, ref } from 'vue'
import type { RemoteUsage } from '../src/types/protocol'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import { useUsageStore } from '../src/store/usage'
import { transport } from '../src/services/transport'
import { apiUsageRemaining } from '../src/services/usageWindows'

const initial: RemoteUsage = {
  buckets: [],
  fetchedAt: Date.now(),
  apiUsage: {
    unit: 'CNY',
    total: 10,
    used: 0.684852,
    remaining: 9.315148,
    unlimited: false,
    expiresAt: null,
  },
}

test('API 额度摘要显示 Key 剩余金额、原始额度单位及不限额状态', () => {
  assert.deepEqual(apiUsageRemaining(initial), {
    period: 'Key',
    label: '¥9.32',
  })

  assert.deepEqual(
    apiUsageRemaining({
      ...initial,
      apiUsage: {
        ...initial.apiUsage!,
        unit: 'quota',
        remaining: 4657574,
      },
    }),
    { period: 'Key', label: '4,657,574.00' },
  )

  assert.deepEqual(
    apiUsageRemaining({
      ...initial,
      apiUsage: { ...initial.apiUsage!, unlimited: true, remaining: null },
    }),
    { period: 'Key', label: '不限额' },
  )
})

/** 读取真实组件的跨平台渲染结果。
 * @param element 内存渲染器节点。
 */
function text(element: HostNode): string {
  return element.text + element.children.map(text).join(' ')
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' API 用量区分 Key 与账户、未知单位和无限额度，支持刷新及切回原生 CLI',
    async () => {
      setActivePinia(createPinia())
      const snapshot = ref<RemoteUsage>(initial)
      const provider = ref('api-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
      const compact = ref(false)
      const error = ref('')
      const localModel = ref(false)
      let refreshed = 0
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/usage/UsagePanel.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => null },
          '@/components/RefreshButton.vue': defineComponent({
            emits: ['refresh'],
            setup:
              (_props, { emit }) =>
              () =>
                h('button', { onClick: () => emit('refresh') }, '刷新额度'),
          }),
          '@/composables/useTheme': { useTheme: () => ({ name: ref('dark') }) },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            snapshot: snapshot.value,
            provider: provider.value,
            compact: compact.value,
            localModel: localModel.value,
            loading: false,
            manuallyRefreshing: false,
            error: error.value,
            onRefresh: () => refreshed++,
          }),
      })

      app.mount(root)

      try {
        assert.match(text(root), new RegExp('Key 用量与额度'))

        assert.match(text(root), new RegExp('Key 剩余额度.*¥9\\.32'))

        assert.match(text(root), new RegExp('Key 已用额度.*¥0\\.68'))

        assert.match(text(root), new RegExp('Key 总额度.*¥10'))

        assert.match(text(root), new RegExp('服务商未返回账户余额'))

        assert.doesNotMatch(
          text(root),
          new RegExp('5 小时|7 天|暂无额度数据|本机用量|参考费用|token'),
        )

        ;(find(root, 'button')?.props.onClick as () => void)()

        assert.equal(refreshed, 1)

        compact.value = true

        await nextTick()

        assert.match(text(root), new RegExp('Key 剩余额度.*¥9\\.32'))

        assert.doesNotMatch(
          text(root),
          new RegExp('Key 总额度|服务商未返回账户余额'),
        )

        snapshot.value = {
          ...initial,
          apiUsage: {
            ...initial.apiUsage!,
            unit: 'USD',
            remaining: null,
            total: null,
            unlimited: true,
            account: { remaining: 20, used: 3 },
          },
        }

        await nextTick()

        assert.match(text(root), new RegExp('账户余额.*\\$20\\.00'))

        assert.match(text(root), new RegExp('Key 剩余额度.*不限额'))

        assert.doesNotMatch(text(root), new RegExp('¥|Key 总额度'))

        compact.value = false

        snapshot.value = {
          ...initial,
          apiUsage: {
            ...initial.apiUsage!,
            unit: 'quota',
            remaining: 4657574,
            used: 342426,
            total: 5000000,
          },
        }

        await nextTick()

        assert.match(text(root), new RegExp('4,657,574'))

        assert.match(text(root), new RegExp('单位：服务商计费额度'))

        assert.doesNotMatch(text(root), new RegExp('¥|\\$|token'))

        snapshot.value = { buckets: [], fetchedAt: Date.now() }

        error.value = '服务商未提供 Key 用量查询接口'

        await nextTick()

        assert.match(text(root), new RegExp('服务商未提供'))

        assert.doesNotMatch(
          text(root),
          new RegExp('Key 剩余额度|4,657,574|暂无额度数据'),
        )

        localModel.value = true

        await nextTick()

        assert.match(text(root), new RegExp('本地模型额度.*不限额'))

        assert.equal(find(root, 'button'), undefined)

        assert.doesNotMatch(text(root), new RegExp('服务商|Key'))

        snapshot.value = { buckets: [], fetchedAt: 0 }

        compact.value = true

        await nextTick()

        assert.match(text(root), new RegExp('本地模型额度.*不限额'))

        assert.doesNotMatch(text(root), new RegExp('正在获取额度|Key'))

        snapshot.value = { buckets: [], fetchedAt: Date.now() }

        compact.value = false

        localModel.value = false

        provider.value = 'codex'

        error.value = ''

        await nextTick()

        assert.match(text(root), new RegExp('5 小时|7 天'))

        assert.doesNotMatch(
          text(root),
          new RegExp('Key 用量与额度|Key 剩余额度'),
        )
      } finally {
        app.unmount()
      }
    },
  )

  test(platform + ' 小额消耗不舍入成零，服务商零余额仍显示真实零', () => {
    const panel = compileComponent(
      new URL(
        '../src/pages/workspace/components/usage/ApiUsagePanel.vue',
        import.meta.url,
      ),
      {},
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(panel, {
          usage: { ...initial.apiUsage!, used: 0.00000001, remaining: 0 },
        }),
    })

    app.mount(root)

    try {
      assert.match(text(root), new RegExp('Key 剩余额度.*¥0'))

      assert.match(text(root), new RegExp('Key 已用额度.*< ¥0\\.000001'))
    } finally {
      app.unmount()
    }
  })

  test(
    platform + ' Sub2API 钱包不伪装为 Key 额度，套餐窗口在紧凑视图也可见',
    async () => {
      const usage = ref<NonNullable<RemoteUsage['apiUsage']>>({
        unit: 'USD',
        total: null,
        used: null,
        remaining: null,
        unlimited: true,
        expiresAt: null,
        account: { remaining: 0 },
      })
      const compact = ref(false)
      const panel = compileComponent(
        new URL(
          '../src/pages/workspace/components/usage/ApiUsagePanel.vue',
          import.meta.url,
        ),
        {},
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () => h(panel, { usage: usage.value, compact: compact.value }),
      })

      app.mount(root)

      try {
        assert.match(text(root), new RegExp('账户余额.*\\$0'))

        assert.match(text(root), new RegExp('Key 剩余额度.*不限额'))

        assert.doesNotMatch(
          text(root),
          new RegExp('Key 已用额度|账户累计消耗|Key 总额度'),
        )

        usage.value = {
          unit: 'USD',
          total: null,
          used: null,
          remaining: null,
          unlimited: false,
          expiresAt: null,
          windows: [
            { name: '日额度', used: 2, total: 5, remaining: 3, resetsAt: null },
          ],
        }

        compact.value = true

        await nextTick()

        assert.match(text(root), new RegExp('日额度.*\\$2.*\\$5'))

        assert.doesNotMatch(
          text(root),
          new RegExp('账户余额|Key 剩余额度|Key 已用额度|Key 总额度|不限额'),
        )
      } finally {
        app.unmount()
      }
    },
  )
}

test('切换 Key 后清除旧余额，旧请求迟到不覆盖新接入或原生 CLI', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()
  let finish!: (value: RemoteUsage) => void

  context.mock.method(
    transport,
    'request',
    () =>
      new Promise<RemoteUsage>((resolve) => {
        finish = resolve
      }),
  )

  usage.update(initial)
  const pending = usage.refresh()

  usage.reset()

  assert.equal(usage.snapshot.apiUsage, undefined)

  usage.update({
    ...initial,
    fetchedAt: initial.fetchedAt + 1,
    apiUsage: { ...initial.apiUsage!, remaining: 1 },
  })

  finish(initial)

  await pending

  assert.equal(usage.snapshot.apiUsage?.remaining, 1)

  usage.reset()

  usage.update({ buckets: [], fetchedAt: Date.now() })

  assert.equal(usage.snapshot.apiUsage, undefined)
})

test('旧电脑代理返回本地不限额时，额度状态保持成功', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()
  const legacy: RemoteUsage = {
    buckets: [],
    fetchedAt: Date.now(),
    unavailableReason: '本地模型不提供服务商额度',
    apiUsage: { ...initial.apiUsage!, unlimited: true, remaining: null },
  }

  context.mock.method(transport, 'request', async () => legacy)

  await usage.refresh(true)

  assert.equal(usage.snapshot.apiUsage?.unlimited, true)

  assert.equal(usage.error, '')

  assert.equal(usage.autoPaused, false)

  usage.update(legacy)

  assert.equal(usage.error, '')
})
