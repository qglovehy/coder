import assert from 'node:assert/strict'
import test from 'node:test'
import { h, nextTick, reactive, ref } from 'vue'
import type { RemoteUsage } from '../src/types/protocol'
import type { CliProvider } from '../src/services/cliProfiles'
import { cliRechargeUrl } from '../src/services/cliRecharge'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'

/** 创建服务返回的真实金额快照。
 * @param total 账户可用余额，保留服务返回的精度。
 */
function balance(total: string): RemoteUsage {
  return {
    buckets: [],
    fetchedAt: 1,
    balances: [{ currency: 'CNY', total, granted: '0', toppedUp: total }],
  }
}

test('只有明确零余额显示充值，空数据、无效金额和有余额的币种不误判', () => {
  for (const total of ['0', '0.00', ' 0.0000 ', '-0.00']) {
    assert.equal(
      cliRechargeUrl(balance(total), 'deepseek'),
      'https://platform.deepseek.com/usage',
    )
  }

  for (const total of ['', ' ', '--', 'NaN', 'Infinity', '0.00001', '2.00']) {
    assert.equal(cliRechargeUrl(balance(total), 'deepseek'), '')
  }

  assert.equal(cliRechargeUrl({ buckets: [], fetchedAt: 1 }, 'deepseek'), '')
  const snapshot = balance('0.00')

  snapshot.balances!.push({
    currency: 'USD',
    total: '1',
    granted: '0',
    toppedUp: '1',
  })

  assert.equal(cliRechargeUrl(snapshot, 'deepseek'), '')

  assert.equal(
    cliRechargeUrl(balance('0.00'), 'api-0123456789abcdef0123456789abcdef'),
    '',
  )
})

test('各 CLI 额度耗尽链接到各自官网，三份 Codex 账号共用官方入口，未知额度不当成零', () => {
  const urls = {
    codex: 'https://chatgpt.com/codex/settings/usage',
    codex2: 'https://chatgpt.com/codex/settings/usage',
    codex3: 'https://chatgpt.com/codex/settings/usage',
    deepseek: 'https://platform.deepseek.com/usage',
  }

  for (const [provider, url] of Object.entries(urls)) {
    assert.equal(cliRechargeUrl(balance('0.00'), provider as CliProvider), url)
  }
  const snapshot: RemoteUsage = {
    buckets: [],
    fetchedAt: 1,
    windows: [
      {
        id: 'weekly',
        label: '1 周',
        usedPercent: 100,
        windowDurationMins: 10080,
        resetsAt: null,
      },
    ],
  }

  assert.equal(cliRechargeUrl(snapshot, 'deepseek'), urls.deepseek)

  for (const usedPercent of [0, 99.6, NaN, Infinity]) {
    snapshot.windows![0].usedPercent = usedPercent

    assert.equal(cliRechargeUrl(snapshot, 'deepseek'), '')
  }

  snapshot.buckets = [
    {
      id: 'codex',
      name: 'Codex',
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: null },
      secondary: null,
    },
  ]

  assert.equal(cliRechargeUrl(snapshot, 'codex2'), urls.codex2)
})

for (const platform of ['h5', 'app'] as const) {
  test(`${platform} 额度区零余额展示重置样式的充值按钮，点击官网并随余额及接入切换更新`, async () => {
    const opened: string[] = []
    const links = { openWebBrowser: (url: string) => opened.push(url) }
    const billing = compileComponent(
      new URL(
        '../src/pages/workspace/components/usage/DeepCodeBillingPanel.vue',
        import.meta.url,
      ),
      { '@/services/resourceLinks': links },
      {},
      platform,
    )
    const component = compileComponent(
      new URL(
        '../src/pages/workspace/components/usage/UsagePanel.vue',
        import.meta.url,
      ),
      {
        '@/services/resourceLinks': links,
        '@/components/AppIcon.vue': { render: () => null },
        '@/components/RefreshButton.vue': { render: () => null },
        '@/composables/useTheme': { useTheme: () => ({ name: ref('dark') }) },
        './DeepCodeBillingPanel.vue': billing,
        './ApiUsagePanel.vue': { render: () => null },
      },
      {},
      platform,
    )
    const state = reactive({
      snapshot: balance('0.00'),
      provider: 'deepseek' as CliProvider,
      compact: true,
    })
    const root = node('root')
    const app = renderer().createApp({
      render: () =>
        h(component, {
          ...state,
          loading: false,
          manuallyRefreshing: false,
          error: '',
        }),
    })

    app.mount(root)

    /** 查找当前接入的充值操作。 */
    function recharge() {
      return find(
        root,
        (entry) => entry.type === 'button' && entry.text.trim() === '充值',
      )
    }

    assert.equal(recharge()?.props.class, 'quota-reset-button')

    ;(recharge()!.props.onClick as () => void)()

    assert.deepEqual(opened, ['https://platform.deepseek.com/usage'])

    state.snapshot = balance('1.00')

    await nextTick()

    assert.equal(recharge(), undefined)

    state.snapshot = balance('0.00')

    state.compact = false

    await nextTick()

    assert.ok(recharge())

    state.snapshot = {
      ...balance('0.00'),
      rateLimitResetCredits: { availableCount: 1 },
    }

    await nextTick()

    assert.deepEqual(
      recharge()
        ?.parent?.children.filter((entry) => entry.type === 'button')
        .map((entry) => entry.text.trim()),
      ['充值', '使用重置'],
    )

    assert.equal(
      find(
        root,
        (entry) => entry.type === 'button' && entry.text.trim() === '去充值',
      ),
      undefined,
    )

    state.provider = 'api-0123456789abcdef0123456789abcdef'

    await nextTick()

    assert.equal(recharge(), undefined)

    state.provider = 'deepseek'

    state.snapshot = { buckets: [], fetchedAt: 1 }

    await nextTick()

    assert.equal(recharge(), undefined)

    app.unmount()
  })
}
