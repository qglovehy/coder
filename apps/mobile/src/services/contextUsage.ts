import type { RemoteContextUsage } from '@/types/protocol'
import { formatTokens } from '@/utils/format'

/** 将当前会话提供的 token 统计转换为用量和提示。
 * @param usage 当前会话的上下文统计。
 */
export function describeContextUsage(usage: RemoteContextUsage | null) {
  const usedTokens =
    usage && Number.isFinite(usage.usedTokens) && usage.usedTokens >= 0
      ? usage.usedTokens
      : null
  const contextWindow =
    typeof usage?.contextWindow === 'number' &&
    Number.isFinite(usage.contextWindow) &&
    usage.contextWindow > 0
      ? usage.contextWindow
      : null
  const percentage =
    usedTokens !== null && contextWindow !== null
      ? Math.min(100, (usedTokens / contextWindow) * 100)
      : null
  const summary =
    percentage !== null
      ? Math.round(percentage) + '% 已用'
      : usedTokens !== null
        ? '已用 ' + formatTokens(usedTokens) + ' token'
        : '暂无统计'

  return { usedTokens, contextWindow, percentage, summary }
}
