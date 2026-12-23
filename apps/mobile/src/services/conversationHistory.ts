import { CONVERSATION_HISTORY_LIMIT } from '@coder/protocol/thread'

/** APP 与网页使用相同的普通历史和完整归档范围。
 * @param archived 是否正在读取归档。
 */
export function conversationHistoryLimit(archived = false) {
  return archived ? 'all' : CONVERSATION_HISTORY_LIMIT
}
