import type { RemoteConversation } from '@coder/protocol/remote'
import { CONVERSATION_SNAPSHOT_LIMIT } from '@coder/protocol/thread'

/** 一次返回最近一轮完整正文，较早记录保留在电脑原始历史中。
 * @param thread 已校验所属项目的规范化会话。
 * @param historyLimit 客户端请求的历史窗口。
 */
export function latestHistorySnapshot(
  thread: RemoteConversation,
  historyLimit = CONVERSATION_SNAPSHOT_LIMIT,
) {
  return {
    ...thread,
    turns: thread.turns.slice(-historyLimit),
  }
}
