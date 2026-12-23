import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { RemoteApproval } from '../types/protocol'

/** 管理当前会话的待审批操作。 */
export const useApprovalStore = defineStore('approval', () => {
  const queue = ref<RemoteApproval[]>([])

  /**
   * 合并审批，避免重连时重复显示。
   * @param approval Codex 发起的审批。
   */
  function add(approval: RemoteApproval) {
    queue.value = [
      ...queue.value.filter((item) => item.id !== approval.id),
      approval,
    ]
  }

  /**
   * 移除已经解决的审批。
   * @param id 审批标识。
   */
  function remove(id: string) {
    queue.value = queue.value.filter((item) => item.id !== id)
  }

  /** 清空当前会话审批。 */
  function clear() {
    queue.value = []
  }

  return { queue, add, remove, clear }
})
