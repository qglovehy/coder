export const defaultAssistantName = '小R同学'
export const assistantNameLimit = 24
export const assistantConfirmationLifetimeMs = 10 * 60 * 1000
export const assistantKnowledgeCaptureEditCapability =
  'assistant.knowledge-capture-edit'

/** 返回助手工作目录的显示名称。
 * @param assistantName 设置中保存的助手显示名称。
 */
export function assistantWorkspaceLabel(assistantName?: string) {
  return (assistantName || defaultAssistantName) + '工作目录'
}

export interface AssistantModel {
  id: string
  effort: string
  agentId?: string
}

export interface AssistantTaskEdit {
  index: number
  goal: string
  agent: string
  task: string
  acceptance: string
}

export type AssistantTaskBlock =
  | 'quota'
  | 'approval'
  | 'input'
  | 'auth'
  | 'toolAuthorization'
  | 'network'
  | 'context'
  | 'stopped'
  | 'failed'
export interface ReminderInput {
  text: string
  at: number
}
export interface Reminder extends ReminderInput {
  id: string
  status: 'active' | 'paused' | 'done' | 'cancelled'
  deliveredAt?: number
}
export interface AssistantStep {
  id: string
  op: string
  label: string
  recovered?: boolean
  from: string[]
  text?: string
  arg?: string
  status: 'waiting' | 'running' | 'verified' | 'failed'
  attempts: number
  result?: string
  error?: string
  pluginId?: string
  version?: string
  digest?: string
  created?: boolean
}
export interface AssistantToolLink {
  pluginId: string
  name: string
  version: string
  description: string
}
export interface AssistantToolCreation {
  operation?: 'update'
  name: string
  status:
    'waiting' | 'creating' | 'created' | 'existing' | 'failed' | 'interrupted'
  tool?: AssistantToolLink
  error?: string
  errorCode?: 'model-output-limit'
  execution?: {
    status: 'running' | 'completed' | 'failed' | 'interrupted'
    toolPresentation?: import('./mixedAnswer').MixedAnswer
    text?: string
  }
}
export interface AssistantWorkspace {
  version: number
  context: string
  review?: boolean
  projectId?: string
  threadId?: string
}
export interface AssistantTaskProgressEntry {
  at: number
  text: string
}
export interface AssistantTaskTiming {
  /** 已结束的执行时段累计耗时。 */
  elapsedMs: number
  /** 当前执行时段开始时间，等待用户或已结束时省略。 */
  startedAt?: number
}
export interface AssistantTaskTool {
  pluginId: string
  name: string
  needsAuthorization: boolean
}
export interface AssistantTurn {
  programTask?: {
    kind: AssistantProgramResult['kind']
    fingerprint: string
    imageTarget?: import('./richText').RichTextImageTarget
    result?: AssistantProgramResult
  }
  cliWorkspace?: true
  attachments?: import('./remote').RemoteAttachment[]
  guidance?: string[]
  context?: import('./remote').RemoteContextUsage
  compacted?: boolean
  workspace?: AssistantWorkspace
  feature?: {
    call: { id: string; args: Record<string, string | number | boolean> }
    status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
    detail?: string
    directories?: { name: string; path: string }[]
    projectsToRename?: { id: string; name: string; path: string }[]
    knowledgeEntry?: {
      id: string
      images: import('./personalKnowledge').KnowledgeNoteImage[]
    }
    task?: {
      projectId?: string
      agentId?: string
      threadId?: string
      execution?: import('./remote').RemoteExecution
      permissionMode?: import('./remote').RemotePermissionMode
      block?: AssistantTaskBlock
      tool?: AssistantTaskTool
      timing?: AssistantTaskTiming
      progress?: AssistantTaskProgressEntry[]
      earlierProgressCount?: number
      checkpoint?: {
        index: number
        turnCount: number
        turnId?: string
        reviewIssue?: string
        /** 已收到最终结果，继续时只重试核对，保留已补做的次数。 */
        pendingReview?: { repairs: number }
        results: string[]
      }
    }
    execution?: import('./remote').RemoteExecution
    sequence?: { id: string; args: Record<string, string | number | boolean> }[]
    agentRevision?: number
    information?: {
      topic: 'mail' | 'news' | 'general'
      agent: string
      readTool?: { tool: string; arguments: Record<string, unknown> }
      runTool?: { pluginId: string; text?: string }
    }
  }
  toolCall?: {
    name: string
    status: 'running' | 'formatting' | 'completed' | 'failed' | 'interrupted'
  }
  toolRead?: { name: string; text: string }
  tool?: AssistantToolLink
  toolCreations?: AssistantToolCreation[]
  presentationVersion?: number
  toolPresentation?: import('./mixedAnswer').MixedAnswer
  presentation?: import('./mixedAnswer').MixedAnswer
  steps?: AssistantStep[]
  id: string
  session: string
  knowledge?: import('./knowledgeEmbedding').KnowledgeRetrievalActivity
  model: AssistantModel
  startedAt: number
  /** 从失败步骤继续时单独计时，保留原消息时间。 */
  retryStartedAt?: number
  /** 旧会话或代理中断时可能没有结束时间。 */
  completedAt?: number
  text: string
  reply?: string
  error?: string
  errorCode?: 'model-output-limit'
  proposal?: ReminderInput
}

export type AssistantProgramResult = import('./richText').RichTextImageTaskResult

export interface AssistantProgramTask {
  id: string
  session: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  error?: string
  result?: AssistantProgramResult
}
export const assistantHistoryCapability = 'assistant.history'
export const assistantKnowledgeTurnCapability = 'assistant.knowledge-turn'
export const assistantKnowledgeThreadPrefix = 'assistant:'

/** 读取可以作为资料保存的已完成答复。
 * @param turn 小R聊天中的一轮问答。
 */
export function assistantKnowledgeAnswer(turn: AssistantTurn) {
  const { feature, toolCall } = turn

  if (
    !turn.completedAt ||
    turn.error ||
    !(turn.text.trim() || turn.attachments?.length) ||
    (toolCall && toolCall.status !== 'completed') ||
    (feature && feature.status !== 'completed')
  ) {
    return undefined
  }

  if (
    feature?.task &&
    !feature.sequence?.some(
      ({ args }) => args.replyInChat === true || args.captureResult === true,
    )
  ) {
    return feature.detail?.trim() || turn.reply?.trim()
  }

  return turn.reply?.trim() || undefined
}

export interface AssistantSessionSummary {
  id: string
  title: string
  running: boolean
  confirmationExpiresAt: number
  cliWorkspace: boolean
  activity?: {
    text: string
    updatedAt: number
  }
}

/** 汇总会话标题和状态，保留最近活动顺序。
 * @param turns 已保存的小R消息。
 * @param compactingSession 正在压缩的会话。
 */
export function assistantSessionSummaries(
  turns: AssistantTurn[],
  compactingSession?: string,
) {
  const entries = new Map<string, AssistantSessionSummary>()

  for (const turn of turns) {
    const entry = entries.get(turn.session) ?? {
      id: turn.session,
      title: turn.text || turn.attachments?.[0]?.name || '新对话',
      running: compactingSession === turn.session,
      confirmationExpiresAt: 0,
      cliWorkspace: false,
    }

    const running =
      (!turn.reply && !turn.error) || turn.feature?.status === 'running'

    entry.running ||= running

    if (running) {
      const history = turn.feature?.task?.progress
      const progress = history?.[history.length - 1]
      const updatedAt = progress?.at ?? turn.retryStartedAt ?? turn.startedAt

      if (updatedAt >= (entry.activity?.updatedAt ?? 0)) {
        entry.activity = {
          text: progress?.text || turn.reply || '小R正在处理',
          updatedAt,
        }
      }
    }

    entry.cliWorkspace ||= turn.cliWorkspace === true

    if (turn.feature?.status === 'pending' && turn.completedAt) {
      entry.confirmationExpiresAt = Math.max(
        entry.confirmationExpiresAt,
        turn.completedAt + assistantConfirmationLifetimeMs,
      )
    }

    entries.delete(turn.session)

    entries.set(turn.session, entry)
  }

  return [...entries.values()].reverse()
}

export interface AssistantState {
  activeSessions?: AssistantSessionSummary[]
  /** 最近一次成功完成的会话及保存结果时的版本。 */
  lastCompletion?: { session: string; revision: number; title?: string }
  busy?: boolean
  attachmentsSupported?: boolean
  guidanceSupported?: boolean
  stopSupported?: boolean
  guidingTurnId?: string
  stoppableTurnId?: string
  stoppingTurnId?: string
  compactingSession?: string
  contextErrors?: Record<string, string>
  contexts?: Record<string, import('./remote').RemoteContextUsage>
  /** 未提供时，当前代理不支持助手会话知识库。 */
  knowledgeSessions?: string[]
  revision: number
  displayName?: string
  avatar?: import('./remote').RemoteAttachment
  model: AssistantModel
  turns: AssistantTurn[]
  reminders: Reminder[]
}
export type AssistantOperation =
  | { kind: 'knowledge'; session: string; enabled: boolean }
  | {
      kind: 'model'
      model: AssistantModel
      displayName?: string
      avatarAttachmentId?: string | null
    }
  | {
      kind: 'send'
      workspace?: AssistantWorkspace
      knowledgeEnabled?: boolean
      text: string
      attachmentIds?: string[]
      session: string
      fallback: AssistantModel
      presentationVersion?: number
    }
  | { kind: 'steer'; session: string; target: string; text: string }
  | { kind: 'stop'; session: string; target: string }
  | { kind: 'compact'; session: string }
  | {
      kind: 'feature'
      target: string
      context: string
      status: 'running' | 'completed' | 'failed' | 'cancelled'
      directoryIndex?: number
      projectName?: string
      detail?: string
      projectId?: string
      threadId?: string
      executionRevision?: number
      automatic?: boolean
      agentId?: string
      modelProvider?: import('./apiConnections').CliProvider
      taskEdits?: AssistantTaskEdit[]
      knowledgeCapture?: { markdown: string; attachmentIds: string[] }
      permissionMode?: import('./remote').RemotePermissionMode
      resumeTask?: boolean
      model?: string
      effort?: string
    }
  | { kind: 'retry'; target: string }
  | { kind: 'schedule'; reminder: ReminderInput; target?: string }
  | { kind: 'pause' | 'resume' | 'cancel'; target: string }
export type AssistantRequest = AssistantOperation & {
  requestId: string
  revision: number
}
