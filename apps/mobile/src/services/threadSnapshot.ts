import { mergeTurnOrder } from '@coder/protocol/thread'
import type {
  RemoteConversation,
  RemoteItem,
  RemoteTurn,
} from '../types/protocol'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import { sameSnapshot } from './snapshot'
/** 比较用户输入及附件，避免相同文本的不同附件被错误合并。
 * @param existing 当前会话中已有的消息。
 * @param incoming 已确认或 CLI 回填的用户输入。
 */
export function sameInput(existing: RemoteItem, incoming: RemoteItem) {
  if (
    existing.type !== 'userMessage' ||
    incoming.type !== 'userMessage' ||
    existing.text.trim() !== incoming.text.trim()
  ) {
    return false
  }
  const previous = existing.attachments || []
  const received = [...(incoming.attachments || [])]

  if (previous.length !== received.length) {
    return false
  }

  return previous.every((file) => {
    const aliases = new Set([file.id, file.sourceId].filter(Boolean))
    const index = received.findIndex(
      (candidate) =>
        aliases.has(candidate.id) ||
        Boolean(candidate.sourceId && aliases.has(candidate.sourceId)),
    )

    if (index < 0) {
      return false
    }

    received.splice(index, 1)

    return true
  })
}

/** 保留用户输入、已确认状态及活动消息的流式前缀，完成消息仍以服务端正文为准。
 * @param incoming 新收到的消息。
 * @param existing 本机已显示的同标识消息。
 * @param streaming 是否正在合并活动任务，允许保留更长的已显示正文。
 */
export function preserveItemText(
  incoming: RemoteItem,
  existing: RemoteItem,
  streaming = false,
) {
  if (
    streaming &&
    ['agentMessage', 'reasoning'].includes(incoming.type) &&
    incoming.type === existing.type &&
    (!incoming.status || ['inProgress', 'running'].includes(incoming.status)) &&
    existing.text.length > incoming.text.length &&
    existing.text.startsWith(incoming.text)
  ) {
    return {
      ...incoming,
      text: existing.text,
      status: existing.status ?? incoming.status,
    }
  }

  if (
    incoming.type === 'agentMessage' &&
    existing.type === 'agentMessage' &&
    !incoming.status &&
    existing.status === 'completed'
  ) {
    return { ...incoming, status: existing.status }
  }

  if (incoming.type === 'userMessage' && existing.type === 'userMessage') {
    return {
      ...incoming,
      text: incoming.text.trim() ? incoming.text : existing.text,
      attachments: incoming.attachments ?? existing.attachments,
    }
  }

  return incoming
}

/** 合并同一会话的消息，活动快照保留流式正文和引导，真实输入按次数原位确认。
 * @param incoming 服务端的新会话快照。
 * @param existing 之前已显示的会话。
 * @param reuse 刷新时保留未变化的响应式对象。
 */
export function preserveMessages(
  incoming: RemoteConversation,
  existing: RemoteConversation | null,
  reuse = false,
) {
  if (incoming.name === '新会话') {
    incoming.name =
      existing?.id === incoming.id &&
      existing.name &&
      existing.name !== '新会话'
        ? existing.name
        : conversationTitle({ turns: incoming.turns })
  }

  if (!existing || incoming.id !== existing.id) {
    return
  }

  incoming.turns = mergeTurnOrder(
    incoming.turns,
    existing.turns,
    (turn, previous) => mergeSnapshotTurn(turn, previous, reuse),
    (turn) =>
      turn.items.some((item) => item.id.startsWith('steer_'))
        ? { ...turn, items: [...turn.items] }
        : undefined,
  )
}

/** 原位确认引导，保留流式前缀和未改变的消息引用。
 * @param turn 收到的轮次。
 * @param previous 当前显示的同一轮次。
 * @param reuse 刷新时复用旧的消息对象。
 */
function mergeSnapshotTurn(
  turn: RemoteTurn,
  previous: RemoteTurn,
  reuse: boolean,
) {
  if (reuse) {
    turn.startedAt ??= previous.startedAt

    turn.completedAt ??= previous.completedAt

    turn.durationMs ??= previous.durationMs

    if (sameSnapshot(previous, turn)) {
      return previous
    }
  }
  const previousItems = new Map(previous.items.map((item) => [item.id, item]))
  const streaming =
    ['starting', 'inProgress'].includes(turn.status) &&
    ['starting', 'inProgress'].includes(previous.status)

  turn.items = turn.items.map((item) => {
    const known = previousItems.get(item.id)

    if (!known) {
      return item
    }
    const merged = preserveItemText(item, known, streaming)

    return reuse && sameSnapshot(known, merged) ? known : merged
  })

  const receivedIds = new Set(turn.items.map((item) => item.id))
  let anchor = ''

  for (const item of previous.items) {
    if (receivedIds.has(item.id)) {
      anchor = item.id

      continue
    }

    if (
      item.type === 'retry' ||
      (streaming && ['agentMessage', 'reasoning'].includes(item.type))
    ) {
      const position = anchor
        ? turn.items.findIndex((candidate) => candidate.id === anchor) + 1
        : 0

      turn.items.splice(position, 0, item)

      receivedIds.add(item.id)

      anchor = item.id

      continue
    }

    if (
      item.type !== 'userMessage' ||
      (!item.id.startsWith('steer_') && item.id !== 'user_' + turn.id)
    ) {
      continue
    }

    // 已显示的同内容真实消息不能消费下一条相同引导；每个新真实项只匹配一次。
    const confirmedIndex = turn.items.findIndex(
      (candidate) =>
        !previousItems.has(candidate.id) && sameInput(candidate, item),
    )
    const confirmed =
      confirmedIndex >= 0 ? turn.items.splice(confirmedIndex, 1)[0] : item
    const position = anchor
      ? turn.items.findIndex((candidate) => candidate.id === anchor) + 1
      : 0

    turn.items.splice(position, 0, confirmed)

    previousItems.set(confirmed.id, confirmed)

    receivedIds.add(confirmed.id)

    anchor = confirmed.id
  }

  return reuse && sameSnapshot(previous, turn) ? previous : turn
}
