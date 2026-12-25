import type {
  RemoteInputRequest,
  RemoteItem,
  RemoteTurn,
} from '../types/protocol'

export type ChatItemRow = { key: string } & (
  | { kind: 'item'; item: RemoteItem; turnId: string; streaming: boolean }
  | {
      kind: 'activity'
      items: RemoteItem[]
      turnId: string
      turnStatus: string
    }
)

type ChatConversationRow =
  | ChatItemRow
  | { key: string; kind: 'footer' | 'timing'; turn: RemoteTurn }
  | { key: string; kind: 'padding'; height: number }
  | { key: string; kind: 'question'; request: RemoteInputRequest }

const activityTypes = [
  'commandExecution',
  'reasoning',
  'webSearch',
  'mcpToolCall',
  'toolCall',
  'fileChange',
]

/** 合并连续的思考、命令、搜索、工具调用和文件变更，保留回复、引导和不同任务之间的消息顺序。
 * @param turn 当前任务的原始执行项。
 */
export function chatItemRows(turn: RemoteTurn): ChatItemRow[] {
  const rows: ChatItemRow[] = []
  const inProgress = ['starting', 'inProgress', 'running'].includes(turn.status)
  const replyImages = new Set(
    turn.items
      .filter(({ type }) => type === 'agentMessage')
      .flatMap(({ attachments }) => (attachments ?? []).map(({ id }) => id)),
  )

  for (const item of turn.items) {
    if (
      item.type === 'imageView' &&
      item.attachments?.some(({ id }) => replyImages.has(id))
    ) {
      continue
    }
    const previous = rows[rows.length - 1]

    if (activityTypes.includes(item.type)) {
      if (previous?.kind === 'activity') {
        previous.items.push(item)
      } else {
        rows.push({
          key: JSON.stringify(['activity', turn.id, item.id]),
          kind: 'activity',
          turnId: turn.id,
          turnStatus: turn.status,
          items: [item],
        })
      }
    } else {
      rows.push({
        key: JSON.stringify(['item', turn.id, item.id]),
        kind: 'item',
        turnId: turn.id,
        item,
        streaming:
          inProgress &&
          item.type === 'agentMessage' &&
          (!item.status || ['inProgress', 'running'].includes(item.status)),
      })
    }
  }

  return rows
}

/** 合并会话视图中相邻任务的执行记录，跨正文、引导、问题和压缩通知保持分组边界。
 * @param turns 当前会话中按时间排列的任务。
 * @param questions 当前会话待展示的问题卡片。
 */
export function chatConversationRows(
  turns: RemoteTurn[],
  questions: RemoteInputRequest[] = [],
): ChatConversationRow[] {
  const rows: ChatConversationRow[] = [
    { key: 'head', kind: 'padding', height: 44 },
  ]

  for (const turn of turns) {
    const items: ChatConversationRow[] = chatItemRows(turn)
    const firstResponse = items.findIndex(
      (row) =>
        row.kind === 'activity' ||
        (row.kind === 'item' && row.item.type !== 'userMessage'),
    )

    items.splice(firstResponse < 0 ? items.length : firstResponse, 0, {
      key: JSON.stringify(['timing', turn.id]),
      kind: 'timing',
      turn,
    })

    const turnQuestions = questions
      .filter((request) => request.turnId === turn.id)
      .map((request): ChatConversationRow => ({
        key: JSON.stringify(['question', request.id]),
        kind: 'question',
        request,
      }))
    const footer: ChatConversationRow = {
      key: JSON.stringify(['footer', turn.id]),
      kind: 'footer',
      turn,
    }
    const firstActivityIndex = items[0]?.kind === 'timing' ? 1 : 0
    const first = items[firstActivityIndex]
    const footerIndex = rows.length - 1
    const previous = rows[footerIndex]
    let previousActivityIndex = footerIndex - 1

    while (previousActivityIndex >= 0) {
      const candidate = rows[previousActivityIndex]

      if (candidate.kind === 'timing') {
        previousActivityIndex -= 1

        continue
      }

      break
    }
    const previousActivity = rows[previousActivityIndex]

    if (
      first?.kind === 'activity' &&
      previous?.kind === 'footer' &&
      !previous.turn.error &&
      !previous.turn.knowledgeCitations?.length &&
      previous.turn.status === turn.status &&
      turnQuestions.length === 0 &&
      previousActivity?.kind === 'activity'
    ) {
      rows.splice(previousActivityIndex + 1)

      previousActivity.items.push(...first.items)

      rows.push(...items.slice(firstActivityIndex + 1))
    } else {
      rows.push(...items)
    }

    rows.push(...turnQuestions, footer)
  }

  return rows
}
