import {
  sameInput,
  preserveItemText,
  preserveMessages,
} from '../services/threadSnapshot'
import { computed, ref } from 'vue'
import {
  CONVERSATION_HISTORY_LIMIT,
  conversationSnapshotLimit,
} from '@coder/protocol/thread'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import { defineStore } from 'pinia'
import type {
  RemoteApproval,
  RemoteConversation,
  RemoteContextUsage,
  RemoteItem,
  RemoteMessage,
  RemoteTurn,
  RemoteAttachment,
  RemoteInputRequest,
  RemotePromptQueue,
  RemotePermissionMode,
} from '../types/protocol'
import {
  createThread,
  readOlderHistory,
  resumeThread,
} from '../services/project'
import { interruptTurn, startTurn, steerTurn } from '../services/turn'
import { transport } from '../services/transport'
import { useProjectStore } from './project'
import { usePreferencesStore } from './preferences'
import { useApprovalStore } from './approval'
import { message as notify } from '../services/message'
import { sameSnapshot } from '../services/snapshot'
import { applicationLocked } from '../services/platform'
import { isWorkspaceBusyError } from '../services/workspaceErrors'
import { conversationHistoryLimit } from '../services/conversationHistory'

interface TurnEvent {
  threadId: string
  turnId?: string
  turn?: RemoteTurn
  item?: RemoteItem
  itemId?: string
  type?: string
  delta?: string
  message?: string
  willRetry?: boolean
  retryAttempt?: number
  diff?: string
  context?: RemoteContextUsage
  id?: string
  running?: boolean
  permissionMode?: RemotePermissionMode
  agentId?: string
  knowledgeScope?: RemoteConversation['knowledgeScope']
  citations?: RemoteTurn['knowledgeCitations']
  status?: string
}

/** 管理当前会话及任务，UI 不处理 WebSocket 和原始 RPC。 */
export const useThreadStore = defineStore('thread', () => {
  const current = ref<RemoteConversation | null>(null)
  const olderTurns = ref<RemoteTurn[]>([])
  const historyCursor = ref<string | null>(null)
  const historyReduced = ref(false)
  const loadingOlder = ref(false)
  let historyRequest: symbol | undefined
  const activeTurnId = ref('')
  const questions = ref<RemoteInputRequest[]>([])
  const questionBusy = ref('')
  const promptQueue = ref<RemotePromptQueue | null>(null)
  const opening = ref(false)
  const permissionBusy = ref(false)
  const sending = ref(false)
  const steering = ref(false)
  const interrupting = ref(false)
  const compactingRequested = ref(false)
  const queuedCompactionRunning = computed(() =>
    promptQueue.value?.entries.some(
      (entry) => entry.kind === 'compact' && entry.status === 'sending',
    ),
  )
  const compacting = computed({
    get: () => {
      const turn = current.value?.turns
        .slice()
        .reverse()
        .find((item) => ['starting', 'inProgress'].includes(item.status))

      return (
        compactingRequested.value ||
        queuedCompactionRunning.value === true ||
        Boolean(
          turn?.items.some(
            (item) =>
              item.type === 'contextCompaction' &&
              ['inProgress', 'running'].includes(item.status || ''),
          ),
        )
      )
    },
    set: (value: boolean) => {
      compactingRequested.value = value
    },
  })
  // 主动压缩显示普通进度，CLI 自行触发时明确提示自动压缩。
  const automaticallyCompacting = computed(
    () =>
      compacting.value &&
      !compactingRequested.value &&
      !queuedCompactionRunning.value,
  )
  const error = ref('')
  const diff = ref('')
  const approvalBusy = ref('')
  const busy = computed(
    () => Boolean(activeTurnId.value) || sending.value || compacting.value,
  )
  const canCompact = computed(
    () =>
      Boolean(current.value) &&
      !current.value?.readOnly &&
      !busy.value &&
      !opening.value &&
      !steering.value &&
      !interrupting.value &&
      !current.value?.turns.some((turn) =>
        ['starting', 'inProgress'].includes(turn.status),
      ),
  )
  const contentRevision = ref(0)
  let cachedTurn: RemoteTurn | undefined
  let cachedItem: RemoteItem | undefined
  let revision = 0
  let steerSequence = 0
  let stateRevision = 0
  let snapshotSequence = 0
  let operationRevision = 0

  /** 新会话接管操作状态；读取失败时仍允许原请求清理自己的忙碌标记。 */
  function resetPendingOperations() {
    operationRevision++

    steering.value = false

    interrupting.value = false

    approvalBusy.value = ''

    questionBusy.value = ''

    permissionBusy.value = false
  }

  /** 实时消息尚在帧队列中时先使旧快照失效，避免回填后再次追加相同增量。
   * @param threadId 已收到更新的会话标识。
   */
  function invalidateSnapshot(threadId: string) {
    if (current.value?.id === threadId) {
      stateRevision++
    }
  }

  /**
   * 将异常转换为可显示的文案。
   * @param cause 捕获到的异常。
   */
  function report(cause: unknown) {
    error.value = cause instanceof Error ? cause.message : '操作失败'
  }

  /**
   * 为当前项目创建会话。
   * @param projectId 新会话所属项目标识。
   * @param promptCategory 新聊天选中的提示词分类，留空时跟随默认。
   * @param knowledgeScope 新聊天首轮发送前选择的知识库范围。
   */
  async function create(
    projectId: string,
    promptCategory = '',
    knowledgeScope?: RemoteConversation['knowledgeScope'],
  ) {
    if (opening.value || sending.value) {
      return
    }

    opening.value = true

    error.value = ''
    const ticket = ++revision

    try {
      const thread = await createThread(
        projectId,
        promptCategory,
        knowledgeScope,
      )

      if (ticket !== revision) {
        return
      }

      resetPendingOperations()

      compactingRequested.value = false

      if (promptCategory) {
        usePreferencesStore().setThreadPromptCategory(thread.id, promptCategory)
      }

      current.value = thread

      resetHistory()

      questions.value = []

      promptQueue.value = null

      cachedTurn = undefined

      cachedItem = undefined

      contentRevision.value++

      activeTurnId.value = ''

      diff.value = ''

      useApprovalStore().clear()

      useProjectStore().upsert(thread)

      return thread
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }
    } finally {
      if (ticket === revision) {
        opening.value = false
      }
    }
  }

  /**
   * 恢复历史会话，并同步未完成的任务与审批。
   * @param projectId 会话所属项目。
   * @param threadId 会话标识。
   * @param archived 是否只读查看归档内容。
   * @param forceReload 是否由手动按钮获取桌面历史并覆盖。
   */
  async function open(
    projectId: string,
    threadId: string,
    archived = false,
    forceReload = false,
  ) {
    if (opening.value || sending.value) {
      return false
    }

    opening.value = true

    error.value = ''
    const ticket = ++revision

    try {
      const result = await resumeThread(
        projectId,
        threadId,
        archived,
        forceReload && !archived,
      )

      if (ticket !== revision) {
        return false
      }

      if (forceReload && !archived && !result.forceReloaded) {
        throw new Error(
          result.activeTurnId || result.thread.running || result.compacting
            ? '当前会话正在运行，请任务结束后再获取桌面会话'
            : '未获取到桌面会话，请确认桌面端存在该会话及电脑代理版本',
        )
      }

      resetPendingOperations()

      compactingRequested.value = result.compacting === true

      settleSnapshot(result)

      if (!result.forceReloaded) {
        preserveMessages(result.thread, current.value)
      }

      result.thread.turns = result.thread.turns.slice(
        -conversationSnapshotLimit(conversationHistoryLimit(archived)),
      )

      current.value = result.thread

      resetHistory(result.historyCursor, result.historyReduced)

      questions.value = result.questions || []

      promptQueue.value = result.promptQueue || null

      cachedTurn = undefined

      cachedItem = undefined

      contentRevision.value++

      activeTurnId.value = result.activeTurnId

      diff.value = ''

      useApprovalStore().queue = result.approvals

      if (!archived) {
        useProjectStore().upsert(result.thread)

        markTurnRunning(result.thread.id, result.activeTurnId)
      }

      return true
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }

      return false
    } finally {
      if (ticket === revision) {
        opening.value = false
      }
    }
  }

  /** 保存当前会话权限，迟到响应不覆盖用户切换后的会话。
   * @param mode 选定的工具权限。
   */
  async function setPermission(mode: RemotePermissionMode) {
    const thread = current.value
    const ticket = revision
    const operationTicket = operationRevision

    if (
      !thread ||
      thread.readOnly ||
      busy.value ||
      opening.value ||
      permissionBusy.value ||
      applicationLocked.value
    ) {
      return false
    }

    permissionBusy.value = true

    error.value = ''

    try {
      const result = await transport.request<{
        threadId: string
        permissionMode: RemotePermissionMode
      }>('thread.permission', {
        projectId: thread.projectId,
        threadId: thread.id,
        permissionMode: mode,
      })

      if (result.threadId !== thread.id || result.permissionMode !== mode) {
        throw new Error('电脑未确认会话权限，请刷新后重试')
      }

      if (ticket === revision && current.value?.id === thread.id) {
        stateRevision++

        current.value.permissionMode = result.permissionMode
      }

      return true
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }

      return false
    } finally {
      if (operationTicket === operationRevision) {
        permissionBusy.value = false
      }
    }
  }

  /**
   * 提交任务并保留已经由事件更新的流式消息。
   * @param text 用户输入的任务内容。
   * @param model 所选模型标识，为空时沿用 Codex 配置。
   * @param effort 所选思考强度，为空时沿用默认配置。
   * @param attachments 本次任务已上传的附件。
   * @param fast 本次任务是否使用 Fast，省略时兼容旧调用方。
   */
  async function send(
    text: string,
    model?: string,
    effort?: string,
    attachments: RemoteAttachment[] = [],
    fast?: boolean,
  ) {
    const thread = current.value

    if (
      !thread ||
      thread.readOnly ||
      permissionBusy.value ||
      busy.value ||
      opening.value ||
      (!text.trim() && !attachments.length)
    ) {
      return false
    }

    const ticket = revision
    const submittedAt = Date.now()

    stateRevision++

    sending.value = true

    error.value = ''

    diff.value = ''

    try {
      const turn = await startTurn(
        {
          projectId: thread.projectId,
          threadId: thread.id,
          text,
          model,
          effort,
          fast,
          attachmentIds: attachments.map((item) => item.id),
        },
        thread.agentId,
      )

      if (ticket !== revision || current.value?.id !== thread.id) {
        return false
      }
      const existing = thread.turns.find((item) => item.id === turn.id)

      if (!existing) {
        thread.turns.push(turn)

        thread.turns = thread.turns.slice(-CONVERSATION_HISTORY_LIMIT)
      }

      const target = existing || turn

      target.knowledgeCitations =
        turn.knowledgeCitations ?? target.knowledgeCitations

      if (turn.execution?.provider) {
        thread.sourceProvider = turn.execution.provider

        target.execution ??= turn.execution
      }

      target.startedAt = turn.startedAt ?? target.startedAt ?? submittedAt

      if (!target.items.some((item) => item.type === 'userMessage')) {
        target.items.unshift({
          id: 'user_' + turn.id,
          type: 'userMessage',
          text,
          attachments,
        })
      }

      if (target.status === 'inProgress') {
        activeTurnId.value = turn.id

        thread.running = true

        markTurnRunning(thread.id, turn.id)
      }

      if (thread.name === '新会话') {
        thread.name = conversationTitle({ turns: thread.turns }, '附件任务')
      }

      thread.updatedAt = Math.floor(Date.now() / 1000)

      useProjectStore().upsert(thread, true)

      contentRevision.value++

      return true
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }

      return false
    } finally {
      if (ticket === revision) {
        sending.value = false
      }
    }
  }

  /** 提交压缩请求，直到任务完成事件到达才解除加载状态。 */
  async function compact() {
    const thread = current.value

    if (!thread || !canCompact.value) {
      return false
    }
    const ticket = revision

    stateRevision++

    compactingRequested.value = true

    error.value = ''

    try {
      await transport.request('thread.compact', {
        projectId: thread.projectId,
        threadId: thread.id,
      })

      return true
    } catch (cause) {
      if (ticket === revision) {
        compactingRequested.value = false

        report(cause)
      }

      return false
    }
  }

  /** 将输入框引导直接提交给当前任务。
   * @param text 用户的补充要求。
   * @param expectedTurnId 用户点击引导时的活动任务标识。
   * @param attachments 已上传的附件。
   */
  function steer(
    text: string,
    expectedTurnId: string,
    attachments: RemoteAttachment[] = [],
  ) {
    const thread = current.value

    if (!thread) {
      return Promise.resolve(false)
    }

    return submitSteer(text, expectedTurnId, attachments, () =>
      steerTurn({
        projectId: thread.projectId,
        threadId: thread.id,
        text,
        expectedTurnId,
        attachmentIds: attachments.map((item) => item.id),
      }),
    )
  }

  /** 手动引导电脑队列条目，立即回显并由电脑原子提交、移除条目。
   * @param id 已由电脑接管的队列标识。
   * @param expectedTurnId 点击时的活动任务标识。
   */
  async function steerQueued(id: string, expectedTurnId: string) {
    const thread = current.value
    const entry = promptQueue.value?.entries.find((item) => item.id === id)

    if (
      !thread ||
      !entry ||
      entry.kind === 'compact' ||
      entry.status === 'sending' ||
      entry.threadId !== thread.id ||
      entry.projectId !== thread.projectId
    ) {
      return false
    }

    return submitSteer(
      entry.text,
      expectedTurnId,
      entry.attachments,
      async () => {
        const queue = await transport.request<RemotePromptQueue>(
          'promptQueue.steer',
          {
            id,
            projectId: thread.projectId,
            threadId: thread.id,
            expectedTurnId,
            expectedText: entry.text,
          },
        )

        updatePromptQueue(queue)
        const failed = queue.entries.find((item) => item.id === id)

        if (failed) {
          throw new Error(failed.error || '引导未确认，请检查当前任务后重试')
        }
      },
    )
  }

  /** 共用引导回显和确认逻辑，失败移除占位，真实事件原位替换。
   * @param text 待显示的引导文字。
   * @param expectedTurnId 点击时的活动任务标识。
   * @param attachments 待显示的已上传附件。
   * @param submit 直接提交当前任务的请求，不包含自动队列调度。
   */
  async function submitSteer(
    text: string,
    expectedTurnId: string,
    attachments: RemoteAttachment[],
    submit: () => Promise<unknown>,
  ) {
    const thread = current.value

    if (
      !thread ||
      thread.readOnly ||
      opening.value ||
      steering.value ||
      compacting.value ||
      activeTurnId.value !== expectedTurnId ||
      !expectedTurnId
    ) {
      return false
    }
    const ticket = revision
    const turn = thread.turns.find((item) => item.id === expectedTurnId)

    if (!turn) {
      return false
    }
    const operationTicket = operationRevision

    stateRevision++
    const input: RemoteItem = {
      id: 'steer_' + ++steerSequence,
      type: 'userMessage',
      text,
      attachments,
      status: 'sending',
    }
    const previousCount = turn.items.filter((item) =>
      sameInput(item, input),
    ).length

    steering.value = true

    error.value = ''

    turn.items.push(input)

    contentRevision.value++

    try {
      await submit()

      if (current.value?.id === thread.id) {
        stateRevision++

        const currentTurn = current.value.turns.find(
          (item) => item.id === expectedTurnId,
        )
        const placeholder = currentTurn?.items.find(
          (item) => item.id === input.id,
        )

        if (placeholder) {
          placeholder.status = 'submitted'

          contentRevision.value++
        } else if (
          currentTurn &&
          currentTurn.items.filter((item) => sameInput(item, input)).length <=
            previousCount
        ) {
          // 等待期间快照可能替换整轮，确认后只补回尚未由真实事件回填的输入。
          currentTurn.items.push({ ...input, status: 'submitted' })

          contentRevision.value++
        }

        current.value.updatedAt = Math.floor(Date.now() / 1000)

        useProjectStore().upsert(current.value, true)
      }

      return true
    } catch (cause) {
      if (ticket === revision || current.value?.id === thread.id) {
        const currentTurn =
          current.value?.id === thread.id
            ? current.value.turns.find((item) => item.id === expectedTurnId)
            : undefined
        const placeholderIndex =
          currentTurn?.items.findIndex((item) => item.id === input.id) ?? -1

        if (currentTurn && placeholderIndex >= 0) {
          stateRevision++

          currentTurn.items.splice(placeholderIndex, 1)

          contentRevision.value++
        }

        report(cause)
      }

      return false
    } finally {
      if (operationTicket === operationRevision) {
        steering.value = false
      }
    }
  }

  /** 静默同步当前会话，不切换加载状态，也不覆盖请求期间的用户操作或实时事件。
   * @param resume 是否尝试恢复可写订阅；归档始终只读取历史快照。
   */
  async function refresh(resume = true) {
    const thread = current.value

    if (
      !thread ||
      opening.value ||
      sending.value ||
      steering.value ||
      interrupting.value ||
      approvalBusy.value ||
      questionBusy.value
    ) {
      return false
    }
    const ticket = revision
    const state = stateRevision
    const sequence = ++snapshotSequence
    const executionRevision = thread.executionRevision

    try {
      const result =
        resume && !thread.archived
          ? await resumeThread(thread.projectId, thread.id)
          : await transport.request<{
              thread: RemoteConversation
              activeTurnId: string
              compacting?: boolean
              approvals: RemoteApproval[]
              questions?: RemoteInputRequest[]
              promptQueue?: RemotePromptQueue
            }>(thread.archived ? 'thread.archiveRead' : 'thread.read', {
              historyLimit: conversationHistoryLimit(thread.archived),
              projectId: thread.projectId,
              threadId: thread.id,
            })

      if (
        ticket !== revision ||
        sequence !== snapshotSequence ||
        executionRevision !== thread.executionRevision ||
        (result.thread.executionRevision ?? 0) < (executionRevision ?? 0) ||
        current.value !== thread
      ) {
        return false
      }

      if (state !== stateRevision) {
        // 实时输出使正文快照失效，但恢复订阅已确认可写时仍解除旧只读状态。
        if (resume && !thread.archived && result.thread.readOnly === false) {
          thread.readOnly = false
        }

        return false
      }

      settleSnapshot(result)

      mergeSnapshot(result.thread)

      questions.value = result.questions || []

      if (result.promptQueue) {
        updatePromptQueue(result.promptQueue)
      }

      activeTurnId.value = result.activeTurnId

      if (!thread.archived) {
        if (result.activeTurnId) {
          markTurnRunning(thread.id, result.activeTurnId)
        } else if (result.thread.running === false && !result.compacting) {
          useProjectStore().setRunning(thread.id, false)
        }
      }

      if (typeof result.compacting === 'boolean') {
        compactingRequested.value = result.compacting
      }

      if (
        result.compacting !== true &&
        !result.activeTurnId &&
        ['completed', 'failed', 'interrupted'].includes(
          result.thread.turns[result.thread.turns.length - 1]?.status || '',
        )
      ) {
        compactingRequested.value = false
      }

      const approvals = useApprovalStore()

      if (!sameSnapshot(approvals.queue, result.approvals)) {
        approvals.queue = result.approvals
      }

      if (isWorkspaceBusyError(error.value)) {
        error.value = ''
      }

      return true
    } catch (cause) {
      if (
        ticket === revision &&
        state === stateRevision &&
        sequence === snapshotSequence &&
        executionRevision === thread.executionRevision &&
        !(cause instanceof Error && isWorkspaceBusyError(cause.message))
      ) {
        report(cause)
      }

      return false
    }
  }

  /** 用已确认的活动任务标识同步侧栏，已结束的任务由项目状态过滤。
   * @param threadId 任务所属的会话标识。
   * @param turnId 活动任务标识，空值表示没有可确认的活动任务。
   */
  function markTurnRunning(threadId: string, turnId: string) {
    if (turnId) {
      useProjectStore().applyStatus(
        { threadId, turnId, running: true },
        threadId,
      )
    }
  }

  /** 电脑明确确认空闲后收尾旧压缩记录，避免历史标记再次锁住输入与发送。
   * @param snapshot 通过竞态检查的当前会话回填。
   */
  function settleSnapshot(snapshot: {
    thread: RemoteConversation
    activeTurnId: string
    compacting?: boolean
  }) {
    if (
      snapshot.compacting !== false ||
      snapshot.activeTurnId ||
      snapshot.thread.running === true
    ) {
      return
    }

    for (const turn of snapshot.thread.turns) {
      if (['starting', 'inProgress'].includes(turn.status)) {
        turn.status = 'completed'
      }

      for (const item of turn.items) {
        if (item.type === 'contextCompaction') {
          item.status = 'completed'
        }
      }
    }
  }

  /** 只读会话定时重试恢复订阅，原占用释放后自动可写，归档始终只读。 */
  async function refreshReadOnly() {
    if (current.value?.readOnly) {
      await refresh()
    }
  }

  /** 原位合并快照，未变化的任务和消息保留对象引用及组件内部状态。
   * @param incoming 电脑返回的当前会话快照。
   */
  function mergeSnapshot(incoming: RemoteConversation) {
    const thread = current.value!

    preserveMessages(incoming, thread, true)
    const turns = incoming.archived
      ? incoming.turns
      : incoming.turns.slice(-CONVERSATION_HISTORY_LIMIT)

    if (!sameSnapshot(thread.turns, turns)) {
      thread.turns = turns

      cachedTurn = undefined

      cachedItem = undefined

      contentRevision.value++
    }

    for (const key of Object.keys(incoming) as (keyof RemoteConversation)[]) {
      if (key !== 'turns' && !sameSnapshot(thread[key], incoming[key])) {
        Object.assign(thread, { [key]: incoming[key] })
      }
    }
  }

  /** 中断当前任务，保留已生成的消息。 */
  async function stop() {
    const thread = current.value

    if (!thread || opening.value || !activeTurnId.value || interrupting.value) {
      return
    }

    const ticket = revision
    const operationTicket = operationRevision

    stateRevision++

    interrupting.value = true

    try {
      await interruptTurn(thread.projectId, thread.id, activeTurnId.value)
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }
    } finally {
      if (operationTicket === operationRevision) {
        interrupting.value = false
      }
    }
  }

  /**
   * 回答当前会话的命令或文件审批。
   * @param approval 要处理的审批对象。
   * @param decision 允许本次操作或拒绝本次操作。
   */
  async function approve(
    approval: RemoteApproval,
    decision: 'accept' | 'decline',
  ) {
    const thread = current.value

    if (!thread || opening.value || approvalBusy.value) {
      return
    }

    const ticket = revision
    const operationTicket = operationRevision

    stateRevision++

    approvalBusy.value = approval.id

    try {
      await transport.request('approval.response', {
        projectId: thread.projectId,
        threadId: thread.id,
        id: approval.id,
        decision,
      })

      if (ticket === revision) {
        useApprovalStore().remove(approval.id)
      }
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }
    } finally {
      if (operationTicket === operationRevision) {
        approvalBusy.value = ''
      }
    }
  }

  /**
   * 应用规范化事件，按任务与消息标识增量更新。
   * @param message 电脑代理发来的业务事件。
   */
  function applyEvent(message: RemoteMessage) {
    const payload = message.payload as TurnEvent
    const thread = current.value

    if (
      !thread ||
      message.action === 'soul.activity' ||
      payload.threadId !== thread.id
    ) {
      return
    }

    // 查询快照附带的列表状态不改变当前会话，避免通知使随后返回的快照失效。
    if (
      message.action === 'thread.status' &&
      !payload.status &&
      !payload.turnId
    ) {
      return
    }

    stateRevision++

    if (message.action === 'thread.knowledgeScope') {
      thread.knowledgeScope = payload.knowledgeScope

      return
    }

    if (message.action === 'thread.agent') {
      if (typeof payload.agentId === 'string') {
        thread.agentId = payload.agentId
      }

      return
    }

    if (message.action === 'thread.permission') {
      if (
        payload.permissionMode === 'full' ||
        payload.permissionMode === 'ask'
      ) {
        thread.permissionMode = payload.permissionMode
      }

      return
    }

    if (message.action === 'promptQueue.updated') {
      updatePromptQueue(message.payload as RemotePromptQueue)

      return
    }

    if (message.action === 'input.request') {
      const request = message.payload as RemoteInputRequest

      if (!questions.value.some((item) => item.id === request.id)) {
        questions.value.push(request)
      }

      contentRevision.value++

      return
    }

    if (message.action === 'input.resolved') {
      questions.value = questions.value.filter((item) => item.id !== payload.id)

      contentRevision.value++

      return
    }

    if (message.action === 'thread.compacted') {
      compactingRequested.value = false

      for (const turn of thread.turns) {
        if (!payload.turnId || turn.id === payload.turnId) {
          for (const item of turn.items) {
            if (item.type === 'contextCompaction') {
              item.status = 'completed'
            }
          }
        }
      }

      contentRevision.value++

      return
    }

    if (message.action === 'thread.status') {
      if (
        payload.running === false &&
        [
          'idle',
          'systemError',
          'notLoaded',
          'completed',
          'failed',
          'interrupted',
        ].includes(payload.status || '')
      ) {
        void refresh()
      }

      return
    }

    if (message.action === 'approval.request') {
      useApprovalStore().add(message.payload as RemoteApproval)

      return
    }

    if (message.action === 'approval.resolved') {
      useApprovalStore().remove(payload.id || '')

      return
    }

    if (message.action === 'thread.context') {
      thread.context = payload.context || null

      return
    }

    if (message.action === 'turn.error') {
      const turnId = payload.turnId || activeTurnId.value

      if (
        payload.turnId &&
        activeTurnId.value &&
        payload.turnId !== activeTurnId.value
      ) {
        return
      }
      let turn = thread.turns.find((entry) => entry.id === turnId)

      if (payload.willRetry === true && turnId) {
        if (!turn) {
          thread.turns.push({ id: turnId, status: 'inProgress', items: [] })

          turn = thread.turns[thread.turns.length - 1]
        }
        const previous = turn.items.find((item) => item.type === 'retry')
        const count =
          Number.isSafeInteger(payload.retryAttempt) &&
          payload.retryAttempt! > 0
            ? payload.retryAttempt!
            : Number(previous?.text.match(new RegExp('\\d+'))?.[0] || 0) + 1

        mergeItem(turn, {
          id: 'retry:' + turnId,
          type: 'retry',
          text: '正在重试 ' + count,
          status: 'inProgress',
        })

        contentRevision.value++

        return
      }
      const retry = turn?.items.find((item) => item.type === 'retry')

      if (retry) {
        retry.status = 'failed'

        retry.text = '重试失败：' + (payload.message || '执行失败')
      }

      compactingRequested.value = false

      error.value = payload.message || '执行失败'

      return
    }

    if (message.action === 'turn.diff') {
      const latestTurnId = thread.turns[thread.turns.length - 1]?.id

      if (payload.turnId && latestTurnId && payload.turnId !== latestTurnId) {
        return
      }

      diff.value = typeof payload.diff === 'string' ? payload.diff : ''

      contentRevision.value++

      return
    }

    if (message.action === 'turn.knowledgeCitations') {
      const turn = thread.turns.find((entry) => entry.id === payload.turnId)

      if (turn && payload.citations) {
        turn.knowledgeCitations = payload.citations

        contentRevision.value++
      }

      return
    }

    // 其他业务事件也可能携带轮次标识，只有轮次和输出事件能创建聊天记录。
    if (
      message.action !== 'turn.started' &&
      message.action !== 'turn.completed' &&
      !(message.action === 'turn.item' && payload.item) &&
      !(message.action === 'turn.delta' && payload.itemId)
    ) {
      return
    }

    const turnId = payload.turn?.id || payload.turnId

    if (!turnId) {
      return
    }

    let turn =
      cachedTurn?.id === turnId
        ? cachedTurn
        : thread.turns.find((item) => item.id === turnId)

    if (
      message.action === 'turn.started' &&
      turn &&
      ['completed', 'failed', 'interrupted'].includes(turn.status)
    ) {
      return
    }

    if (!turn) {
      turn = { id: turnId, status: 'inProgress', items: [] }

      thread.turns.push(turn)

      thread.turns = thread.turns.slice(-CONVERSATION_HISTORY_LIMIT)

      turn = thread.turns[thread.turns.length - 1]
    }

    if (cachedTurn !== turn) {
      cachedItem = undefined
    }

    cachedTurn = turn

    contentRevision.value++

    const retry = turn.items.find(
      (item) => item.type === 'retry' && item.status === 'inProgress',
    )

    if (
      retry &&
      (message.action === 'turn.completed' ||
        (message.action === 'turn.delta' &&
          ['agentMessage', 'reasoning'].includes(payload.type || '')) ||
        (message.action === 'turn.item' &&
          ['agentMessage', 'reasoning'].includes(payload.item?.type || '')))
    ) {
      const failed =
        message.action === 'turn.completed' &&
        ['failed', 'interrupted'].includes(payload.turn?.status || '')

      retry.status = failed ? 'failed' : 'completed'

      retry.text = failed
        ? payload.turn?.status === 'interrupted'
          ? '重试已停止'
          : '重试失败'
        : '重试成功'
    }

    if (payload.turn?.execution) {
      turn.execution = { ...payload.turn.execution }
    }

    if (payload.turn?.knowledgeCitations) {
      turn.knowledgeCitations = payload.turn.knowledgeCitations
    }

    if (message.action === 'turn.started') {
      thread.running = true

      if (turn.execution?.provider) {
        thread.sourceProvider = turn.execution.provider
      }

      if (activeTurnId.value !== turnId) {
        diff.value = ''
      }

      activeTurnId.value = turnId

      turn.status = 'inProgress'

      turn.startedAt = payload.turn?.startedAt ?? turn.startedAt ?? Date.now()
    } else if (message.action === 'turn.completed') {
      const wasCompacting = compacting.value

      compactingRequested.value = false

      turn.status = payload.turn?.status || 'completed'

      turn.error = payload.turn?.error

      turn.startedAt = payload.turn?.startedAt ?? turn.startedAt

      turn.completedAt =
        payload.turn?.completedAt ?? turn.completedAt ?? Date.now()

      turn.durationMs = payload.turn?.durationMs ?? turn.durationMs

      if (payload.turn?.items.length) {
        for (const item of payload.turn.items) {
          mergeItem(turn, item)
        }
      }

      cachedItem = undefined

      if (activeTurnId.value === turnId) {
        activeTurnId.value = ''
      }

      thread.running =
        Boolean(activeTurnId.value) ||
        thread.turns.some((entry) =>
          ['starting', 'inProgress'].includes(entry.status),
        )

      useApprovalStore().clear()

      questions.value = []

      if (wasCompacting && turn.status === 'completed') {
        notify.success('上下文已压缩')
      }
    } else if (message.action === 'turn.item' && payload.item) {
      cachedItem = undefined

      mergeItem(turn, payload.item)

      if (
        payload.item.type === 'contextCompaction' &&
        payload.item.status === 'completed'
      ) {
        compactingRequested.value = false
      }
    } else if (message.action === 'turn.delta' && payload.itemId) {
      let item =
        cachedItem?.id === payload.itemId
          ? cachedItem
          : turn.items.find((item) => item.id === payload.itemId)

      if (!item) {
        item = {
          id: payload.itemId,
          type: payload.type || 'agentMessage',
          text: '',
        }

        turn.items.push(item)

        // 使用响应式对象，避免缓存原始对象导致后续增量无法触发视图更新。
        item = turn.items[turn.items.length - 1]
      }

      cachedItem = item

      item.text += payload.delta || ''
    }
  }

  /** 按真实标识更新消息，已确认的输入占位项原位替换以保持引导顺序。
   * @param turn 消息所属的任务。
   * @param item CLI 回填的真实消息。
   */
  function mergeItem(turn: RemoteTurn, item: RemoteItem) {
    const index = turn.items.findIndex((existing) => existing.id === item.id)

    if (index >= 0) {
      turn.items[index] = preserveItemText(
        item,
        turn.items[index],
        ['starting', 'inProgress'].includes(turn.status),
      )

      return
    }
    const placeholder =
      item.type === 'userMessage'
        ? turn.items.findIndex(
            (existing) =>
              (existing.id === 'user_' + turn.id ||
                existing.id.startsWith('steer_')) &&
              sameInput(existing, item),
          )
        : -1

    if (placeholder >= 0) {
      turn.items[placeholder] = item
    } else {
      turn.items.push(item)
    }
  }

  /** 清除已翻阅的历史，并隔离上一个会话的迟到响应。
   * @param cursor 当前会话首屏返回的历史位置。
   * @param reduced 首屏是否简化了超长轮次。
   */
  function resetHistory(cursor?: string | null, reduced = false) {
    historyRequest = undefined

    olderTurns.value = []

    historyCursor.value = cursor ?? null

    historyReduced.value = reduced

    loadingOlder.value = false
  }

  /** 向当前会话前面追加一页，保留已经收到的实时消息。 */
  async function loadOlderHistory() {
    const thread = current.value
    const cursor = historyCursor.value

    if (!thread || !cursor || opening.value || loadingOlder.value) {
      return
    }
    const request = Symbol()

    historyRequest = request

    loadingOlder.value = true

    try {
      const page = await readOlderHistory(thread, cursor)

      if (historyRequest !== request || current.value !== thread) {
        return
      }
      const known = new Set(
        [...olderTurns.value, ...thread.turns].map((turn) => turn.id),
      )

      olderTurns.value = [
        ...page.thread.turns.filter((turn) => !known.has(turn.id)),
        ...olderTurns.value,
      ]

      historyCursor.value =
        page.historyCursor === cursor ? null : (page.historyCursor ?? null)

      historyReduced.value ||= page.historyReduced === true

      return true
    } catch (cause) {
      if (historyRequest === request) {
        notify.error(
          cause instanceof Error ? cause.message : '读取更早历史失败，请重试',
        )
      }
    } finally {
      if (historyRequest === request) {
        loadingOlder.value = false
      }
    }
  }

  /** 切换电脑时清空当前会话和异步操作状态。 */
  function reset() {
    revision++

    resetPendingOperations()

    compactingRequested.value = false

    current.value = null

    resetHistory()

    cachedTurn = undefined

    cachedItem = undefined

    contentRevision.value++

    activeTurnId.value = ''

    questions.value = []

    promptQueue.value = null

    sending.value = false

    opening.value = false

    error.value = ''

    diff.value = ''

    useApprovalStore().clear()
  }

  /** 应用有序队列快照，延迟响应不能覆盖较新的推送。
   * @param snapshot 电脑返回的队列及去重标识。
   */
  function updatePromptQueue(snapshot: RemotePromptQueue) {
    if (
      snapshot.threadId === current.value?.id &&
      (!promptQueue.value ||
        snapshot.instanceId !== promptQueue.value.instanceId ||
        snapshot.revision >= promptQueue.value.revision)
    ) {
      promptQueue.value = snapshot

      const provider = snapshot.entries[0]?.provider

      if (
        provider &&
        !busy.value &&
        !current.value.running &&
        !current.value.turns.some((turn) =>
          ['starting', 'inProgress'].includes(turn.status),
        )
      ) {
        current.value.sourceProvider = provider
      }
    }
  }

  /** 在会话内回答结构化问题，不改变主输入框草稿。
   * @param request 要回答的仍有效问题。
   * @param answers 问题标识到已选择或填写答案的映射。
   */
  async function answer(
    request: RemoteInputRequest,
    answers: Record<string, { answers: string[] }>,
  ) {
    const thread = current.value
    const ticket = revision

    if (
      !thread ||
      opening.value ||
      thread.readOnly ||
      compacting.value ||
      applicationLocked.value ||
      questionBusy.value ||
      !questions.value.some((item) => item.id === request.id)
    ) {
      return false
    }
    const operationTicket = operationRevision

    stateRevision++

    questionBusy.value = request.id

    try {
      await transport.request('input.response', {
        projectId: thread.projectId,
        threadId: thread.id,
        id: request.id,
        answers,
      })

      if (ticket === revision) {
        questions.value = questions.value.filter(
          (item) => item.id !== request.id,
        )

        contentRevision.value++
      }

      return true
    } catch (cause) {
      if (ticket === revision) {
        report(cause)
      }

      return false
    } finally {
      if (operationTicket === operationRevision) {
        questionBusy.value = ''
      }
    }
  }

  return {
    olderTurns,
    historyCursor,
    historyReduced,
    loadingOlder,
    loadOlderHistory,
    current,
    permissionBusy,
    setPermission,
    activeTurnId,
    questions,
    questionBusy,
    promptQueue,
    updatePromptQueue,
    answer,
    opening,
    sending,
    steering,
    interrupting,
    compacting,
    automaticallyCompacting,
    compact,
    refreshReadOnly,
    refresh,
    invalidateSnapshot,
    error,
    diff,
    approvalBusy,
    busy,
    canCompact,
    contentRevision,
    create,
    open,
    send,
    steer,
    steerQueued,
    stop,
    approve,
    applyEvent,
    reset,
  }
})
