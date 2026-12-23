import type { RemoteConversation } from './remote'

/** 取运行轮次最后一条可读进展，忽略上一轮的答复。
 * @param thread 会话及其最近轮次。
 */
export function conversationProgress(
  thread?: Pick<RemoteConversation, 'turns'>,
) {
  const turn = thread?.turns[thread.turns.length - 1]

  if (!turn || !['starting', 'inProgress'].includes(turn.status)) {
    return ''
  }

  for (let index = turn.items.length - 1; index >= 0; index--) {
    const { type, text } = turn.items[index]

    if ((type === 'agentMessage' || type === 'reasoning') && text.trim()) {
      return text.trim().split('\n', 1)[0].trim().slice(0, 220)
    }
  }

  return ''
}
