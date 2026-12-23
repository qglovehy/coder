import { cancelFrame, scheduleFrame } from '../services/platform'
import type { RemoteMessage } from '../types/protocol'

/**
 * 合并同一帧内的流式消息，降低视图刷新频率。
 * @param consume 将这一帧中的增量交给会话状态层。
 */
export function useCodexStream(consume: (messages: RemoteMessage[]) => void) {
  let queue: RemoteMessage[] = []
  let frame = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<string, RemoteMessage>()
  let latestOutput: { threadId: string; at: number } | undefined

  /** 当前会话持续收到增量时暂缓完整快照，停止输出后恢复兜底同步。
   * @param threadId 当前正在查看的会话。
   */
  function recentOutput(threadId: string) {
    return (
      latestOutput?.threadId === threadId &&
      Date.now() - latestOutput.at < 20000
    )
  }

  /** 提交当前累计的流式消息。 */
  function flush() {
    cancelFrame(frame)

    clearTimeout(timer)

    frame = 0

    if (queue.length) {
      const messages = queue

      queue = []

      pending.clear()

      consume(messages)
    }
  }

  /**
   * 暂存一条流式事件。
   * @param message 包含会话、任务和增量文本的消息。
   */
  function push(message: RemoteMessage) {
    const payload = message.payload as {
      threadId: string
      turnId: string
      itemId: string
      delta: string
    }
    const key = JSON.stringify([
      payload.threadId,
      payload.turnId,
      payload.itemId,
    ])

    latestOutput = { threadId: payload.threadId, at: Date.now() }

    const existing = pending.get(key)

    if (existing) {
      const previous = existing.payload as typeof payload

      previous.delta += payload.delta || ''
    } else {
      const entry = { ...message, payload: { ...payload } }

      pending.set(key, entry)

      queue.push(entry)
    }

    if (!frame) {
      frame = scheduleFrame(flush)

      // 后台标签页可能暂停 RAF；超时兜底防止流式队列持续增长。
      timer = setTimeout(flush, 80)
    }
  }

  /** 丢弃过期队列并取消计划中的刷新。 */
  function dispose() {
    cancelFrame(frame)

    clearTimeout(timer)

    frame = 0

    queue = []

    pending.clear()

    latestOutput = undefined
  }

  return { push, flush, dispose, recentOutput }
}
