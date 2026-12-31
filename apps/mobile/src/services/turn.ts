import type { RemoteTurn } from '../types/protocol'
import { imagePromptCommand } from '@coder/protocol/apiConnections'
import { mixedAnswerVersion } from '@coder/protocol/mixedAnswer'
import { turnKnowledgeScopeCapability } from '@coder/protocol/personalKnowledge'
import { transport } from './transport'
import { usePreferencesStore } from '../store/preferences'
import { useWorkspaceStore } from '../store/workspace'

export interface StartTurnPayload {
  projectId: string
  threadId: string
  text: string
  model?: string
  effort?: string
  fast?: boolean
  attachmentIds?: string[]
}

/** 为支持本轮知识库选择的电脑端带上当前连接偏好。 */
export function chatKnowledgeOptions() {
  const knowledgeScope = usePreferencesStore().chatKnowledgeScope

  return knowledgeScope !== undefined &&
    useWorkspaceStore().cliCapabilities.includes(turnKnowledgeScopeCapability)
    ? { knowledgeScope }
    : {}
}

/**
 * 提交文本任务；连接恢复时不会自动重发。
 * @param payload 项目、会话、输入文本和可选模型配置。
 * @param agentId 当前会话在电脑端保存的智能体。
 */
export function startTurn(payload: StartTurnPayload, agentId?: string) {
  if (imagePromptCommand.test(payload.text.trimStart())) {
    return transport.request<RemoteTurn>('image.generate', {
      projectId: payload.projectId,
      threadId: payload.threadId,
      text: payload.text,
      attachmentIds: payload.attachmentIds,
    })
  }

  const preferences = usePreferencesStore()

  return transport.request<RemoteTurn>('turn.start', {
    ...payload,
    ...chatKnowledgeOptions(),
    settings: preferences.settingsForThread(payload.threadId, agentId),
    ...(preferences.mixedAnswerEnabled && {
      presentationVersion: mixedAnswerVersion,
    }),
    ...(preferences.conciseAnswerEnabled && { conciseAnswer: true }),
  })
}

/** 追加活动任务的用户输入，失败或重连不会自动重发。
 * @param payload 会话、预期任务和已上传的引导附件。
 */
export function steerTurn(
  payload: Omit<StartTurnPayload, 'model' | 'effort' | 'fast'> & {
    expectedTurnId: string
  },
) {
  const preferences = usePreferencesStore()

  return transport.request<{ turnId: string }>('turn.steer', {
    ...payload,
    ...chatKnowledgeOptions(),
    ...(preferences.mixedAnswerEnabled && {
      presentationVersion: mixedAnswerVersion,
    }),
    ...(preferences.conciseAnswerEnabled && { conciseAnswer: true }),
  })
}

/**
 * 中断正在执行的任务。
 * @param projectId 目标项目标识。
 * @param threadId 目标会话标识。
 * @param turnId 正在执行的任务标识。
 */
export function interruptTurn(
  projectId: string,
  threadId: string,
  turnId: string,
) {
  return transport.request('turn.interrupt', { projectId, threadId, turnId })
}
