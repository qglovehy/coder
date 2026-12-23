import type { RemoteUsage } from '@coder/protocol/remote'
import { acpObject } from '../acp/AcpProcess'

/** 将官方账单扩展转换为共用额度窗口。付费套餐省略的 0% 视为满额，其余缺失字段不视为零。
 * @param value x.ai/billing 返回的账号账单。
 * @param fetchedAt 读取完成时间，单位毫秒。
 */
export function grokUsage(value: unknown, fetchedAt = Date.now()): RemoteUsage {
  const billing = acpObject(value)
  const config = acpObject(billing.config)
  const period = acpObject(config.currentPeriod)
  const planName =
    typeof billing.subscription_tier === 'string'
      ? billing.subscription_tier.trim()
      : ''
  const account = planName ? { planName } : {}
  const type = typeof period.type === 'string' ? period.type : ''
  const reset = resetTime(period.end) ?? resetTime(config.billingPeriodEnd)
  const hasPeriod = Boolean(type || reset !== null)
  let percent = config.creditUsagePercent

  if (percent === undefined || percent === null) {
    const limit = cents(config.monthlyLimit)
    const used = cents(config.used)

    if (limit !== undefined && limit > 0 && used !== undefined && used >= 0) {
      percent = (used * 100) / limit
    } else if (omittedPaidUsage(planName, hasPeriod)) {
      percent = 0
    }
  }

  const missingPercent = percent === undefined || percent === null
  const partial =
    missingPercent &&
    Object.keys(config).length > 0 &&
    (hasPeriod || Boolean(planName))
  const weekly = type === 'USAGE_PERIOD_TYPE_WEEKLY'
  const monthly =
    type === 'USAGE_PERIOD_TYPE_MONTHLY' ||
    (!type && (cents(config.monthlyLimit) ?? 0) > 0)
  const usagePeriod = {
    label: weekly ? '1 周' : monthly ? '1 月' : '额度',
    windowDurationMins: weekly ? 10080 : null,
    resetsAt: reset,
  }

  if (partial) {
    return { buckets: [], ...account, usagePeriod, fetchedAt }
  }

  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) {
    return {
      buckets: [],
      ...account,
      fetchedAt,
      unavailableReason: 'Grok 账号未返回可用额度',
    }
  }

  return {
    buckets: [],
    ...account,
    windows: [
      {
        id: 'grok-credits',
        ...usagePeriod,
        usedPercent: Math.min(100, percent),
      },
    ],
    fetchedAt,
  }
}

/** 付费套餐的 proto3 会省略 0% 用量。免费账号没有这条字段，不能当成满额。
 * @param planName 官方套餐名。
 * @param hasPeriod 账单是否带有可用周期。
 */
function omittedPaidUsage(planName: string, hasPeriod: boolean) {
  return hasPeriod && planName.length > 0 && planName.toLowerCase() !== 'free'
}

/** 读取官方周期结束时间，非法值保持未知以便回退旧字段。
 * @param value 账单返回的 RFC 3339 时间。
 */
function resetTime(value: unknown) {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN

  return Number.isFinite(timestamp) ? timestamp / 1000 : null
}

/** 读取官方 Cent 值，兼容 proto3 省略的零值及整数字符串。
 * @param value 官方金额对象，缺失对象保持未知。
 */
function cents(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const raw = acpObject(value).val === undefined ? 0 : acpObject(value).val
  const amount =
    typeof raw === 'string' && new RegExp('^-?\\d+$').test(raw)
      ? Number(raw)
      : raw

  return typeof amount === 'number' && Number.isSafeInteger(amount)
    ? amount
    : undefined
}

/** 复用官方 CLI 的授权和账单查询，合并并发读取，不缓存跨账号数据。 */
export class GrokUsage {
  private pending?: Promise<RemoteUsage>
  private closed = false

  /** 注入运行时的已隔离账号连接。
   * @param request 执行官方只读账单扩展。
   */
  constructor(private request: () => Promise<unknown>) {}

  /** 查询当前账号的真实额度，失败后允许重新读取。 */
  read(): Promise<RemoteUsage> {
    if (this.closed) {
      return Promise.reject(new Error('Grok 额度服务已关闭'))
    }

    this.pending ||= this.request()
      .then((value) => grokUsage(value))
      .catch((cause: unknown) => {
        if (
          cause instanceof Error &&
          new RegExp('method not found|not supported', 'i').test(cause.message)
        ) {
          throw new Error('当前 Grok 版本不支持额度查询，请更新 Grok 后重试', {
            cause,
          })
        }

        throw cause
      })
      .finally(() => {
        this.pending = undefined
      })

    return this.pending
  }

  /** 停止接受新请求，已有连接由 ACP 运行时关闭。 */
  close() {
    this.closed = true
  }
}
