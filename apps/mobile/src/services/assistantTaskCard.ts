import type { AssistantTurn } from '@coder/protocol/assistant'
import { isDirectWorkspaceTask } from '../../../../packages/feature-catalog/src/workspace'
import { isStandaloneCreation } from '../../../../packages/feature-catalog/src/automation'

/** 判断小R消息是否需要显示操作卡片。
 * @param turn 当前小R消息。
 * @param waitingForAutomaticDispatch 待执行任务是否仍会自动派发。
 */
export function showAssistantFeatureCard(
  turn: AssistantTurn,
  waitingForAutomaticDispatch = true,
) {
  const feature = turn.feature

  if (!feature) {
    return false
  }
  const calls = feature.sequence ?? [feature.call]

  if (feature.call.id !== 'project.task') {
    return (
      !isStandaloneCreation(calls) ||
      (feature.status !== 'running' && feature.status !== 'completed')
    )
  }

  if (
    feature.call.args.confirm === true ||
    feature.status === 'failed' ||
    feature.task?.block ||
    feature.task?.tool
  ) {
    return true
  }

  if (isDirectWorkspaceTask(calls, turn.text)) {
    return feature.status === 'pending' && !waitingForAutomaticDispatch
  }

  return (
    feature.call.args.showTaskCard !== undefined ||
    feature.status === 'pending' ||
    turn.reply?.startsWith('请核对以下操作') ||
    turn.workspace?.review === true
  )
}
