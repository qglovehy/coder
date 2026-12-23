import { ref, watch, onScopeDispose, type Ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useWorkspaceStore } from '../store/workspace'
import { usePreferencesStore } from '../store/preferences'
import { transport } from '../services/transport'
import { message as notify } from '../services/message'
import type { RemoteConversation } from '../types/protocol'
import { archiveThread, renameThread } from '../services/project'
import { prepareConversationExport } from '../services/conversationExport'
import { saveExportFile } from '../services/saveExportFile'
import { readAttachmentBase64 } from '../services/attachments'

/** 侧栏的会话操作共用当前电脑的生命周期。
 * @param connected 当前电脑的连接状态。
 */
export function useThreadActions(connected: Readonly<Ref<boolean>>) {
  const preferences = usePreferencesStore()
  const {
    managedThread,
    managementAction,
    managementLoading,
    managementError,
  } = storeToRefs(useWorkspaceStore())
  const exportingThreadId = ref('')
  let exportRevision = 0
  let saveRevision = 0

  /** 切换电脑或卸载时停止展示旧会话的响应。 */
  function resetActions() {
    exportRevision++

    saveRevision++

    exportingThreadId.value = ''

    managedThread.value = null

    managementLoading.value = false

    managementError.value = ''
  }

  watch(() => preferences.agentContext, resetActions, { flush: 'sync' })

  onScopeDispose(resetActions)

  /** 导出目标会话的完整副本，保留当前会话及执行选择。
   * @param thread 侧栏中的目标会话。
   * @param attachments 是否包含原文件和图片。
   */
  async function exportThread(thread: RemoteConversation, attachments = false) {
    if (exportingThreadId.value || !connected.value) {
      return
    }
    const context = preferences.agentContext
    const ticket = ++exportRevision

    const active = () =>
      ticket === exportRevision &&
      connected.value &&
      preferences.agentContext === context

    exportingThreadId.value = thread.id

    try {
      const file = await prepareConversationExport(thread, attachments, {
        read: async () =>
          (
            await transport.request<{ thread: RemoteConversation }>(
              'thread.export',
              { projectId: thread.projectId, threadId: thread.id },
            )
          ).thread,
        file: (file) => readAttachmentBase64(thread.projectId, file),
        active,
      })

      if (!active()) {
        return
      }
      const saved = await saveExportFile(file.name, file.data, file.mime)

      if (saved && active()) {
        if (file.missing) {
          notify.warning(
            '已导出，' + file.missing + ' 个附件未包含，原因已写入 Markdown',
          )
        } else {
          notify.success('会话已导出')
        }
      }
    } catch (cause) {
      if (ticket === exportRevision) {
        notify.error(cause instanceof Error ? cause.message : '会话导出失败')
      }
    } finally {
      if (ticket === exportRevision) {
        exportingThreadId.value = ''
      }
    }
  }

  /** 打开会话管理弹窗。
   * @param thread 要操作的已保存会话。
   * @param action 重命名或归档操作。
   */
  function manageThread(
    thread: RemoteConversation,
    action: 'rename' | 'archive',
  ) {
    if (managementLoading.value) {
      return
    }

    managedThread.value = thread

    managementAction.value = action

    managementError.value = ''
  }

  /** 保存会话管理操作；成功后同步列表，失败保留弹窗。
   * @param name 用户填写的新名称，归档时忽略。
   */
  async function saveThread(name: string) {
    const thread = managedThread.value

    if (!thread || managementLoading.value) {
      return
    }

    const ticket = ++saveRevision

    managementLoading.value = true

    managementError.value = ''

    const action = managementAction.value

    try {
      if (action === 'rename') {
        await renameThread(thread.projectId, thread.id, name)
      } else {
        await archiveThread(thread.projectId, thread.id)
      }

      if (ticket !== saveRevision) {
        return
      }

      managedThread.value = null

      notify.success(action === 'rename' ? '会话名称已更新' : '会话已归档')
    } catch (cause) {
      if (ticket !== saveRevision) {
        return
      }

      managementError.value =
        cause instanceof Error ? cause.message : '保存失败'
    } finally {
      if (ticket === saveRevision) {
        managementLoading.value = false
      }
    }
  }

  return { manageThread, saveThread, exportThread, exportingThreadId }
}
