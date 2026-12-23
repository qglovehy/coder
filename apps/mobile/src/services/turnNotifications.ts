import type {
  RemoteConversation,
  RemoteMessage,
  RemoteTurn,
} from '../types/protocol'
import {
  notifyPhone,
  phoneNotificationsSupported,
  requestPhoneNotificationPermission,
} from './phoneNotifications'
import {
  applicationVisible,
  isAndroidApp,
  readSetting,
  writeSetting,
} from './platform'

// 旧版在发送前保存记录，混入了失败任务，不能作为成功通知的去重依据。
const historyKey = 'coder-successful-turn-notifications-v2'
const historyLimit = 100

/** 读取已处理的通知记录；损坏的本机记录不阻止任务完成提醒。 */
function notificationHistory(): string[] {
  try {
    const value: unknown = JSON.parse(readSetting(historyKey) || '[]')

    return Array.isArray(value)
      ? value
          .filter((id): id is string => typeof id === 'string')
          .slice(-historyLimit)
      : []
  } catch {
    return []
  }
}

/** 为实时任务及已观察到的活动任务恢复创建通知处理器。
 * @param onCompleted 跨平台的正常完成回调，接收轮次去重键和会话名称。
 */
export function createTurnCompletionNotifier(
  onCompleted?: (id: string, name: string) => void,
) {
  const handled = new Set(notificationHistory())
  const inFlight = new Set<string>()
  const observed = new Set<string>()
  let permissionPrepared = false

  /** 在任务开始且 App 位于前台时提前申请权限，避免首次完成时已切到后台。 */
  async function prepare() {
    if (
      permissionPrepared ||
      !applicationVisible.value ||
      !phoneNotificationsSupported()
    ) {
      return
    }

    await requestPhoneNotificationPermission()

    permissionPrepared = true
  }

  /** 只对实时正常完成事件发送一次通知，通知失败交由调用方独立处理。
   * @param event 服务端实时事件，不传入恢复会话的历史快照。
   * @param name 会话名称，用于通知正文。
   */
  async function handle(event: RemoteMessage, name: string) {
    if (event.action === 'thread.status') {
      const status = event.payload as {
        threadId?: string
        turnId?: string
        running?: boolean
        status?: string
      } | null

      if (!status?.threadId || !status.turnId) {
        return
      }

      const id = `turn:${status.threadId}:${status.turnId}`

      if (status.running) {
        observed.add(id)

        await prepare()
      } else if (observed.has(id)) {
        if (status.status === 'completed') {
          await handle(
            {
              ...event,
              action: 'turn.completed',
              payload: {
                threadId: status.threadId,
                turn: { id: status.turnId, status: status.status },
              },
            },
            name,
          )
        } else if (['failed', 'interrupted'].includes(status.status || '')) {
          observed.delete(id)
        }
      }

      return
    }

    if (event.action === 'turn.started') {
      const payload = event.payload as {
        threadId?: string
        turn?: { id?: string }
      } | null

      if (payload?.threadId && payload.turn?.id) {
        observed.add(`turn:${payload.threadId}:${payload.turn.id}`)
      }

      await prepare()

      return
    }

    if (event.action !== 'turn.completed') {
      return
    }

    const payload = event.payload as {
      threadId?: string
      turn?: Pick<RemoteTurn, 'id' | 'status'>
    } | null

    if (
      !payload?.threadId ||
      !payload.turn?.id ||
      payload.turn.status !== 'completed'
    ) {
      return
    }

    const id = `turn:${payload.threadId}:${payload.turn.id}`

    onCompleted?.(id, name)

    if (!isAndroidApp()) {
      observed.delete(id)

      return
    }

    if (handled.has(id) || inFlight.has(id)) {
      return
    }

    // 单独锁定正在发送的轮次，失败不能写入已成功通知的记录。
    inFlight.add(id)

    try {
      await notifyPhone({
        id,
        title: 'CodeR · 会话已完成',
        content: `「${name.trim().slice(0, 200) || '未命名会话'}」本轮任务已完成，点击查看结果。`,
      })

      handled.add(id)

      observed.delete(id)

      if (handled.size > historyLimit) {
        handled.delete(handled.values().next().value!)
      }

      writeSetting(historyKey, JSON.stringify([...handled]))
    } finally {
      inFlight.delete(id)
    }
  }

  /** 用恢复快照补齐已观察到的活动任务完成事件，不通知未观察过的历史任务。
   * @param thread 当前会话的同步快照。
   */
  async function observe(thread: RemoteConversation | null) {
    if (!thread) {
      return
    }

    for (const turn of thread.turns) {
      const id = `turn:${thread.id}:${turn.id}`

      if (['starting', 'inProgress'].includes(turn.status)) {
        observed.add(id)
      } else if (observed.has(id)) {
        if (turn.status === 'completed') {
          await handle(
            {
              version: 1,
              type: 'event',
              action: 'turn.completed',
              payload: { threadId: thread.id, turn },
            },
            thread.name,
          )
        } else if (['failed', 'interrupted'].includes(turn.status)) {
          observed.delete(id)
        }
      }
    }
  }

  /** 更换电脑时清理该电脑的活动任务观察记录。 */
  function reset() {
    observed.clear()
  }

  return { handle, observe, reset }
}
