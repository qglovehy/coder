import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import type { CodexUsage } from '../src/codex/types'

/** 创建服务端额度快照，保留未被重置的一周窗口。
 * @param usedPercent 五小时窗口的已用百分比。
 * @param count 服务端返回的重置资格次数。
 */
function snapshot(usedPercent: number, count = 1): CodexUsage {
  return {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent, windowDurationMins: 300, resetsAt: 1800000000 },
      secondary: {
        usedPercent: 25,
        windowDurationMins: 10080,
        resetsAt: 1800500000,
      },
    },
    rateLimitResetCredits: { availableCount: count },
  }
}

test('重置后自动查询再次读到旧额度时重新确认，不回写旧百分比或重复消耗资格', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  const values = [snapshot(89), snapshot(0, 0), snapshot(89), snapshot(0, 0)]
  let consumes = 0

  context.mock.method(rpc, 'request', async (method: string) => {
    if (method === 'account/rateLimitResetCredit/consume') {
      consumes++

      return { outcome: 'reset' }
    }

    return values.shift()
  })

  await adapter.readUsage()
  const result = await adapter.consumeUsageReset('same-key')

  assert.equal(result.usage.buckets[0].primary?.usedPercent, 0)

  const refreshed = await adapter.readUsage()

  assert.equal(refreshed.buckets[0].primary?.usedPercent, 0)

  assert.equal(refreshed.buckets[0].secondary?.usedPercent, 25)

  assert.equal(refreshed.rateLimitResetCredits?.availableCount, 0)

  assert.equal(refreshed.unavailableReason, undefined)

  assert.equal(values.length, 0)

  assert.equal(consumes, 1)
})

test('重置前已经发出的查询晚到时重新读取，不能覆盖重置成功结果', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  let reads = 0
  let finishOld!: (usage: CodexUsage) => void

  context.mock.method(rpc, 'request', async (method: string) => {
    if (method === 'account/rateLimitResetCredit/consume') {
      return { outcome: 'reset' }
    }

    reads++

    if (reads === 2) {
      return new Promise<CodexUsage>((resolve) => {
        finishOld = resolve
      })
    }

    return reads === 1 ? snapshot(89) : snapshot(0, 0)
  })

  await adapter.readUsage()
  const pending = adapter.readUsage()

  await adapter.consumeUsageReset('key')

  finishOld(snapshot(89))

  assert.equal((await pending).buckets[0].primary?.usedPercent, 0)

  assert.equal(reads, 4)
})

test('重置后的旧额度通知也需重新确认，普通通知不丢失资格或其他桶', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  let reset = false

  context.mock.method(rpc, 'request', async (method: string) => {
    if (method === 'account/rateLimitResetCredit/consume') {
      reset = true

      return { outcome: 'reset' }
    }

    return reset ? snapshot(0, 0) : snapshot(89)
  })

  await adapter.readUsage()

  await adapter.consumeUsageReset('key')

  const stalePush = await adapter.updateUsage({
    rateLimits: snapshot(89).rateLimits,
  })

  assert.equal(stalePush.buckets[0].primary?.usedPercent, 0)

  assert.equal(stalePush.rateLimitResetCredits?.availableCount, 0)

  const extra = await adapter.updateUsage({
    rateLimits: { ...snapshot(10).rateLimits, limitId: 'reserve' },
  })

  assert.equal(extra.buckets.length, 2)

  assert.equal(extra.rateLimitResetCredits?.availableCount, 0)
})

test('旧额度一直未同步时有限重试并报告原因，保留最后确认的数据', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  const values = [snapshot(89), snapshot(0, 0)]
  let reads = 0

  context.mock.method(rpc, 'request', async (method: string) => {
    if (method === 'account/rateLimitResetCredit/consume') {
      return { outcome: 'reset' }
    }

    reads++

    return values.shift() || snapshot(89)
  })

  await adapter.readUsage()

  await adapter.consumeUsageReset('key')
  const usage = await adapter.readUsage()

  assert.equal(reads, 5)

  assert.equal(usage.buckets[0].primary?.usedPercent, 0)

  assert.equal(usage.rateLimitResetCredits?.availableCount, 0)

  assert.match(usage.unavailableReason || '', new RegExp('仍在同步'))
})

test('重置保护允许正常新消耗，保护期后也不阻止重新达到原用量', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  const values = [snapshot(89), snapshot(0, 0), snapshot(2, 0), snapshot(89, 0)]

  context.mock.method(rpc, 'request', async (method: string) =>
    method === 'account/rateLimitResetCredit/consume'
      ? { outcome: 'reset' }
      : values.shift(),
  )

  await adapter.readUsage()

  await adapter.consumeUsageReset('key')

  assert.equal((await adapter.readUsage()).buckets[0].primary?.usedPercent, 2)

  context.mock.timers.setTime(131000)

  assert.equal((await adapter.readUsage()).buckets[0].primary?.usedPercent, 89)

  assert.equal(values.length, 0)
})

test('推送在查询中到达时重新获取，不能用较晚接收的旧响应覆盖推送', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  let reads = 0
  let finishOld!: (usage: CodexUsage) => void

  context.mock.method(rpc, 'request', async () => {
    reads++

    if (reads === 1) {
      return new Promise<CodexUsage>((resolve) => {
        finishOld = resolve
      })
    }

    return snapshot(10)
  })

  const pending = adapter.readUsage()

  await adapter.updateUsage(snapshot(10))

  finishOld(snapshot(50))

  assert.equal((await pending).buckets[0].primary?.usedPercent, 10)

  assert.equal(reads, 2)
})

test('未成功重置时不阻止真实的额度增加，不根据重置结果伪造零用量', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  const values = [snapshot(89), snapshot(89), snapshot(91)]

  context.mock.method(rpc, 'request', async (method: string) =>
    method === 'account/rateLimitResetCredit/consume'
      ? { outcome: 'nothingToReset' }
      : values.shift(),
  )

  await adapter.readUsage()
  const result = await adapter.consumeUsageReset('key')

  assert.equal(result.usage.buckets[0].primary?.usedPercent, 89)

  assert.equal((await adapter.readUsage()).buckets[0].primary?.usedPercent, 91)
})

test('幂等重试保留原重置保护，新窗口即使用量相同也不误判为旧数据', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  const nextWindow = snapshot(89, 0)

  nextWindow.rateLimits!.primary!.resetsAt++

  const values = [
    snapshot(89),
    snapshot(0, 0),
    snapshot(89),
    snapshot(0, 0),
    nextWindow,
  ]
  let consumes = 0

  context.mock.method(rpc, 'request', async (method: string) => {
    if (method === 'account/rateLimitResetCredit/consume') {
      consumes++

      return { outcome: consumes === 1 ? 'reset' : 'alreadyRedeemed' }
    }

    return values.shift()
  })

  await adapter.readUsage()

  await adapter.consumeUsageReset('same-key')
  const repeated = await adapter.consumeUsageReset('same-key')

  assert.equal(repeated.outcome, 'alreadyRedeemed')

  assert.equal(repeated.usage.buckets[0].primary?.usedPercent, 0)

  assert.equal((await adapter.readUsage()).buckets[0].primary?.usedPercent, 89)

  assert.equal(values.length, 0)
})

test('切换账户清除旧额度、资格及重置保护，不影响新账户的真实用量', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  const values = [snapshot(89), snapshot(0, 0)]

  context.mock.method(rpc, 'request', async (method: string) =>
    method === 'account/rateLimitResetCredit/consume'
      ? { outcome: 'reset' }
      : values.shift(),
  )

  await adapter.readUsage()

  await adapter.consumeUsageReset('key')

  adapter.clearUsage()

  const usage = await adapter.updateUsage({
    rateLimits: snapshot(89).rateLimits,
  })

  assert.equal(usage.buckets[0].primary?.usedPercent, 89)

  assert.equal(usage.rateLimitResetCredits, undefined)
})

test('切换账户前发出的重置晚到时，不为新账户设置旧账户的重置保护', async (context) => {
  const rpc = new CodexRpcClient()
  const adapter = new CodexAdapter(rpc)
  let finishReset!: (result: { outcome: string }) => void
  let reads = 0

  context.mock.method(rpc, 'request', async (method: string) => {
    if (method === 'account/rateLimitResetCredit/consume') {
      return new Promise<{ outcome: string }>((resolve) => {
        finishReset = resolve
      })
    }

    reads++

    return reads === 1 ? snapshot(89) : snapshot(10, 5)
  })

  await adapter.readUsage()
  const pending = adapter.consumeUsageReset('old-account-key')

  adapter.clearUsage()

  await adapter.updateUsage(snapshot(10, 5))

  finishReset({ outcome: 'reset' })

  await pending

  const usage = await adapter.updateUsage(snapshot(89, 5))

  assert.equal(usage.buckets[0].primary?.usedPercent, 89)

  assert.equal(usage.rateLimitResetCredits?.availableCount, 5)
})
