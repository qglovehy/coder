import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { compileStyle, parse } from '@vue/compiler-sfc'
import { h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useUsageStore } from '../src/store/usage'
import { transport } from '../src/services/transport'
import type { RemoteUsage } from '../src/types/protocol'
import type { CliProvider } from '../src/services/cliProfiles'
import { usageWindows } from '../src/services/usageWindows'
import {
  compileComponent,
  find,
  node,
  renderer,
  type HostNode,
} from './helpers/componentRenderer'

/** 汇总真实模板渲染的文字。
 * @param element 内存渲染器节点。
 */
function text(element: HostNode): string {
  return element.text + element.children.map(text).join(' ')
}

/** 创建具有真实窗口与重置时间的额度快照。
 * @param usedPercent 五小时窗口的已用比例。
 * @param fetchedAt 快照的读取时间。
 */
function snapshot(usedPercent: number, fetchedAt: number): RemoteUsage {
  return {
    fetchedAt,
    rateLimitResetCredits: { availableCount: 1 },
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        primary: { usedPercent, windowDurationMins: 300, resetsAt: 1792996920 },
        secondary: {
          usedPercent: 15,
          windowDurationMins: 10080,
          resetsAt: 1793548800,
        },
      },
    ],
  }
}

test('Codex2 使用当前账号额度中的五小时与七天窗口', () => {
  const primary = usageWindows(snapshot(70, 1), 'codex')
  const secondary = usageWindows(snapshot(20, 2), 'codex2')

  assert.deepEqual(
    secondary.map((entry) => entry.label),
    ['5 小时', '7 天'],
  )

  assert.equal(secondary[0].window?.usedPercent, 20)

  assert.equal(primary[0].window?.usedPercent, 70)
})

test('侧栏加载区按可用高度分配空间，不被弹层的八十像素最小高度撑出滚动条', () => {
  const path = new URL(
    '../src/pages/workspace/components/usage/UsagePanel.vue',
    import.meta.url,
  )
  const { descriptor } = parse(readFileSync(path, 'utf8'))
  const style = compileStyle({
    id: 'usage-loading-height',
    filename: path.pathname,
    source: descriptor.styles[0].content,
    preprocessLang: 'scss',
  })

  assert.deepEqual(style.errors, [])
  const rules = new Map<string, Map<string, string>>()

  style.rawResult!.root.walkRules((rule) => {
    const values = new Map<string, string>()

    rule.walkDecls((declaration) => {
      values.set(declaration.prop, declaration.value)
    })

    rules.set(rule.selector, values)
  })

  assert.equal(
    rules.get('.usage-compact.usage-fetching')?.get('height'),
    '100%',
  )

  assert.equal(
    rules
      .get('.usage-compact.usage-fetching .quota-fetching')
      ?.get('min-height'),
    '0',
  )

  assert.equal(
    rules.get('.usage-compact.usage-fetching .quota-fetching')?.get('flex'),
    '1',
  )

  assert.equal(
    rules.get('.quota-fetching')?.get('min-height'),
    '80px',
    '完整弹层仍保留居中加载空间',
  )
})

for (const platform of ['h5', 'app'] as const) {
  for (const compact of [false, true]) {
    test(`${platform} ${compact ? '侧栏' : '弹层'}首次和手动读取提示进度，后续自动读取静默，成功更新失败反馈`, async (context) => {
      setActivePinia(createPinia())
      const store = useUsageStore()
      const manual = ref(false)
      const provider = ref<CliProvider>('codex')
      let resolve!: (usage: RemoteUsage) => void
      let reject!: (cause: Error) => void

      context.mock.method(
        transport,
        'request',
        () =>
          new Promise<RemoteUsage>((done, fail) => {
            resolve = done

            reject = fail
          }),
      )
      const refreshButton = compileComponent(
        new URL('../src/components/RefreshButton.vue', import.meta.url),
        {
          './AppIcon.vue': { render: () => null },
        },
        {},
        platform,
      )
      const panel = compileComponent(
        new URL(
          '../src/pages/workspace/components/usage/UsagePanel.vue',
          import.meta.url,
        ),
        {
          '@/components/AppIcon.vue': { render: () => null },
          '@/components/RefreshButton.vue': refreshButton,
          '@/composables/useTheme': { useTheme: () => ({ name: ref('dark') }) },
        },
        {},
        platform,
      )
      const root = node('root')
      const app = renderer().createApp({
        render: () =>
          h(panel, {
            provider: provider.value,
            compact,
            snapshot: store.snapshot,
            loading: store.loading,
            manuallyRefreshing: manual.value,
            error: store.error,
          }),
      })

      app.mount(root)

      try {
        assert.equal(
          find(root, (item) => item.props.class === 'quota-row'),
          undefined,
          '首次自动查询尚未发起也不显示空额度行',
        )

        assert.doesNotMatch(
          text(root),
          new RegExp('--|暂无|读取中|正在读取|5 小时|1 周|7 天'),
        )

        assert.match(text(root), new RegExp('正在获取额度'))

        assert.ok(
          find(root, (item) =>
            String(item.props.class).includes('usage-fetching'),
          ),
        )

        const first = store.refresh()

        await nextTick()

        assert.equal(store.loading, true)

        assert.match(text(root), new RegExp('正在获取额度'))

        assert.doesNotMatch(
          text(root),
          new RegExp('--|暂无|读取中|正在读取|读取失败|5 小时|1 周|7 天'),
        )

        assert.equal(
          find(root, (item) => item.props.class === 'quota-row'),
          undefined,
        )

        assert.equal(find(root, 'button')!.props['aria-busy'], true)

        assert.ok(find(root, (item) => item.props.class === 'quota-spinner'))

        provider.value = 'grok'

        await nextTick()

        assert.doesNotMatch(
          text(root),
          new RegExp('暂无额度数据|读取中|正在读取'),
        )

        assert.match(text(root), new RegExp('正在获取额度'))

        provider.value = 'codex'

        reject(new Error('网络连接失败'))

        await first

        await nextTick()

        assert.match(text(root), new RegExp('读取失败'))

        assert.match(text(root), new RegExp('网络连接失败'))

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        const retry = store.refresh(true)

        await nextTick()

        assert.match(text(root), new RegExp('读取失败'))

        assert.doesNotMatch(text(root), new RegExp('读取中|正在读取'))

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        resolve(snapshot(89, 1))

        await retry

        await nextTick()

        assert.match(text(root), new RegExp('11%'))

        assert.match(text(root), new RegExp('85%'))

        assert.equal(
          find(root, (item) =>
            String(item.props.class).includes('usage-fetching'),
          ),
          undefined,
        )

        assert.match(text(root), new RegExp('可用重置'))

        assert.doesNotMatch(
          text(root),
          new RegExp('读取失败|网络连接失败|读取中|正在读取'),
        )

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        manual.value = true
        const manualRefresh = store.refresh(true)

        await nextTick()

        assert.match(text(root), new RegExp('正在获取额度'))

        assert.ok(find(root, (item) => item.props.class === 'quota-spinner'))

        assert.doesNotMatch(text(root), new RegExp('11%|85%|更新于|可用重置'))

        assert.equal(
          find(root, (item) => item.props.class === 'quota-row'),
          undefined,
          '手动获取完成前不渲染旧额度 DOM',
        )

        assert.equal(
          find(root, (item) => item.props.class === 'quota-reset-row'),
          undefined,
        )

        resolve(snapshot(89, 2))

        await manualRefresh

        manual.value = false

        await nextTick()

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        assert.match(text(root), new RegExp('11%'))

        manual.value = true
        const failedManualRefresh = store.refresh(true)

        await nextTick()

        assert.doesNotMatch(text(root), new RegExp('11%|85%'))

        reject(new Error('手动获取失败'))

        await failedManualRefresh

        manual.value = false

        await nextTick()

        assert.match(text(root), new RegExp('11%'))

        assert.match(text(root), new RegExp('手动获取失败'))

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        const refresh = store.refresh(true)

        await nextTick()

        assert.match(text(root), new RegExp('11%'))

        assert.doesNotMatch(text(root), new RegExp('读取中|正在读取'))

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        assert.equal(
          find(root, (item) => item.props.class === 'quota-spinner'),
          undefined,
        )

        assert.equal(find(root, 'button')!.props['aria-busy'], false)

        reject(new Error('刷新失败'))

        await refresh

        await nextTick()

        assert.match(text(root), new RegExp('11%'))

        assert.match(text(root), new RegExp('刷新失败'))

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        store.update(snapshot(45, 2))

        await nextTick()

        assert.match(text(root), new RegExp('55%'))

        assert.doesNotMatch(
          text(root),
          new RegExp('刷新失败|读取失败|读取中|正在读取'),
        )

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))

        store.reset()

        await nextTick()

        assert.doesNotMatch(
          text(root),
          new RegExp('--|暂无|读取中|正在读取|5 小时|1 周|7 天'),
          '切换接入或重置后不闪回空状态',
        )

        assert.match(
          text(root),
          new RegExp('正在获取额度'),
          '更换接入后重新提示首次读取',
        )

        manual.value = true
        const requested = store.refresh(true)

        await nextTick()

        assert.match(text(root), new RegExp('正在获取额度'))

        assert.doesNotMatch(text(root), new RegExp('--|暂无|读取中'))

        assert.equal(find(root, 'button')!.props['aria-busy'], true)

        resolve(snapshot(20, 3))

        await requested

        manual.value = false

        await nextTick()

        assert.match(text(root), new RegExp('80%'))

        assert.doesNotMatch(text(root), new RegExp('读取中|正在读取|读取失败'))

        assert.doesNotMatch(text(root), new RegExp('正在获取额度'))
      } finally {
        app.unmount()
      }
    })
  }
}
