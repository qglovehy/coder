import { requiredText } from '../handlers/requiredText'
import type { AgentClient } from '../websocket/AgentGateway'
import type { AttachmentStore } from './AttachmentStore'
import type { PromptQueue } from './PromptQueue'
import type { ClaudeAdapter } from '../claude/ClaudeAdapter'
import type { AcpAdapter } from '../acp/AcpAdapter'
import { readRagHistory } from '@coder/rag'
import { userSettings } from './UserSettings'
import { prepareSoulTurn } from './SoulMemory'
import { turnKnowledgeContext } from './MixedAnswers'

interface QueueContext {
  prompts: PromptQueue
  attachments: AttachmentStore
  adapter:
    | Pick<ClaudeAdapter, 'validateSettings' | 'steer'>
    | Pick<AcpAdapter, 'validateSettings' | 'steer'>
  provider: 'Claude' | 'ACP'
  compacting?: boolean
  canCompact?: boolean
}

/** 两种接入在验证会话归属后共用队列操作。
 * @param context 当前接入的队列、附件与执行能力。
 * @param action 队列操作名。
 * @param payload 客户端请求字段。
 * @param client 已认证的连接。
 * @param session 当前会话。
 */
export async function handleProviderQueue(
  context: QueueContext,
  action: string,
  payload: Record<string, unknown>,
  client: AgentClient,
  session: { id: string; projectId: string; cwd: string },
) {
  const { prompts, attachments, adapter, provider } = context
  const threadId = session.id

  if (action === 'promptQueue.execution') {
    return prompts.selectExecution(
      threadId,
      {
        model: payload.model as string | undefined,
        effort: payload.effort as string | undefined,
        fast: payload.fast as boolean | undefined,
      },
      payload.resume === true,
    )
  }

  if (action === 'promptQueue.read') {
    const id = typeof payload.id === 'string' ? payload.id : ''

    return {
      ...prompts.snapshot(threadId),
      acceptedId:
        id && prompts.accepted(id, threadId, session.projectId)
          ? id
          : undefined,
    }
  }

  const id = requiredText(payload.id, '引导标识')

  if (id.length > 128) {
    throw new Error('引导标识过长')
  }

  if (action === 'promptQueue.compact') {
    if (!context.canCompact) {
      throw new Error('当前 CLI 不支持压缩上下文')
    }

    return prompts.enqueueCompaction(threadId, session.projectId, id)
  }

  if (action === 'promptQueue.move') {
    return prompts.move(threadId, id, payload.targetId)
  }

  if (action === 'promptQueue.edit') {
    if (
      typeof payload.text !== 'string' ||
      typeof payload.expectedText !== 'string'
    ) {
      throw new Error('编辑文字与原始文字必须是字符串')
    }

    return prompts.edit(threadId, id, payload.text, payload.expectedText)
  }

  if (action === 'promptQueue.take') {
    if (typeof payload.expectedText !== 'string') {
      throw new Error('原始文字必须是字符串')
    }

    return prompts.take(
      threadId,
      id,
      payload.expectedText,
      payload.mode === 'reserve' || payload.mode === 'finish'
        ? payload.mode
        : undefined,
    )
  }

  if (action === 'promptQueue.executionTransfer') {
    if (typeof payload.expectedText !== 'string') {
      throw new Error('原始文字必须是字符串')
    }

    return prompts.transferExecution(
      threadId,
      id,
      payload.expectedText,
      requiredText(payload.target, '目标会话'),
      payload.finish === true,
    )
  }

  if (action === 'promptQueue.steer') {
    const expectedTurnId = requiredText(payload.expectedTurnId, '当前任务')

    if (
      payload.expectedText !== undefined &&
      typeof payload.expectedText !== 'string'
    ) {
      throw new Error('原始文字必须是字符串')
    }

    return prompts.steer(
      threadId,
      id,
      async (entry) => {
        const files = attachments.queued(
          session.projectId,
          entry.attachments.map((file) => file.id),
        )
        const soul = prepareSoulTurn(session.cwd, entry.text, {
          agentId: entry.settings?.agentId,
          steering: true,
          generalChat: session.projectId === 'general-chat',
        })
        const result = await adapter.steer(
          threadId,
          expectedTurnId,
          entry.text,
          files,
          entry.knowledgeContext,
        )

        soul?.record(entry.text, files.length)

        return result
      },
      payload.expectedText as string | undefined,
    )
  }

  if (action === 'promptQueue.remove' || action === 'promptQueue.retry') {
    if (action === 'promptQueue.retry' && context.compacting) {
      throw new Error('正在压缩上下文，完成后才能继续队列')
    }

    return prompts.update(threadId, id, action === 'promptQueue.retry')
  }

  if (action !== 'promptQueue.enqueue') {
    throw new Error('不支持该 ' + provider + ' 队列操作')
  }

  if (prompts.accepted(id, threadId, session.projectId)) {
    return { ...prompts.snapshot(threadId), acceptedId: id }
  }

  const text = typeof payload.text === 'string' ? payload.text.trim() : ''
  const files = attachments.resolve(
    client,
    session.projectId,
    payload.attachmentIds,
  )

  if (
    (!text && !files.length) ||
    text.length > 50000 ||
    (payload.fast !== undefined && typeof payload.fast !== 'boolean')
  ) {
    throw new Error('引导内容、长度或 Fast 参数无效')
  }

  const model = typeof payload.model === 'string' ? payload.model : undefined
  const effort = typeof payload.effort === 'string' ? payload.effort : undefined
  const fast = typeof payload.fast === 'boolean' ? payload.fast : undefined

  adapter.validateSettings(model, effort, fast)

  attachments.retain(files)
  const result = prompts.enqueue({
    id,
    projectId: session.projectId,
    threadId,
    text,
    model,
    effort,
    fast,
    attachments: files.map(({ id, name, size, mime, kind }) => ({
      id,
      name,
      size,
      mime,
      kind,
    })),
    settings: userSettings(payload.settings),
    knowledgeContext: turnKnowledgeContext(payload, files),
    soulCitationOffset:
      typeof payload.soulCitationOffset === 'number'
        ? payload.soulCitationOffset
        : undefined,
    ragHistory: readRagHistory(payload.ragHistory),
    status: payload.holdForSteer === true ? 'error' : 'pending',
    error: payload.holdForSteer === true ? '等待引导当前任务' : '',
  })

  return { ...result, acceptedId: id }
}
