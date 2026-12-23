/** 普通会话一次展示的最近轮数；完整记录继续保存在电脑端。 */
export const CONVERSATION_HISTORY_LIMIT = 80

/** 手机读取会话只传最近一轮；电脑完整历史和实时消息保留策略不受影响。 */
export const CONVERSATION_SNAPSHOT_LIMIT = 1

/** 校验客户端请求的历史范围，兼容 PC 原有窗口和完整归档读取。
 * @param value 客户端传入的轮数，省略时使用手机默认窗口。
 */
export function conversationSnapshotLimit(value: unknown): number {
  if (value === undefined || value === CONVERSATION_SNAPSHOT_LIMIT) {
    return CONVERSATION_SNAPSHOT_LIMIT
  }

  if (value === CONVERSATION_HISTORY_LIMIT) {
    return CONVERSATION_HISTORY_LIMIT
  }

  if (value === 'all') {
    return Number.MAX_SAFE_INTEGER
  }

  throw new Error('会话历史范围无效')
}

export interface RemoteThread {
  id: string
  projectId: string
  name?: string
  createdAt: number
  status: string
}

/** 保持主列表的顺序，把补充轮次放在其后第一个共有轮次之前。两份记录各遍历一次。
 * @param base 优先保留顺序的会话记录。
 * @param extra 需要合入的历史或本地未确认记录。
 * @param merge 两边都有同一轮时选择保留的内容。
 * @param include 判断是否补入缺失的轮次。
 */
export function mergeTurnOrder<T extends { id: string }>(
  base: T[],
  extra: T[],
  merge: (current: T, received: T) => T,
  include: (turn: T) => T | undefined = (turn) => turn,
) {
  const indexed = new Map(base.map((turn) => [turn.id, turn]))
  const before = new Map<string, T[]>()
  const inserted = new Set<string>()
  let pending: T[] = []

  for (const turn of extra) {
    const current = indexed.get(turn.id)

    if (current) {
      indexed.set(turn.id, merge(current, turn))

      if (pending.length) {
        before.set(turn.id, pending)

        pending = []
      }
    } else if (!inserted.has(turn.id)) {
      const missing = include(turn)

      if (missing) {
        pending.push(missing)

        inserted.add(turn.id)
      }
    }
  }
  const result: T[] = []

  for (const turn of base) {
    for (const missing of before.get(turn.id) ?? []) {
      result.push(missing)
    }

    result.push(indexed.get(turn.id)!)
  }

  return result.concat(pending)
}
