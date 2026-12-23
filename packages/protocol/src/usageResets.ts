import type { RemoteUsageResetCredits } from './remote'

/** 返回未到期的重置资格，先使用最早到期的资格，无到期限制的排在最后。
 * @param summary 服务返回的次数和资格明细，明细可能缺失或不完整。
 * @param now 当前 Unix 秒级时间。
 */
export function availableResetCredits(
  summary: RemoteUsageResetCredits | null | undefined,
  now = Date.now() / 1000,
) {
  return (summary?.credits || [])
    .filter((credit) => credit.expiresAt === null || credit.expiresAt > now)
    .sort((left, right) =>
      left.expiresAt === right.expiresAt
        ? 0
        : left.expiresAt === null
          ? 1
          : right.expiresAt === null
            ? -1
            : left.expiresAt - right.expiresAt,
    )
    .slice(0, summary?.availableCount || 0)
}
