export type TurnStatus =
  'idle' | 'starting' | 'inProgress' | 'completed' | 'interrupted' | 'failed'

/**
 * 将 Codex 状态转换为中文展示文案。
 * @param status Codex 返回的任务状态。
 */
export function turnStatusLabel(status: string) {
  const labels: Record<string, string> = {
    inProgress: '正在处理',
    completed: '已完成',
    interrupted: '已停止',
    failed: '执行失败',
    starting: '正在提交',
  }

  return labels[status] || status
}
