import type { RemoteTurn } from './remote'
import {
  conversationAnswer,
  conversationMixedFence,
} from '../../mixed-answer/src/conversationMixedAnswer'
export * from '../../mixed-answer/src/conversationMixedAnswer'

/** Store and publish readable Markdown alongside any explicit presentation.
 * @param turn Unified final turn containing the authoritative items and attachments.
 */
export function presentConversationTurn(turn: RemoteTurn): RemoteTurn {
  if (turn.status !== 'completed') {
    return turn
  }
  const files = turn.items.flatMap(({ attachments }) => attachments ?? [])

  return {
    ...turn,
    items: turn.items.map((item) =>
      item.type === 'agentMessage' &&
      typeof item.text === 'string' &&
      item.text.includes(conversationMixedFence)
        ? { ...item, ...conversationAnswer(item.text, files) }
        : item,
    ),
  }
}
