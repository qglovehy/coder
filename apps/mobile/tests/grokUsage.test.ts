import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  compileComponent,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'
import { grokUsage } from '../../pc-agent/src/grok/GrokUsage'
import { usageRemainingPercent } from '../src/services/usageWindows'
import { cliRechargeUrl } from '../src/services/cliRecharge'
import { useUsageStore } from '../src/store/usage'
import { transport } from '../src/services/transport'
import type { RemoteUsage } from '../src/types/protocol'

/** 收集真实模板渲染的文字。
 * @param element 当前渲染节点。
 */
function text(element: HostNode): string {
  return element.text + element.children.map(text).join(' ')
}

for (const platform of ['h5', 'app'] as const) {
  test(platform + ' Grok 官方额度在共用面板显示剩余量及重置时间', () => {
    setActivePinia(createPinia())
    const panel = compileComponent(
      new URL(
        '../src/pages/workspace/components/usage/UsagePanel.vue',
        import.meta.url,
      ),
      {
        '@/components/AppIcon.vue': { render: () => null },
        '@/components/RefreshButton.vue': { render: () => null },
        '@/composables/useTheme': { useTheme: () => ({ name: ref('dark') }) },
      },
      {},
      platform,
    )
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(panel, {
          provider: 'grok',
          snapshot: grokUsage({
            config: {
              creditUsagePercent: 23.5,
              currentPeriod: {
                type: 'USAGE_PERIOD_TYPE_WEEKLY',
                end: '2026-11-10T00:00:00Z',
              },
            },
          }),
          loading: false,
          manuallyRefreshing: false,
          error: '',
        }),
    })

    app.mount(root)

    try {
      assert.match(text(root), new RegExp('Grok'))

      assert.match(text(root), new RegExp('77% 剩余'))

      assert.match(text(root), new RegExp('1 周'))

      assert.match(text(root), new RegExp('11\\/10 .*重置'))

      assert.doesNotMatch(
        text(root),
        new RegExp('暂无重置时间|正在获取额度|ACP 不提供'),
      )
    } finally {
      app.unmount()
    }
  })

  for (const compact of [false, true]) {
    test(
      platform + ' Grok 套餐升级、额度缺失及耗尽在面板同步：' + compact,
      async () => {
        setActivePinia(createPinia())
        const panel = compileComponent(
          new URL(
            '../src/pages/workspace/components/usage/UsagePanel.vue',
            import.meta.url,
          ),
          {
            '@/components/AppIcon.vue': { render: () => null },
            '@/components/RefreshButton.vue': { render: () => null },
            '@/composables/useTheme': {
              useTheme: () => ({ name: ref('dark') }),
            },
          },
          {},
          platform,
        )
        const snapshot = ref<RemoteUsage>(
          grokUsage({
            subscription_tier: 'Free',
            config: {
              currentPeriod: {
                type: 'USAGE_PERIOD_TYPE_WEEKLY',
                end: '2026-11-10T00:00:00Z',
              },
            },
          }),
        )
        const root = node('root')
        const app = renderer().createApp({
          render: () =>
            h(panel, {
              provider: 'grok',
              snapshot: snapshot.value,
              loading: false,
              manuallyRefreshing: false,
              error: '',
              compact,
            }),
        })

        app.mount(root)

        try {
          assert.match(text(root), new RegExp('Free'))

          assert.match(
            text(root),
            compact ? new RegExp('--') : new RegExp('用量未提供'),
          )

          assert.match(
            text(root),
            compact ? new RegExp('11月10日') : new RegExp('11\\/10 .*重置'),
          )

          assert.doesNotMatch(
            text(root),
            new RegExp('\\d+%|读取失败|正在获取额度|充值'),
          )

          // 以下为隔离的付费账单模拟，沿用官方 subscription_tier 字段。
          for (const percent of [23.5, 99.994, 100]) {
            snapshot.value = grokUsage({
              subscription_tier: 'Premium+',
              config: {
                creditUsagePercent: percent,
                currentPeriod: {
                  type: 'USAGE_PERIOD_TYPE_MONTHLY',
                  end: '2026-12-01T00:00:00Z',
                },
              },
            })

            await nextTick()

            assert.match(text(root), new RegExp('Premium\\+'))

            assert.doesNotMatch(text(root), new RegExp('Free|用量未提供|1 周'))

            assert.match(text(root), new RegExp('1 月'))

            assert.match(
              text(root),
              new RegExp((percent === 100 ? 0 : percent > 99 ? 1 : 77) + '%'),
            )

            assert.equal(
              cliRechargeUrl(snapshot.value, 'grok') !== '',
              percent === 100,
            )
          }

          snapshot.value = grokUsage({
            subscription_tier: 'SuperGrok Heavy',
            config: {
              currentPeriod: {
                type: 'USAGE_PERIOD_TYPE_WEEKLY',
                end: '2026-11-14T00:00:00Z',
              },
              prepaidBalance: { val: 0 },
              isUnifiedBillingUser: true,
            },
          })

          await nextTick()

          assert.match(text(root), new RegExp('SuperGrok Heavy'))

          assert.match(text(root), new RegExp('100%'))

          assert.doesNotMatch(
            text(root),
            new RegExp('Premium\\+|--|用量未提供|充值|读取失败'),
          )
        } finally {
          app.unmount()
        }
      },
    )
  }
}

test('Grok 顶栏和面板共用官方取整方式，真正耗尽前不显示零', () => {
  for (const [used, remaining] of [
    [0, 100],
    [23.5, 77],
    [99.994, 1],
    [100, 0],
    [120, 0],
  ]) {
    assert.equal(usageRemainingPercent(used, 'grok'), remaining)
  }

  assert.equal(usageRemainingPercent(23.456, 'codex'), 77)
})

test('Grok 缺少免费用量仍继续定时查询，付费额度到达后刷新且不保留旧套餐数据', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })

  setActivePinia(createPinia())
  const usage = useUsageStore()
  let billing: unknown = {
    subscription_tier: 'Free',
    config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY' } },
  }
  const request = context.mock.method(transport, 'request', async () =>
    grokUsage(billing),
  )

  await usage.refresh()

  assert.equal(usage.error, '')

  assert.equal(usage.autoPaused, false)

  assert.equal(usage.snapshot.windows, undefined)

  assert.equal(usage.snapshot.usagePeriod?.label, '1 周')

  billing = {
    subscription_tier: 'Premium+',
    config: {
      creditUsagePercent: 25,
      currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY' },
    },
  }

  context.mock.timers.setTime(105000)

  await usage.refresh()

  assert.equal(request.mock.callCount(), 2)

  assert.equal(usage.snapshot.planName, 'Premium+')

  assert.equal(usage.snapshot.windows?.[0].usedPercent, 25)

  usage.update(
    grokUsage({
      subscription_tier: 'Free',
      config: { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY' } },
    }),
  )

  assert.equal(usage.snapshot.planName, 'Free')

  assert.equal(usage.snapshot.windows, undefined)

  assert.equal(usage.snapshot.usagePeriod?.label, '1 周')

  assert.equal(cliRechargeUrl(usage.snapshot, 'grok'), '')

  usage.reset()

  assert.equal(usage.snapshot.planName, undefined)

  assert.equal(usage.snapshot.windows, undefined)
})
