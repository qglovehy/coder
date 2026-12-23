import { ref } from 'vue'
import type { QueuedPrompt } from './usePromptQueue'
import type { RemoteQueuedPrompt, RemoteAttachment } from '../types/protocol'

export interface RemotePromptDraft extends QueuedPrompt {
  remoteAttachments: RemoteAttachment[]
}

/** 保留本机提交的电脑队列附件，按会话和服务端文件标识复用，取回后转交输入框。 */
export function useRemotePromptDrafts() {
  const entries = ref<RemotePromptDraft[]>([])
  const editing = new Set<RemotePromptDraft>()

  /** 列出指定电脑仍有附件缓存的会话，重连同步不影响其他电脑的草稿。
   * @param agent 当前电脑连接地址。
   */
  function contexts(agent: string) {
    return [...new Set(entries.value.map((entry) => entry.context))].filter(
      (context) => {
        try {
          const location: unknown = JSON.parse(context)

          return Array.isArray(location) && location[0] === agent.trim()
        } catch {
          // 无法识别归属时保留缓存，避免删除其他电脑的文件。
          return false
        }
      },
    )
  }

  /** 校验缓存仍对应当前电脑队列的附件，避免复用其他客户端替换的文件。
   * @param context 电脑、项目与会话组成的本地隔离键。
   * @param entry 当前电脑队列条目。
   */
  function find(context: string, entry: RemoteQueuedPrompt) {
    return entries.value.find(
      (cached) =>
        cached.context === context &&
        cached.id === entry.id &&
        cached.attachments.length === entry.attachments.length &&
        cached.remoteAttachments.length === entry.attachments.length &&
        cached.remoteAttachments.every((file, index) => {
          const remote = entry.attachments[index]
          const local = cached.attachments[index]

          return (
            file.id === remote.id &&
            file.name === remote.name &&
            file.size === remote.size &&
            file.mime === remote.mime &&
            local.name === remote.name &&
            local.size === remote.size &&
            local.mime === remote.mime &&
            !local.removed &&
            !local.error
          )
        }),
    )
  }

  /** 接管已确认进入电脑队列的本地文件，不复制二进制或释放原始资源。
   * @param entry 本机提交的完整引导草稿。
   * @param remote 电脑仍待执行的对应条目，已执行时不保留。
   */
  function retain(entry: QueuedPrompt, remote?: RemoteQueuedPrompt) {
    if (
      !remote ||
      !entry.attachments.length ||
      entry.attachments.length !== remote.attachments.length ||
      entry.attachments.some(
        (file, index) =>
          file.removed ||
          file.name !== remote.attachments[index].name ||
          file.size !== remote.attachments[index].size ||
          file.mime !== remote.attachments[index].mime,
      )
    ) {
      return false
    }
    const existing = entries.value.find(
      (item) => item.context === entry.context && item.id === entry.id,
    )

    if (existing) {
      return (
        find(entry.context, remote) === existing &&
        existing.attachments.every(
          (file, index) => file === entry.attachments[index],
        )
      )
    }

    entries.value.push({
      ...entry,
      status: 'pending',
      error: '',
      remoteAttachments: remote.attachments,
    })

    return true
  }

  /** 转交已由电脑确认取回的缓存文件，后续清理由输入框负责。
   * @param context 当前电脑、项目与会话的隔离键。
   * @param id 已确认取回的电脑队列条目标识。
   */
  function take(context: string, id: string) {
    const cached = entries.value.find(
      (entry) => entry.context === context && entry.id === id,
    )

    if (!cached) {
      return
    }

    entries.value = entries.value.filter((item) => item !== cached)

    return cached.attachments
  }

  /** 保留等待电脑确认的附件引用，避免途中切换会话或收到队列通知时清理文件。
   * @param entry 正在取回的本地附件缓存。
   */
  function protect(entry: RemotePromptDraft) {
    editing.add(entry)

    return () => editing.delete(entry)
  }

  /** 释放当前会话中已经执行或删除的缓存，其他电脑和会话的待执行缓存继续保留。
   * @param context 队列快照对应的本地隔离键。
   * @param remainingIds 电脑确认仍待执行的引导标识。
   */
  function synchronize(context: string, remainingIds: string[]) {
    const ids = new Set(remainingIds)
    const removed = new Set(
      entries.value.filter(
        (entry) =>
          entry.context === context &&
          !ids.has(entry.id) &&
          !editing.has(entry),
      ),
    )

    entries.value = entries.value.filter((entry) => !removed.has(entry))

    for (const entry of removed) {
      for (const file of entry.attachments) {
        file.removed = true

        file.source.dispose()
      }
    }
  }

  return { entries, contexts, find, retain, take, protect, synchronize }
}
