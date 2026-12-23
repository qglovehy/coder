import type { RemoteUsageResetCredits } from '../types/protocol'
import { availableResetCredits } from '@coder/protocol/usageResets'
import { formatClock } from './timeFormat'

/** 将有效期相同的可用资格合并为次数，保持最早到期的排在前面。
 * @param summary 服务返回的重置次数和明细。
 * @param now 当前 Unix 秒级时间。
 */
export function resetExpiryGroups(
  summary: RemoteUsageResetCredits | null | undefined,
  now = Date.now() / 1000,
) {
  const groups = new Map<
    number | null,
    { expiresAt: number | null; count: number }
  >()

  for (const credit of availableResetCredits(summary, now)) {
    const group = groups.get(credit.expiresAt)

    if (group) {
      group.count++
    } else {
      groups.set(credit.expiresAt, { expiresAt: credit.expiresAt, count: 1 })
    }
  }

  return [...groups.values()]
}

/** 显示资格的完整到期日期和设备本地时间，null 表示服务明确返回无到期限制。
 * @param expiresAt Unix 秒级有效期截止时间。
 */
export function formatResetExpiry(expiresAt: number | null): string {
  if (expiresAt === null) {
    return '无到期限制'
  }
  const date = new Date(expiresAt * 1000)

  if (!Number.isFinite(expiresAt) || Number.isNaN(date.getTime())) {
    return '有效期未提供'
  }

  return (
    '有效至 ' +
    date.getFullYear() +
    '/' +
    String(date.getMonth() + 1).padStart(2, '0') +
    '/' +
    String(date.getDate()).padStart(2, '0') +
    ' ' +
    formatClock(expiresAt * 1000)
  )
}
