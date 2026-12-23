import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, h, nextTick, ref } from 'vue'
import type { RemoteUsage } from '../src/types/protocol'
import { useComposerInput } from '../src/composables/useComposerInput'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** Gather visible text from the real compiled cross-platform template.
 * @param element Rendered host node.
 */
function text(element: HostNode): string {
  return element.text + element.children.map(text).join(' ')
}

for (const platform of ['h5', 'app'] as const) {
  test(
    platform +
      ' Deep Code 显示实际余额、未知用量和两种币种价格，不显示百分比额度',
    async () => {
      const snapshot: RemoteUsage = {
        buckets: [],
        fetchedAt: 1,
        balances: [
          {
            currency: 'CNY',
            total: '2.3456',
            granted: '0.3456',
            toppedUp: '2',
          },
        ],
        billing: {
          scope: '本机统计',
          models: [
            {
              model: 'deepseek-flash',
              requests: 2,
              input: 100,
              output: 20,
              cacheHit: 50,
              cacheMiss: 50,
              reasoning: null,
              estimatedMin: 0.00005,
              estimatedMax: 0.0001,
            },
          ],
          pricing: {
            source: 'https://api-docs.deepseek.com/quick_start/pricing/',
            checkedAt: '2026-10-18',
            currency: 'CNY',
            rates: [
              {
                model: 'deepseek-flash',
                currency: 'CNY',
                cacheHit: [0.02, 0.04],
                cacheMiss: [1, 2],
                output: [4, 8],
              },
              {
                model: 'deepseek-flash',
                currency: 'USD',
                cacheHit: [0.003, 0.006],
                cacheMiss: [0.15, 0.3],
                output: [0.6, 1.2],
              },
            ],
            peakHours: '高低峰说明',
            tools: '工具费说明',
          },
          warnings: ['估算不等于账单'],
        },
      }
      const opened: string[] = []
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/usage/DeepCodeBillingPanel.vue',
          import.meta.url,
        ),
        {
          '@/services/resourceLinks': {
            openWebBrowser: (url: string) => opened.push(url),
          },
        },
        {},
        platform,
      )
      const compact = ref(false)
      const root = node('root')
      const app = renderer().createApp({
        render: () => h(component, { snapshot, compact: compact.value }),
      })

      app.mount(root)

      try {
        let content = text(root)

        for (const expected of [
          '2.3456',
          '0.3456',
          '未提供',
          'CNY',
          '¥0.000050',
        ]) {
          assert.ok(content.includes(expected), expected)
        }

        assert.equal(content.includes('%'), false)

        assert.equal(content.includes('USD'), false)

        assert.equal(content.includes('估算不等于账单'), false)
        const pricingToggle = find(
          root,
          (entry) =>
            entry.type === 'button' && text(entry).trim() === '参考单价',
        )!

        assert.equal(pricingToggle.props['aria-expanded'], false)

        const recharge = find(
          root,
          (entry) => entry.type === 'button' && text(entry).trim() === '去充值',
        )!

        ;(recharge.props.onClick as () => void)()

        assert.deepEqual(opened, ['https://platform.deepseek.com/usage'])

        ;(pricingToggle.props.onClick as () => void)()

        await nextTick()

        assert.equal(pricingToggle.props['aria-expanded'], true)

        ;(
          find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '统计说明',
          )!.props.onClick as () => void
        )()

        await nextTick()

        content = text(root)

        for (const expected of [
          'USD',
          '0.02',
          '0.003',
          '估算不等于账单',
          '高低峰说明',
          '工具费说明',
        ]) {
          assert.ok(content.includes(expected), expected)
        }

        const link = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '官方价格',
        )!

        ;(link.props.onClick as () => void)()

        assert.deepEqual(opened, [
          'https://platform.deepseek.com/usage',
          snapshot.billing!.pricing!.source,
        ])

        ;(pricingToggle.props.onClick as () => void)()

        await nextTick()

        assert.equal(text(root).includes('USD'), false)

        assert.ok(text(root).includes('¥0.000050'))

        compact.value = true

        await nextTick()

        assert.ok(text(root).includes('2.3456'))

        assert.equal(text(root).includes('参考单价'), false)

        assert.equal(text(root).includes('去充值'), false)

        assert.equal(text(root).includes('按量付费'), false)

        snapshot.billing = undefined

        compact.value = false

        await nextTick()

        assert.equal(text(root).includes('参考单价'), false)

        const rechargeWithoutBilling = find(
          root,
          (entry) => entry.type === 'button' && text(entry).trim() === '去充值',
        )!

        assert.ok(rechargeWithoutBilling)

        ;(rechargeWithoutBilling.props.onClick as () => void)()

        assert.equal(
          opened[opened.length - 1],
          'https://platform.deepseek.com/usage',
        )
      } finally {
        app.unmount()
      }
    },
  )

  test(
    platform +
      ' Deep Code 未输入 key 时大按钮打开获取链接，输入后验证保存，断线清除草稿',
    async () => {
      let refreshed = 0
      let submitted: unknown
      const opened: string[] = []
      const connected = ref(true)
      const busy = ref(false)
      const component = compileComponent(
        new URL(
          '../src/pages/workspace/components/chat/CliLoginPanel.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => null },
          '@/components/AppScrollView.vue': {
            setup:
              (
                _props: unknown,
                { slots }: { slots: { default: () => unknown } },
              ) =>
              () =>
                h('view', slots.default() as []),
          },
          '@/services/resourceLinks': {
            openWebBrowser: (url: string) => opened.push(url),
          },
          '@/services/transport': {
            transport: {
              request: async (action: string, payload: unknown) => {
                assert.equal(action, 'auth.configure')

                submitted = payload

                return { state: 'authenticated' }
              },
            },
          },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(component, {
            provider: 'deepseek',
            state: { state: 'required' },
            busy: busy.value,
            connected: connected.value,
            onRefresh: () => {
              refreshed++
            },
          }),
      })

      app.mount(root)

      try {
        assert.equal(text(root).includes('密钥仅保存在当前电脑'), false)

        assert.equal(text(root).includes('使用 DeepSeek API'), false)

        const input = find(
          root,
          (entry) => entry.props['aria-label'] === 'DeepSeek API Key',
        )!

        assert.ok(input.props.password || input.props.type === 'password')

        const refresh = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.props['aria-label'] === '重新检查',
        )!

        assert.ok(refresh)

        assert.equal(text(refresh).trim(), '')

        assert.equal(refresh.props['data-tooltip'], '重新检查')

        assert.ok(
          refresh.parent?.children.some((entry) =>
            find(entry, (candidate) => candidate === input),
          ),
        )

        ;(refresh.props.onClick as () => void)()

        assert.equal(refreshed, 1)

        busy.value = true

        await nextTick()

        assert.equal(refresh.props.disabled, true)

        assert.equal(refresh.props['aria-busy'], true)

        assert.equal(refresh.props['aria-label'], '检查中')

        assert.equal(input.props.disabled, true)

        busy.value = false

        await nextTick()

        assert.equal(refresh.props.disabled, false)

        const getKey = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '获取 API Key',
        )!

        assert.ok(String(getKey.props.class).includes('primary-button'))

        assert.equal(
          find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '验证并开始使用',
          ),
          undefined,
        )

        ;(getKey.props.onClick as () => void)()

        assert.deepEqual(opened, ['https://platform.deepseek.com/api_keys'])

        assert.equal(submitted, undefined)

        ;(input.props.onInput as (event: unknown) => void)({
          detail: { value: 'sk-fixture-only-key' },
        })

        await nextTick()

        // 输入 key 后大按钮切换为验证保存，获取链接降级为小链接保留。
        assert.ok(
          find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '获取 API Key',
          ),
        )

        const button = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '验证并开始使用',
        )!

        await (button.props.onClick as () => Promise<void>)()

        await nextTick()

        assert.equal(
          (submitted as { apiKey: string }).apiKey,
          'sk-fixture-only-key',
        )

        assert.equal(refreshed, 2)

        assert.equal(input.props.value, '')

        const restored = find(
          root,
          (entry) =>
            entry.type === 'button' && entry.text.trim() === '获取 API Key',
        )!

        assert.ok(String(restored.props.class).includes('primary-button'))

        ;(input.props.onInput as (event: unknown) => void)({
          detail: { value: 'sk-another-draft' },
        })

        connected.value = false

        await nextTick()

        assert.equal(input.props.value, '')

        assert.equal(refresh.props.disabled, true)

        assert.equal(
          find(
            root,
            (entry) =>
              entry.type === 'button' && entry.text.trim() === '开始登录',
          ),
          undefined,
        )
      } finally {
        app.unmount()
      }
    },
  )
}

test('Deep Code 输入菜单隐藏手动压缩和技能，Ctrl+Enter 在执行中追加队列而不发送引导', async () => {
  const scope = effectScope()
  const draft = ref('/compact')
  let sends = 0
  let steers = 0
  const input = scope.run(() =>
    useComposerInput({
      text: () => draft.value,
      history: () => [],
      skills: () => [],
      disabled: () => false,
      update: (value) => {
        draft.value = value
      },
      send: () => {
        sends++
      },
      busy: () => true,
      steer: () => {
        steers++
      },
      loadSkills: () => {
        throw new Error('unsupported')
      },
      canCompact: () => false,
      compactAvailable: () => false,
      skillsAvailable: () => false,
      canSteer: () => false,
      compact: () => {
        throw new Error('unsupported')
      },
    }),
  )!

  try {
    input.focus()

    await nextTick()

    assert.equal(input.menuVisible.value, false)

    assert.deepEqual(input.matches.value, [])

    input.onKeydown({
      key: 'Enter',
      ctrlKey: true,
      preventDefault: () => {},
    } as KeyboardEvent)

    assert.equal(sends, 1)

    assert.equal(steers, 0)
  } finally {
    scope.stop()
  }
})
