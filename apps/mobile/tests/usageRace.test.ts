import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia, setActivePinia } from 'pinia'
import { useUsageStore } from '../src/store/usage'
import { transport } from '../src/services/transport'
import type { RemoteUsage } from '../src/types/protocol'

for (const pushedCredits of [false, true]) {
  test(`较新的额度推送不会丢弃读取结果中的重置次数，资格推送优先：${pushedCredits}`, async (context) => {
    setActivePinia(createPinia())
    const store = useUsageStore()
    let finish!: (value: RemoteUsage) => void

    store.update({
      fetchedAt: 1,
      buckets: [],
      rateLimitResetCredits: { availableCount: 3 },
    })

    context.mock.method(
      transport,
      'request',
      () =>
        new Promise<RemoteUsage>((resolve) => {
          finish = resolve
        }),
    )
    const pending = store.refresh()
    const bucket = {
      id: 'codex',
      name: 'Codex',
      primary: { usedPercent: 70 },
      secondary: null,
    }

    store.update({
      fetchedAt: 3,
      buckets: [bucket],
      ...(pushedCredits
        ? { rateLimitResetCredits: { availableCount: 0 } }
        : {}),
    })

    finish({
      fetchedAt: 2,
      buckets: [{ ...bucket, primary: { usedPercent: 30 } }],
      rateLimitResetCredits: { availableCount: 2 },
      unavailableReason: '旧快照不可用',
    })

    await pending

    assert.equal(
      store.snapshot.rateLimitResetCredits?.availableCount,
      pushedCredits ? 0 : 2,
    )

    assert.equal(store.snapshot.buckets[0].primary?.usedPercent, 70)

    assert.equal(store.snapshot.fetchedAt, 3)

    assert.equal(store.error, '')

    assert.equal(store.loading, false)
  })
}

test('额度读取期间的新推送优先，晚返回的旧请求和旧事件不能覆盖最新额度', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()
  let finish: (value: RemoteUsage) => void = () => {}

  context.mock.method(
    transport,
    'request',
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const pending = usage.refresh()

  usage.update({
    fetchedAt: 200,
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        primary: { usedPercent: 70 },
        secondary: null,
      },
    ],
  })

  finish({
    fetchedAt: 300,
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        primary: { usedPercent: 30 },
        secondary: null,
      },
    ],
  })

  await pending

  assert.equal(usage.snapshot.buckets[0].primary?.usedPercent, 70)

  assert.equal(usage.loading, false)

  usage.update({
    fetchedAt: 100,
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        primary: { usedPercent: 10 },
        secondary: null,
      },
    ],
  })

  assert.equal(usage.snapshot.buckets[0].primary?.usedPercent, 70)
})

test('旧额度请求失败不能把已经成功的新推送标记为不可用', async (context) => {
  setActivePinia(createPinia())
  const usage = useUsageStore()
  let fail: (error: Error) => void = () => {}

  context.mock.method(
    transport,
    'request',
    () =>
      new Promise((_resolve, reject) => {
        fail = reject
      }),
  )
  const pending = usage.refresh()

  usage.update({ fetchedAt: 200, buckets: [] })

  fail(new Error('旧请求断线'))

  await pending

  assert.equal(usage.error, '')

  assert.equal(usage.loading, false)
})

test('只保护读取期间已推送的额度桶，仍获取其他桶与重置资格，不覆盖新的资格推送', async (context) => {
  setActivePinia(createPinia())
  const store = useUsageStore()
  let finish!: (value: RemoteUsage) => void

  context.mock.method(
    transport,
    'request',
    () =>
      new Promise<RemoteUsage>((resolve) => {
        finish = resolve
      }),
  )
  const pending = store.refresh()

  store.update({
    fetchedAt: 2,
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        primary: { usedPercent: 70 },
        secondary: null,
      },
    ],
  })

  finish({
    fetchedAt: 3,
    buckets: [
      {
        id: 'codex',
        name: 'Codex',
        primary: { usedPercent: 30 },
        secondary: null,
      },
      {
        id: 'other',
        name: 'Other',
        primary: { usedPercent: 20 },
        secondary: null,
      },
    ],
    rateLimitResetCredits: { availableCount: 2 },
  })

  await pending

  assert.equal(
    store.snapshot.buckets.find((bucket) => bucket.id === 'codex')?.primary
      ?.usedPercent,
    70,
  )

  assert.equal(
    store.snapshot.buckets.find((bucket) => bucket.id === 'other')?.primary
      ?.usedPercent,
    20,
  )

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 2)
  const next = store.refresh()

  store.update({
    fetchedAt: 4,
    buckets: [],
    rateLimitResetCredits: { availableCount: 0 },
  })

  finish({
    fetchedAt: 5,
    buckets: [],
    rateLimitResetCredits: { availableCount: 2 },
  })

  await next

  assert.equal(store.snapshot.rateLimitResetCredits?.availableCount, 0)

  assert.equal(store.loading, false)
})
