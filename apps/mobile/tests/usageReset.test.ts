import assert from 'node:assert/strict'
import test from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useUsageStore } from '../src/store/usage'
import { transport } from '../src/services/transport'
import { h, nextTick, ref } from 'vue'
import {
  compileComponent,
  find,
  node,
  renderer,
} from './helpers/componentRenderer'
import type { RemoteUsage, RemoteUsageResetResult } from '../src/types/protocol'
import { availableResetCredits } from '@coder/protocol/usageResets'
import {
  resetExpiryGroups,
  formatResetExpiry,
} from '../src/services/usageResetCredits'

/** 创建服务返回的完整额度快照。
 * @param count 可用次数，null 表示服务未提供。
 * @param fetchedAt 额度读取时间。
 */
function snapshot(count: number | null, fetchedAt = 1): RemoteUsage {
  return {
    buckets: [],
    fetchedAt,
    rateLimitResetCredits: count === null ? null : { availableCount: count },
  }
}

test('首次额度查询获取重置次数，不执行重置；普通推送保留次数且更新读取不会被推送阻断', async (context) => {
  setActivePinia(createPinia())
  const store = useUsageStore()
  let finish!: (result: RemoteUsage) => void
  const request = context.mock.method(
    transport,
    'request',
    () =>
      new Promise<RemoteUsage>((resolve) => {
        finish = resolve
      }),
  )
  const pending = store.refresh()

  store.update({ buckets: [], fetchedAt: 2 })

  finish(snapshot(2, 3))

  await pending

  assert.equal(request.mock.calls[0].arguments[0], 'usage.read')

  assert.equal(request.mock.callCount(), 1)

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 2)

  store.update({ buckets: [], fetchedAt: 4 })

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 2)

  store.update(snapshot(0, 5))

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 0)

  store.update(snapshot(null, 6))

  assert.equal(store.snapshot.rateLimitResetCredits, null)
})

test('请求未确认时重试沿用同一标识，使用服务器额度结果且不在本地扣减次数', async (context) => {
  setActivePinia(createPinia())
  const store = useUsageStore()

  const expires = Date.now() / 1000 + 3600
  const original = snapshot(2)

  original.rateLimitResetCredits!.credits = [
    { id: 'later', expiresAt: expires + 3600 },
    { id: 'soon', expiresAt: expires },
  ]

  store.update(original)
  const request = context.mock.method(transport, 'request', async () => {
    throw new Error('连接中断')
  })

  assert.equal(await store.redeemReset(), null)

  assert.equal(store.resetPending, true)

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 2)
  const firstKey = (
    request.mock.calls[0].arguments[1] as { idempotencyKey: string }
  ).idempotencyKey

  assert.ok(firstKey)

  assert.equal(
    (request.mock.calls[0].arguments[1] as { creditId: string }).creditId,
    'soon',
  )

  store.update({
    ...snapshot(1),
    rateLimitResetCredits: {
      availableCount: 1,
      credits: [{ id: 'changed', expiresAt: expires - 100 }],
    },
  })

  request.mock.mockImplementation(async () => ({
    outcome: 'alreadyRedeemed',
    usage: snapshot(1, 2),
  }))

  assert.equal(await store.redeemReset(), 'alreadyRedeemed')

  assert.equal(
    (request.mock.calls[1].arguments[1] as { idempotencyKey: string })
      .idempotencyKey,
    firstKey,
  )

  assert.equal(
    (request.mock.calls[1].arguments[1] as { creditId: string }).creditId,
    'soon',
  )

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 1)

  assert.equal(store.resetPending, false)

  assert.equal(store.resetError, '')
})

test('重置中防止重复和刷新，切换电脑后旧响应不能修改新账户状态', async (context) => {
  setActivePinia(createPinia())
  const store = useUsageStore()

  store.update(snapshot(1))
  let finish!: (result: RemoteUsageResetResult) => void
  const request = context.mock.method(
    transport,
    'request',
    () =>
      new Promise<RemoteUsageResetResult>((resolve) => {
        finish = resolve
      }),
  )
  const pending = store.redeemReset()

  assert.equal(store.redeeming, true)

  assert.equal(await store.redeemReset(), null)

  await store.refresh()

  assert.equal(request.mock.callCount(), 1)

  store.reset()

  store.update(snapshot(3, 10))

  finish({ outcome: 'reset', usage: snapshot(0, 20) })

  assert.equal(await pending, null)

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 3)

  assert.equal(store.resetPending, false)

  assert.equal(store.redeeming, false)
})

test('次数未知或为零不执行重置，服务未重置时保留真实次数', async (context) => {
  setActivePinia(createPinia())
  const store = useUsageStore()
  const request = context.mock.method(transport, 'request', async () => ({
    outcome: 'nothingToReset',
    usage: snapshot(2, 2),
  }))

  assert.equal(await store.redeemReset(), null)

  store.update(snapshot(0))

  assert.equal(await store.redeemReset(), null)

  assert.equal(request.mock.callCount(), 0)

  store.update(snapshot(2))

  assert.equal(await store.redeemReset(), 'nothingToReset')

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 2)

  assert.equal(store.resetPending, false)

  request.mock.mockImplementation(async () => ({
    outcome: 'noCredit',
    usage: snapshot(0, 3),
  }))

  assert.equal(await store.redeemReset(), 'noCredit')

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 0)
})

test('额度面板隐藏未知和零次重置，有次数时展示，结果未确认时保留重试入口', async () => {
  const panel = compileComponent(
    new URL(
      '../src/pages/workspace/components/usage/UsagePanel.vue',
      import.meta.url,
    ),
    {
      '../../../../components/AppIcon.vue': { render: () => null },
      '../../../../components/RefreshButton.vue': { render: () => null },
      '../../../../composables/useTheme': {
        useTheme: () => ({ name: ref('dark') }),
      },
    },
  )
  const usage = ref(snapshot(null))
  const redeeming = ref(false)
  const loading = ref(false)
  const pending = ref(false)
  const compact = ref(false)
  let attempts = 0
  const root = node('root')
  const app = renderer().createApp({
    render: () =>
      h(panel, {
        snapshot: usage.value,
        loading: loading.value,
        manuallyRefreshing: false,
        error: '',
        redeeming: redeeming.value,
        resetPending: pending.value,
        compact: compact.value,
        onReset: () => attempts++,
      }),
  })

  app.mount(root)

  try {
    assert.equal(
      find(root, (item) => item.props.class === 'quota-reset-row'),
      undefined,
    )

    assert.equal(find(root, 'button'), undefined)

    usage.value = snapshot(0)

    await nextTick()

    assert.equal(
      find(root, (item) => item.props.class === 'quota-reset-row'),
      undefined,
    )

    assert.equal(find(root, 'button'), undefined)

    usage.value = snapshot(2)

    await nextTick()

    assert.equal(attempts, 0)

    assert.equal(find(root, 'button')?.props.disabled, false)

    const expiresAt = Math.floor(Date.now() / 1000) + 86400

    usage.value = {
      ...snapshot(4),
      rateLimitResetCredits: {
        availableCount: 4,
        credits: [
          { id: 'first', expiresAt },
          { id: 'second', expiresAt },
          { id: 'no-expiry', expiresAt: null },
        ],
      },
    }

    await nextTick()

    assert.ok(
      find(
        root,
        (item) => item.text === '2 次 · ' + formatResetExpiry(expiresAt),
      ),
    )

    assert.ok(find(root, (item) => item.text === '1 次 · 无到期限制'))

    assert.ok(
      find(root, (item) => item.text.trim() === '1 次 · 暂无可用有效期明细'),
    )

    assert.ok(find(root, (item) => item.text === '优先使用已知最早到期资格'))

    compact.value = true

    await nextTick()

    assert.equal(
      find(root, (item) => item.props.class === 'reset-expiries'),
      undefined,
    )

    assert.equal(
      find(root, (item) => item.props.class === 'quota-time'),
      undefined,
    )

    assert.ok(find(root, (item) => item.props.class === 'quota-reset-row'))

    const click = find(root, 'button')!.props.onClick as () => void

    click()

    assert.equal(attempts, 1)

    loading.value = true

    await nextTick()

    assert.equal(find(root, 'button')?.props.disabled, true)

    assert.equal(find(root, 'button')?.text, '使用重置')

    click()

    assert.equal(attempts, 1)

    loading.value = false

    redeeming.value = true

    await nextTick()

    assert.equal(find(root, 'button')?.props.disabled, true)

    click()

    assert.equal(attempts, 1)

    redeeming.value = false

    pending.value = true

    usage.value = snapshot(0)

    await nextTick()

    assert.equal(find(root, 'button')?.props.disabled, false)

    assert.equal(find(root, 'button')?.text, '重试确认')
  } finally {
    app.unmount()
  }
})

test('有效期明细按到期时间排序并汇总，过期不选，无到期限制最后使用，不覆盖服务总次数', () => {
  const credits = [
    { id: 'forever', expiresAt: null },
    { id: 'later', expiresAt: 300 },
    { id: 'expired', expiresAt: 100 },
    { id: 'soon', expiresAt: 200 },
    { id: 'same-expiry', expiresAt: 200 },
  ]
  const summary = { availableCount: 8, credits }

  assert.deepEqual(
    availableResetCredits(summary, 100).map((credit) => credit.id),
    ['soon', 'same-expiry', 'later', 'forever'],
  )

  assert.deepEqual(resetExpiryGroups(summary, 100), [
    { expiresAt: 200, count: 2 },
    { expiresAt: 300, count: 1 },
    { expiresAt: null, count: 1 },
  ])

  assert.equal(summary.availableCount, 8)

  assert.equal(summary.credits[0].id, 'forever')

  assert.deepEqual(
    availableResetCredits({ availableCount: 3, credits: null }, 100),
    [],
  )

  assert.equal(formatResetExpiry(null), '无到期限制')

  assert.equal(formatResetExpiry(NaN), '有效期未提供')
})
