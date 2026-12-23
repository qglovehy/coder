import type { RemoteTurn } from '@coder/protocol/remote'
import type { WorkspaceConversation } from './WorkspaceHistory'

/** 合并尚未写入原生历史的消息，避免丢失已收到的流式正文。
 * @param saved 统一会话通过实时事件累计的轮次。
 * @param incoming 原生历史返回的进行中轮次。
 */
export function mergeRunningTurn(
  saved: RemoteTurn,
  incoming: RemoteTurn,
): RemoteTurn {
  const items = new Map(saved.items.map((item) => [item.id, item]))

  for (const item of incoming.items) {
    const live = items.get(item.id)

    if (
      live?.type === item.type &&
      ['agentMessage', 'reasoning'].includes(item.type) &&
      item.status !== 'completed' &&
      live.text.length > item.text.length &&
      live.text.startsWith(item.text)
    ) {
      items.set(item.id, { ...item, ...live })
    } else {
      items.set(item.id, item)
    }
  }

  return { ...incoming, items: [...items.values()] }
}

/** 将开始或完成快照合并为唯一轮次，保留已经收到的消息。
 * @param record 统一会话。
 * @param incoming 规范化后的轮次。
 */
export function mergeTurn(record: WorkspaceConversation, incoming: RemoteTurn) {
  const existing = record.turns.find((turn) => turn.id === incoming.id)

  if (existing) {
    if (incoming.knowledgeCitations?.length) {
      const previous = existing.knowledgeCitations ?? []
      const numbers = new Set(previous.map(({ number }) => number))

      existing.knowledgeCitations = [
        ...previous,
        ...incoming.knowledgeCitations.filter(
          ({ number }) => !numbers.has(number),
        ),
      ].sort((left, right) => left.number - right.number)
    }

    if (
      ['completed', 'failed', 'interrupted'].includes(existing.status) &&
      ['starting', 'inProgress'].includes(incoming.status)
    ) {
      return
    }
    const items = new Map(existing.items.map((item) => [item.id, item]))

    for (const item of incoming.items || []) {
      items.set(item.id, item)
    }
    const execution = existing.execution

    Object.assign(existing, incoming, {
      items: [...items.values()],
      execution: execution || incoming.execution || { ...record.execution },
      knowledgeCitations:
        existing.knowledgeCitations ?? incoming.knowledgeCitations,
    })
  } else {
    record.turns.push({
      ...incoming,
      items: incoming.items || [],
      execution: incoming.execution || { ...record.execution },
    })
  }
}
