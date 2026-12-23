import assert from 'node:assert/strict'
import test from 'node:test'
import { GrokUsage, grokUsage } from '../src/grok/GrokUsage'

test('Grok 额度采用官方百分比和重置时间，保留未知周期和时间', () => {
  const snapshot = grokUsage(
    {
      config: {
        creditUsagePercent: 12.5,
        currentPeriod: {
          type: 'USAGE_PERIOD_TYPE_WEEKLY',
          end: '2026-11-10T00:00:00Z',
        },
        monthlyLimit: { val: 100 },
        used: { val: 99 },
      },
    },
    123,
  )

  assert.equal(snapshot.fetchedAt, 123)

  assert.deepEqual(snapshot.windows, [
    {
      id: 'grok-credits',
      label: '1 周',
      usedPercent: 12.5,
      windowDurationMins: 10080,
      resetsAt: 1794268800,
    },
  ])

  assert.equal(
    grokUsage({ config: { creditUsagePercent: 0 } }).windows?.[0].usedPercent,
    0,
  )
  const unknown = grokUsage({
    config: { creditUsagePercent: 99.99, currentPeriod: { end: 'bad date' } },
  }).windows![0]

  assert.equal(unknown.usedPercent, 99.99)

  assert.equal(unknown.resetsAt, null)

  assert.equal(unknown.windowDurationMins, null)
})

test('Grok 兼容旧版月额度及 proto3 零值，不把缺失、非法数据当作剩余百分百', () => {
  assert.equal(
    grokUsage({ config: { monthlyLimit: { val: '1000' }, used: {} } })
      .windows?.[0].usedPercent,
    0,
  )
  const legacy = grokUsage({
    config: {
      monthlyLimit: { val: 1000 },
      used: { val: 250 },
      billingPeriodEnd: '2026-11-10T00:00:00Z',
    },
  }).windows![0]

  assert.equal(legacy.usedPercent, 25)

  assert.equal(legacy.label, '1 月')

  for (const config of [
    null,
    {},
    { creditUsagePercent: '0' },
    { creditUsagePercent: -1 },
    { creditUsagePercent: Infinity },
    { monthlyLimit: {}, used: {} },
    { monthlyLimit: { val: 100 } },
  ]) {
    const snapshot = grokUsage({ config })

    assert.equal(snapshot.windows, undefined)

    assert.ok(snapshot.unavailableReason)
  }
})

test('Grok 额度失败不伪造成功，不复用上次账号数据', async () => {
  let calls = 0
  const usage = new GrokUsage(async () => {
    calls++

    if (calls === 1) {
      throw new Error('Authentication required')
    }

    return { config: calls === 2 ? { creditUsagePercent: 60 } : null }
  })

  await assert.rejects(usage.read(), new RegExp('Authentication required'))

  assert.equal((await usage.read()).windows?.[0].usedPercent, 60)

  assert.equal((await usage.read()).windows, undefined)
})

test('Grok 免费账号未提供用量时保留真实周期，不视为失败或剩余百分百', () => {
  // 来自本机 Free 账号的账单字段，不包含凭据或身份信息。
  const snapshot = grokUsage({
    subscription_tier: 'Free',
    config: {
      currentPeriod: {
        type: 'USAGE_PERIOD_TYPE_WEEKLY',
        start: '2026-11-01T00:00:00+00:00',
        end: '2026-11-08T00:00:00+00:00',
      },
      onDemandCap: { val: 0 },
      onDemandUsed: { val: 0 },
      prepaidBalance: { val: 0 },
      isUnifiedBillingUser: true,
    },
  })

  assert.equal(snapshot.planName, 'Free')

  assert.equal(snapshot.unavailableReason, undefined)

  assert.deepEqual(snapshot.usagePeriod, {
    label: '1 周',
    windowDurationMins: 10080,
    resetsAt: 1794096000,
  })

  // 旧版客户端不认识 usagePeriod，仍应得到缺失窗口，不能收到会被误算成零的 null 用量。
  assert.equal(snapshot.windows, undefined)
})

test('Grok 付费套餐按官方账单显示周/月额度，不根据套餐名称推算权益', () => {
  // 模拟官方账单结构，未使用真实付费账号。
  for (const planName of ['Plus', 'Premium+', 'SuperGrok', 'SuperGrok Heavy']) {
    for (const [type, label] of [
      ['USAGE_PERIOD_TYPE_WEEKLY', '1 周'],
      ['USAGE_PERIOD_TYPE_MONTHLY', '1 月'],
    ]) {
      for (const percent of [0, 23.5, 99.994, 100, 120]) {
        const snapshot = grokUsage({
          subscription_tier: planName,
          config: {
            creditUsagePercent: percent,
            currentPeriod: { type, end: '2026-11-10T00:00:00Z' },
          },
        })

        assert.equal(snapshot.planName, planName)

        assert.equal(snapshot.windows?.[0].label, label)

        assert.equal(snapshot.windows?.[0].usedPercent, Math.min(100, percent))

        assert.equal(snapshot.windows?.[0].resetsAt, 1794268800)

        assert.equal(snapshot.unavailableReason, undefined)
      }
    }

    const omitted = grokUsage({
      subscription_tier: planName,
      config: {
        currentPeriod: {
          type: 'USAGE_PERIOD_TYPE_WEEKLY',
          end: '2026-11-13T23:33:06.798+00:00',
        },
        prepaidBalance: { val: 0 },
        isUnifiedBillingUser: true,
      },
    })

    assert.equal(omitted.planName, planName)

    assert.equal(omitted.windows?.[0].usedPercent, 0)

    assert.equal(omitted.windows?.[0].label, '1 周')

    assert.equal(omitted.unavailableReason, undefined)
  }
})

test('Grok 付费账号兼容旧月额度和有效的旧重置时间，异常数据不伪造用量', () => {
  const legacy = grokUsage({
    subscription_tier: 'SuperGrok',
    config: {
      monthlyLimit: { val: '2000' },
      used: { val: '500' },
      currentPeriod: { end: 'invalid' },
      billingPeriodEnd: '2026-11-10T00:00:00Z',
    },
  })

  assert.equal(legacy.planName, 'SuperGrok')

  assert.equal(legacy.windows?.[0].usedPercent, 25)

  assert.equal(legacy.windows?.[0].label, '1 月')

  assert.equal(legacy.windows?.[0].resetsAt, 1794268800)

  for (const percent of [-1, Infinity, '25']) {
    const malformed = grokUsage({
      subscription_tier: 'SuperGrok',
      config: {
        creditUsagePercent: percent,
        currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY' },
      },
    })

    assert.equal(malformed.planName, 'SuperGrok')

    assert.equal(malformed.windows, undefined)

    assert.ok(malformed.unavailableReason)
  }
})
