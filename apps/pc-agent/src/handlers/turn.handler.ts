import type { CodexAdapter } from '../codex/CodexAdapter'
import type { RemoteSkill } from '@coder/protocol/remote'
import type { StoredAttachment } from '../services/AttachmentStore'

/**
 * 提交任务并返回规范化任务对象。
 * @param adapter Codex 协议适配器。
 * @param threadId 已恢复的目标会话。
 * @param text 用户输入文本。
 * @param model 可选模型标识。
 * @param effort 可选思考强度。
 * @param skills 已验证的显式技能引用。
 * @param attachments 已落盘并验证归属的附件。
 * @param fast 本次任务的 Fast 开关，省略时兼容旧客户端。
 * @param permissionMode 已由电脑代理读取的会话权限。
 * @param instructions 本轮使用的已解析提示词。
 * @param knowledgeContext 本轮本地检索摘录。
 */
export async function submitTurn(
  adapter: CodexAdapter,
  threadId: string,
  text: string,
  model?: string,
  effort?: string,
  skills: RemoteSkill[] = [],
  attachments: StoredAttachment[] = [],
  fast?: boolean,
  permissionMode: 'full' | 'ask' = 'full',
  instructions?: string,
  knowledgeContext?: string,
) {
  const result = await adapter.startTurn(
    threadId,
    text,
    model,
    effort,
    skills,
    attachments,
    fast,
    permissionMode,
    instructions,
    knowledgeContext,
  )

  return adapter.turn(result.turn)
}
