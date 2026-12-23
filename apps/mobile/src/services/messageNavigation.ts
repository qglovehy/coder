import type { ChatItemRow } from './chatRows'

/** 建立行到用户消息的索引，流式滚动只查表，不反复扫描全部历史。
 * @param rows 当前按显示顺序排列的消息与辅助行。
 */
export function messageNavigationIndex(
  rows: ({ key: string } | ChatItemRow)[],
) {
  const result = new Map<string, string>()
  let current = ''
  let first = ''

  for (const row of rows) {
    if (
      'kind' in row &&
      row.kind === 'item' &&
      row.item.type === 'userMessage'
    ) {
      current = JSON.stringify([row.turnId, row.item.id])

      first ||= current
    }

    result.set(row.key, current)
  }

  return { rows: result, first }
}
