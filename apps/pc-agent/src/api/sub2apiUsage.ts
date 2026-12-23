import type { RemoteUsage } from '@coder/protocol/remote'

type ApiUsage = NonNullable<RemoteUsage['apiUsage']>

/** 读取 JSON 对象，不将数组或空值当作额度数据。
 * @param value 服务商响应中的未知字段。
 */
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** 验证美元金额，允许服务商返回负剩余额度。
 * @param value 服务商原始金额。
 */
function money(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 将服务商 ISO 日期转为前端使用的秒级时间戳。
 * @param value 可省略的 ISO 日期。
 */
function timestamp(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return null
  }
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error('服务商未返回可识别的 Key 用量数据')
  }

  return Math.floor(parsed / 1000)
}

/** 解析 Sub2API 的 Key 额度、账户钱包和套餐窗口，金额单位由其接口定义为 USD。
 * @param value /v1/usage 返回的 JSON 对象。
 */
export function parseSub2ApiUsage(value: unknown): ApiUsage {
  const data = record(value)
  const quota = record(data.quota)
  const subscription = record(data.subscription)
  const totalUsage = record(record(data.usage).total)
  const windows: NonNullable<ApiUsage['windows']> = []
  const invalid = '服务商未返回可识别的 Key 用量数据'

  if (
    !['quota_limited', 'unlimited', 'balance', 'subscription'].includes(
      String(data.mode),
    )
  ) {
    throw new Error(invalid)
  }

  if (data.rate_limits != null && !Array.isArray(data.rate_limits)) {
    throw new Error(invalid)
  }

  for (const entry of (data.rate_limits as unknown[] | undefined) || []) {
    const limit = record(entry)
    const name = {
      '5h': 'Key 5 小时额度',
      '1d': 'Key 日额度',
      '7d': 'Key 7 天额度',
    }[String(limit.window) as '5h' | '1d' | '7d']

    if (
      typeof name !== 'string' ||
      !money(limit.limit) ||
      limit.limit <= 0 ||
      !money(limit.used) ||
      limit.used < 0
    ) {
      throw new Error(invalid)
    }

    windows.push({
      name,
      used: limit.used,
      total: limit.limit,
      remaining: limit.limit - limit.used,
      resetsAt: timestamp(limit.reset_at),
    })
  }

  for (const [period, name] of [
    ['daily', '套餐日额度'],
    ['weekly', '套餐周额度'],
    ['monthly', '套餐月额度'],
  ]) {
    const limit = subscription[period + '_limit_usd']
    const used = subscription[period + '_usage_usd']

    if (limit === undefined || limit === null || limit === 0) {
      continue
    }

    if (!money(limit) || limit < 0 || !money(used) || used < 0) {
      throw new Error(invalid)
    }

    windows.push({
      name,
      used,
      total: limit,
      remaining: limit - used,
      resetsAt: null,
    })
  }
  const limited = data.mode === 'quota_limited'

  if (
    limited &&
    (!money(quota.limit) ||
      quota.limit <= 0 ||
      !money(quota.used) ||
      quota.used < 0 ||
      !money(quota.remaining))
  ) {
    throw new Error(invalid)
  }

  if (
    data.balance !== undefined &&
    data.balance !== null &&
    !money(data.balance)
  ) {
    throw new Error(invalid)
  }

  if (
    totalUsage.actual_cost !== undefined &&
    (!money(totalUsage.actual_cost) || totalUsage.actual_cost < 0)
  ) {
    throw new Error(invalid)
  }

  if (
    !limited &&
    !money(data.balance) &&
    !windows.length &&
    !money(totalUsage.actual_cost)
  ) {
    throw new Error(invalid)
  }

  return {
    unit: 'USD',
    total: limited ? (quota.limit as number) : null,
    used: limited
      ? (quota.used as number)
      : money(totalUsage.actual_cost)
        ? totalUsage.actual_cost
        : null,
    remaining: limited ? (quota.remaining as number) : null,
    unlimited: data.mode === 'unlimited',
    expiresAt: timestamp(data.expires_at ?? subscription.expires_at),
    ...(money(data.balance) ? { account: { remaining: data.balance } } : {}),
    ...(windows.length ? { windows } : {}),
  }
}
