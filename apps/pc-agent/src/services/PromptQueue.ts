import { writePrivateJson } from './privateJson'
import { userSettings } from './UserSettings'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isModelLimit } from '@coder/protocol/modelLimit'
import type {
  RemotePromptQueue,
  RemoteQueuedPrompt,
  RemoteUserSettings,
} from '@coder/protocol/remote'

export interface AgentQueuedPrompt extends RemoteQueuedPrompt {
  settings: RemoteUserSettings
  knowledgeContext?: string
  soulCitationOffset?: number
  ragHistory?: string[]
  resumeAfterCompletion?: boolean
  resumeOnModelChange?: boolean
}

interface PromptReceipt {
  id: string
  threadId: string
  projectId: string
  taken?: RemoteQueuedPrompt
}

/** PC 负责排队和调度，移动端断线不改变队列；写盘失败时不接受新操作。 */
export class PromptQueue {
  private entries: AgentQueuedPrompt[] = []
  private receipts: PromptReceipt[] = []
  private revision = 0
  private instanceId = randomUUID()
  private draining = new Set<string>()
  private waiting = new Map<
    string,
    {
      turnId?: string
      completed: Set<string>
      finishCompaction?: (error?: string) => void
    }
  >()
  private blocked = new Set<string>()
  private executions = new Map<
    string,
    Pick<AgentQueuedPrompt, 'model' | 'effort' | 'fast'>
  >()

  /** 读取私有队列，重启后先暂停，避免重放未确认的任务。
   * @param path 私有存储文件；测试可省略使用内存。
   * @param changed 向订阅端推送最新队列。
   * @param ready 判断会话是否空闲且允许提交。
   * @param submit 在电脑上启动一条任务。
   */
  constructor(
    private path: string | undefined,
    private changed: (snapshot: RemotePromptQueue) => void,
    private ready: (threadId: string) => boolean,
    private submit: (entry: AgentQueuedPrompt) => Promise<unknown>,
  ) {
    if (path && existsSync(path)) {
      const saved = JSON.parse(readFileSync(path, 'utf8')) as {
        entries: AgentQueuedPrompt[]
        receipts: PromptReceipt[]
      }

      if (
        !Array.isArray(saved.entries) ||
        !Array.isArray(saved.receipts) ||
        saved.entries.length > 200 ||
        saved.entries.some(
          (entry) =>
            !entry ||
            typeof entry.id !== 'string' ||
            typeof entry.threadId !== 'string' ||
            typeof entry.projectId !== 'string' ||
            typeof entry.text !== 'string' ||
            !Array.isArray(entry.attachments) ||
            !entry.settings,
        ) ||
        saved.receipts.some(
          (entry) =>
            !entry ||
            typeof entry.id !== 'string' ||
            typeof entry.threadId !== 'string' ||
            typeof entry.projectId !== 'string',
        )
      ) {
        throw new Error('电脑引导队列存储损坏，请检查原文件后重启代理')
      }

      this.entries = saved.entries.map((entry) => ({
        ...entry,
        resumeAfterCompletion: false,
        resumeOnModelChange: false,
        status: 'error',
        error: '电脑代理已重启，请核对会话后手动继续，避免重复发送',
      }))

      this.receipts = saved.receipts
    }
  }

  /** 返回不含发信设置的队列快照。
   * @param threadId 目标会话。
   */
  snapshot(threadId: string): RemotePromptQueue {
    return {
      threadId,
      revision: this.revision,
      instanceId: this.instanceId,
      acceptedIds: this.receipts
        .filter((entry) => entry.threadId === threadId)
        .slice(-2000)
        .map((entry) => entry.id),
      entries: this.entries
        .filter((entry) => entry.threadId === threadId)
        .map((entry) => ({
          id: entry.id,
          projectId: entry.projectId,
          threadId: entry.threadId,
          text: entry.text,
          model: entry.model,
          effort: entry.effort,
          fast: entry.fast,
          attachments: entry.attachments,
          status: entry.status,
          error: entry.error,
          ...(entry.kind && { kind: entry.kind }),
          ...(entry.movingToNewThread && { movingToNewThread: true }),
          ...(entry.executionTarget && {
            executionTarget: entry.executionTarget,
          }),
        })),
    }
  }

  /** 返回所有仍待发送的引导标识，供手机重连后释放本地缓存。 */
  pendingIds() {
    return this.entries.map((entry) => entry.id)
  }

  /** 判断会话中是否已有待执行或正在执行的压缩任务。
   * @param threadId 当前会话。
   */
  hasCompaction(threadId: string) {
    return this.entries.some(
      (entry) => entry.threadId === threadId && entry.kind === 'compact',
    )
  }

  /** 关联压缩运行事件，避免旧任务结束时提前推进队列。
   * @param threadId 当前会话。
   * @param turnId CLI 报告的任务标识。
   */
  compactionTurn(threadId: string, turnId?: string) {
    const waiting = this.waiting.get(threadId)

    if (waiting?.finishCompaction && turnId) {
      waiting.turnId ??= turnId
    }

    return waiting?.finishCompaction ? waiting.turnId || '' : undefined
  }

  /** CLI 提前退出或报告错误时，保留已接收的压缩请求。
   * @param threadId 当前会话。
   * @param error CLI 错误信息。
   */
  failCompaction(threadId: string, error: string) {
    this.waiting.get(threadId)?.finishCompaction?.(error)
  }

  /** 在当前队尾保存一次压缩操作，允许使用相同标识重试提交。
   * @param threadId 已校验归属的会话。
   * @param projectId 会话所属项目。
   * @param id 客户端提交标识。
   */
  enqueueCompaction(threadId: string, projectId: string, id: string) {
    return {
      ...this.enqueue({
        id,
        threadId,
        projectId,
        kind: 'compact',
        text: '压缩上下文',
        attachments: [],
        settings: userSettings(undefined),
        status: 'pending',
        error: '',
      }),
      acceptedId: id,
    }
  }

  /** 找到仍可交给原会话处理的第一条引导。
   * @param threadId 条目所属会话。
   * @param entries 已保存的队列或待保存的新顺序。
   */
  private first(threadId: string, entries = this.entries) {
    return entries.find(
      (entry) =>
        entry.threadId === threadId &&
        !entry.movingToNewThread &&
        !entry.executionTarget,
    )
  }

  /** 将原会话的暂停状态保留在下一条可发送内容上。
   * @param entries 移出当前条目后的队列。
   * @param entry 移出的条目。
   * @param resumeAfterCompletion 是否允许原任务正常结束后恢复。
   */
  private carryPause(
    entries: AgentQueuedPrompt[],
    entry: AgentQueuedPrompt,
    resumeAfterCompletion = true,
  ) {
    const first = this.first(entry.threadId, entries)

    return first?.status === 'pending'
      ? entries.map((item) =>
          item === first
            ? {
                ...item,
                status: 'error' as const,
                error: '队列已暂停，请确认后继续',
                resumeAfterCompletion,
                resumeOnModelChange: entry.resumeOnModelChange,
              }
            : item,
        )
      : entries
  }

  /** 同步待发送内容的执行配置，模型切换确认后恢复可重试的失败内容。
   * @param threadId 已验证的会话标识。
   * @param execution 已校验的模型、推理档位和 Fast 配置。
   * @param resume 是否恢复可重试的失败条目，limit 只恢复明确限额拒绝的条目。
   */
  selectExecution(
    threadId: string,
    execution: Pick<AgentQueuedPrompt, 'model' | 'effort' | 'fast'>,
    resume: boolean | 'limit' = false,
  ) {
    if (
      (execution.model !== undefined && typeof execution.model !== 'string') ||
      (execution.effort !== undefined &&
        typeof execution.effort !== 'string') ||
      (execution.fast !== undefined && typeof execution.fast !== 'boolean')
    ) {
      throw new Error('队列模型配置无效')
    }

    this.save(
      this.entries.map((entry) => {
        if (
          entry.threadId !== threadId ||
          entry.kind === 'compact' ||
          entry.status === 'sending' ||
          entry.executionTarget ||
          entry.movingToNewThread
        ) {
          return entry
        }

        const retry =
          entry.resumeOnModelChange &&
          (resume === true || (resume === 'limit' && isModelLimit(entry.error)))

        return {
          ...entry,
          model: execution.model,
          effort: execution.effort,
          fast: execution.fast,
          ...(retry && {
            status: 'pending' as const,
            error: '',
            resumeAfterCompletion: false,
            resumeOnModelChange: false,
          }),
        }
      }),
    )

    if (resume) {
      this.executions.set(threadId, { ...execution })
    }

    if (resume && this.first(threadId)?.status === 'pending') {
      this.blocked.delete(threadId)
    }

    const snapshot = this.snapshot(threadId)

    this.changed(snapshot)

    if (resume) {
      this.wake(threadId)
    }

    return this.snapshot(threadId)
  }

  /** 查询同一提交标识是否已经被接受。
   * @param id 客户端稳定生成的提交标识。
   * @param threadId 目标会话。
   * @param projectId 所属项目。
   */
  accepted(id: string, threadId: string, projectId: string) {
    const receipt = this.receipts.find((entry) => entry.id === id)

    if (
      receipt &&
      (receipt.threadId !== threadId || receipt.projectId !== projectId)
    ) {
      throw new Error('引导提交标识与会话不匹配')
    }

    return Boolean(receipt)
  }

  /** 原子保存队列和去重记录。
   * @param entries 新的队列状态。
   * @param receipts 新的接受记录。
   */
  private save(entries = this.entries, receipts = this.receipts) {
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true })

      writePrivateJson(this.path, { entries, receipts })
    }

    this.entries = entries

    this.receipts = receipts

    this.revision++
  }

  /** 确认接收后让电脑接管内容，同一标识重试只返回快照。
   * @param entry 已验证归属、内容和附件的输入。
   */
  enqueue(entry: AgentQueuedPrompt) {
    if (this.accepted(entry.id, entry.threadId, entry.projectId)) {
      return this.snapshot(entry.threadId)
    }

    if (entry.kind === 'compact' && this.hasCompaction(entry.threadId)) {
      throw new Error('压缩上下文已在队列中')
    }

    if (
      this.entries.length >= 200 ||
      this.snapshot(entry.threadId).entries.length >= 20
    ) {
      throw new Error('电脑队列已满，每个会话最多保留 20 条待发送内容')
    }

    const accepted =
      this.blocked.has(entry.threadId) && !this.first(entry.threadId)
        ? {
            ...entry,
            status: 'error' as const,
            error: '上一任务已停止或失败，请确认后继续队列',
          }
        : entry

    this.save(
      [...this.entries, accepted],
      [
        ...this.receipts,
        { id: entry.id, projectId: entry.projectId, threadId: entry.threadId },
      ],
    )

    this.changed(this.snapshot(entry.threadId))

    this.wake(entry.threadId)

    return this.snapshot(entry.threadId)
  }

  /** 将引导上移一位，拒绝过期位置且不恢复暂停队列。
   * @param threadId 已校验访问权限的当前会话。
   * @param id 要移动的条目标识。
   * @param targetId 点击时的上一条引导，用于检测并发修改。
   */
  move(threadId: string, id: string, targetId: unknown) {
    if (typeof targetId !== 'string' || !targetId || targetId.length > 128) {
      throw new Error('请选择有效的上一条引导')
    }

    const current = this.entries.filter((entry) => entry.threadId === threadId)
    const index = current.findIndex((entry) => entry.id === id)
    const target = current[index - 1]
    const entry = current[index]

    if (index < 0 || !target || target.id !== targetId) {
      throw new Error('引导顺序已变化，请按最新列表重新调整')
    }

    if (entry.status === 'sending' || target.status === 'sending') {
      throw new Error('正在发送的内容不能调整位置')
    }

    const first = this.first(threadId)
    const paused = first?.status === 'error'

    const next = [...this.entries]
    const sourceIndex = next.indexOf(entry)
    const targetIndex = next.indexOf(target)

    next[sourceIndex] = target

    next[targetIndex] =
      target === first &&
      paused &&
      entry.status === 'pending' &&
      !entry.movingToNewThread &&
      !entry.executionTarget
        ? {
            ...entry,
            status: 'error',
            error: '队列已暂停，请确认后继续',
            resumeAfterCompletion: first.resumeAfterCompletion,
          }
        : entry

    this.save(next)

    if (paused) {
      this.blocked.add(threadId)
    }

    const snapshot = this.snapshot(threadId)

    this.changed(snapshot)

    return snapshot
  }

  /** 删除或重新启用一个条目，正在提交的条目不可修改。
   * @param threadId 当前会话。
   * @param id 目标条目标识。
   * @param retry 是否继续该条目及后续队列。
   * @param taken 交回输入框的内容快照，与删除一起保存以支持响应丢失后的重试。
   * @param finishingExecution 目标接入已确认接收，可移除已预留的条目。
   */
  update(
    threadId: string,
    id: string,
    retry: boolean,
    taken?: RemoteQueuedPrompt,
    finishingExecution = false,
  ) {
    const entry = this.entries.find(
      (item) => item.id === id && item.threadId === threadId,
    )

    if (
      !entry ||
      entry.status === 'sending' ||
      (retry && entry.movingToNewThread) ||
      (entry.executionTarget && !finishingExecution)
    ) {
      throw new Error('该引导已开始发送或不在队列中，请刷新后查看')
    }

    const paused =
      !entry.movingToNewThread &&
      !entry.executionTarget &&
      (this.blocked.has(threadId) || entry.status === 'error')
    let next = retry
      ? this.entries.map((item) =>
          item === entry
            ? {
                ...item,
                status: 'pending' as const,
                error: '',
                resumeAfterCompletion: false,
                resumeOnModelChange: false,
              }
            : item,
        )
      : this.entries.filter((item) => item !== entry)

    if (!retry && paused) {
      next = this.carryPause(next, entry)
    }

    this.save(
      next,
      taken
        ? this.receipts.map((receipt) =>
            receipt.id === id && receipt.threadId === threadId
              ? { ...receipt, taken }
              : receipt,
          )
        : this.receipts,
    )

    if (retry) {
      this.blocked.delete(threadId)
    } else if (paused) {
      this.blocked.add(threadId)
    }

    if (!this.first(threadId, next)) {
      this.executions.delete(threadId)
    }

    this.changed(this.snapshot(threadId))

    if (retry || entry.movingToNewThread) {
      this.wake(threadId)
    }

    return this.snapshot(threadId)
  }

  /** 原位修改待发送文字，附件、顺序和暂停状态不变；拒绝覆盖其他客户端的新编辑。
   * @param threadId 当前会话。
   * @param id 待编辑条目。
   * @param text 新文字。
   * @param expectedText 打开编辑器时的原始文字。
   */
  edit(threadId: string, id: string, text: string, expectedText: string) {
    const entry = this.entries.find(
      (item) => item.id === id && item.threadId === threadId,
    )

    if (!entry || entry.kind === 'compact' || entry.status === 'sending') {
      throw new Error('该内容已开始发送或不在队列中，请刷新后查看')
    }

    if (
      entry.movingToNewThread ||
      entry.executionTarget ||
      entry.text !== expectedText
    ) {
      throw new Error('该内容已被其他客户端修改，请关闭编辑框后重新编辑')
    }

    if ((!text.trim() && !entry.attachments.length) || text.length > 50000) {
      throw new Error('请输入文字或保留附件，文字最多 50000 字符')
    }

    this.save(
      this.entries.map((item) => (item === entry ? { ...item, text } : item)),
    )

    this.changed(this.snapshot(threadId))

    return this.snapshot(threadId)
  }

  /** 将未发送的电脑条目交回输入框，校验原文避免覆盖并发编辑。
   * @param threadId 条目所属会话。
   * @param id 要取回的条目标识。
   * @param expectedText 手机读取附件前的原始文字。
   * @param mode 转移到新会话时，先保留原内容，目标确认后再移除。
   */
  take(
    threadId: string,
    id: string,
    expectedText: string,
    mode?: 'reserve' | 'finish',
  ) {
    const previous = this.receipts.find(
      (receipt) => receipt.id === id && receipt.threadId === threadId,
    )?.taken

    if (mode !== 'reserve' && previous?.text === expectedText) {
      return { entry: previous, queue: this.snapshot(threadId) }
    }

    const entry = this.entries.find(
      (item) => item.id === id && item.threadId === threadId,
    )

    if (!entry || entry.kind === 'compact' || entry.status === 'sending') {
      throw new Error('该引导已开始发送或已移除，请刷新后查看')
    }

    if (entry.text !== expectedText) {
      throw new Error('该内容已被其他客户端修改，请重新编辑')
    }

    if (entry.executionTarget) {
      throw new Error('这条引导正在切换模型，请点击继续重试')
    }

    const taken = this.snapshot(threadId).entries.find(
      (item) => item.id === id,
    )!

    if (mode === 'reserve') {
      if (!entry.movingToNewThread) {
        const paused =
          this.blocked.has(threadId) ||
          (entry === this.first(threadId) && entry.status === 'error')
        const next = this.entries.map((item) =>
          item === entry
            ? {
                ...item,
                movingToNewThread: true,
                status: 'error' as const,
                error: '',
                resumeAfterCompletion: false,
                resumeOnModelChange: false,
              }
            : item,
        )

        this.save(
          paused
            ? this.carryPause(next, entry, entry.resumeAfterCompletion === true)
            : next,
        )

        if (paused) {
          this.blocked.add(threadId)
        }

        this.changed(this.snapshot(threadId))

        this.wake(threadId)
      }

      return { entry: taken, queue: this.snapshot(threadId) }
    }

    if (entry.movingToNewThread && mode !== 'finish') {
      throw new Error('请用左侧图标继续发送到新会话')
    }

    if (mode === 'finish' && !entry.movingToNewThread) {
      throw new Error('待发送内容未预留给新会话')
    }

    const queue = this.update(threadId, id, false, taken)

    return { entry: taken, queue }
  }

  /** 为目标接入保留原文和附件，只在目标确认接收后删除原条目。
   * @param threadId 条目所属会话。
   * @param id 待转交引导。
   * @param expectedText 调用时看到的文字。
   * @param target 目标接入对应的会话绑定。
   * @param finish 目标是否已经确认接收。
   */
  transferExecution(
    threadId: string,
    id: string,
    expectedText: string,
    target: string,
    finish: boolean,
  ) {
    const entry = this.entries.find(
      (item) => item.threadId === threadId && item.id === id,
    )

    if (
      !entry &&
      finish &&
      this.receipts.some(
        (receipt) => receipt.id === id && receipt.threadId === threadId,
      )
    ) {
      return this.snapshot(threadId)
    }

    if (
      !entry ||
      entry.kind === 'compact' ||
      entry.text !== expectedText ||
      entry.status === 'sending' ||
      entry.movingToNewThread ||
      (finish && entry.executionTarget !== target)
    ) {
      throw new Error('这条引导已变更，请刷新后重试')
    }

    if (finish) {
      return this.update(threadId, id, false, undefined, true)
    }

    this.save(
      this.entries.map((item) =>
        item === entry
          ? {
              ...item,
              executionTarget: target,
              status: 'error' as const,
              error: '新模型尚未确认接收，请点击继续重试',
              resumeAfterCompletion: false,
              resumeOnModelChange: false,
            }
          : item,
      ),
    )

    this.changed(this.snapshot(threadId))

    return entry
  }

  /** 从队列中直接引导，提交前保存发送状态，成功后移除，失败保留且暂停自动发送。
   * @param threadId 当前会话。
   * @param id 待引导条目。
   * @param submit 向当前任务提交内容和已保留附件。
   * @param expectedText 点击时显示的内容，用于拒绝其他客户端已修改的条目。
   */
  async steer(
    threadId: string,
    id: string,
    submit: (entry: AgentQueuedPrompt) => Promise<unknown>,
    expectedText?: string,
  ) {
    const entry = this.entries.find(
      (item) => item.id === id && item.threadId === threadId,
    )

    if (
      !entry ||
      entry.kind === 'compact' ||
      entry.status === 'sending' ||
      entry.movingToNewThread ||
      entry.executionTarget ||
      this.draining.has(threadId)
    ) {
      throw new Error('队列正在发送或该内容已移除，请稍后刷新查看')
    }

    if (expectedText !== undefined && entry.text !== expectedText) {
      throw new Error('该内容已被其他客户端修改，请刷新后重新引导')
    }

    this.draining.add(threadId)

    this.blocked.delete(threadId)

    try {
      await this.drain(entry, submit)

      return this.snapshot(threadId)
    } finally {
      this.draining.delete(threadId)

      this.wake(threadId)
    }
  }

  /** 手动新任务获确认后恢复因额度不足暂停的引导，并沿用该任务的执行配置。
   * @param threadId 已确认有新任务运行的会话。
   * @param execution 已接受的手动任务配置。只有任务通知时省略。
   */
  started(
    threadId: string,
    execution?: Pick<AgentQueuedPrompt, 'model' | 'effort' | 'fast'>,
  ) {
    const first = this.first(threadId)

    if (!first) {
      this.blocked.delete(threadId)

      return false
    }

    if (
      !execution ||
      first.status !== 'error' ||
      first.kind === 'compact' ||
      !first.resumeOnModelChange ||
      !isModelLimit(first.error)
    ) {
      return false
    }

    try {
      this.selectExecution(threadId, execution, 'limit')

      return true
    } catch (cause) {
      console.warn('新任务已确认，但引导队列恢复失败：', cause)

      return false
    }
  }

  /** 失败或停止后暂停后续输入，防止违背用户的停止操作。
   * @param threadId 已失败或停止的会话。
   * @param resumeOnModelChange 是否因任务失败暂停，允许切换模型后恢复。
   * @param error CLI 报告的任务错误。
   */
  pause(threadId: string, resumeOnModelChange = false, error?: string) {
    const compaction = this.waiting.get(threadId)?.finishCompaction

    this.waiting.delete(threadId)

    if (!resumeOnModelChange) {
      this.executions.delete(threadId)
    }

    this.blocked.add(threadId)

    if (compaction) {
      compaction(error || '压缩上下文失败或已停止，请核对会话后重试')

      return
    }

    const first = this.entries.find(
      (entry) =>
        entry.threadId === threadId &&
        !entry.movingToNewThread &&
        !entry.executionTarget &&
        entry.status !== 'sending',
    )

    if (first) {
      const resumable =
        resumeOnModelChange &&
        (first.status !== 'error' || first.resumeOnModelChange === true)

      this.save(
        this.entries.map((entry) =>
          entry === first
            ? {
                ...entry,
                status: 'error' as const,
                error:
                  resumable && error && isModelLimit(error)
                    ? error
                    : '上一任务已停止或失败，请确认后继续队列',
                resumeAfterCompletion: false,
                resumeOnModelChange: resumable,
              }
            : entry,
        ),
      )

      this.changed(this.snapshot(threadId))
    }
  }

  /** 当前任务正常结束后恢复因删除失败项而等待的下一条，真实提交失败的条目不自动重放。
   * @param threadId 正常结束的会话。
   * @param turnId 实际完成的任务；省略时兼容仅提供会话标识的调用方。
   */
  complete(threadId: string, turnId?: string) {
    const waiting = this.waiting.get(threadId)

    if (waiting && turnId) {
      if (waiting.turnId && waiting.turnId !== turnId) {
        return
      }

      // 极短任务可能在启动响应之前完成，先记住标识，等响应后核对。
      waiting.completed.add(turnId)
    }

    if (!turnId || waiting?.turnId === turnId) {
      waiting?.finishCompaction?.()

      this.waiting.delete(threadId)
    }

    const first = this.first(threadId)

    if (first?.resumeAfterCompletion && first.status === 'error') {
      this.save(
        this.entries.map((entry) =>
          entry === first
            ? {
                ...entry,
                status: 'pending' as const,
                error: '',
                resumeAfterCompletion: false,
              }
            : entry,
        ),
      )

      this.blocked.delete(threadId)

      this.changed(this.snapshot(threadId))
    }

    this.wake(threadId)
  }

  /** 启动后台调度并将提交或持久化异常显式留在队列中。
   * @param threadId 可继续执行的会话。
   */
  wake(threadId: string) {
    if (
      this.draining.has(threadId) ||
      this.waiting.has(threadId) ||
      this.blocked.has(threadId) ||
      !this.ready(threadId)
    ) {
      return
    }

    const first = this.first(threadId)

    if (!first || first.status !== 'pending') {
      return
    }

    this.draining.add(threadId)
    const waiting = {
      turnId: undefined as string | undefined,
      completed: new Set<string>(),
      finishCompaction: undefined as ((error?: string) => void) | undefined,
    }
    const compaction =
      first.kind === 'compact'
        ? new Promise<string | undefined>((resolve) => {
            waiting.finishCompaction = resolve
          })
        : undefined

    this.waiting.set(threadId, waiting)

    void this.drain(first, async (entry) => {
      const result = await this.submit(entry)
      const turnId = (result as { id?: string } | null)?.id

      if (compaction) {
        waiting.turnId ||= turnId

        if (waiting.turnId && waiting.completed.has(waiting.turnId)) {
          waiting.finishCompaction?.()
        }

        const error = await compaction

        if (error) {
          throw new Error(error)
        }

        this.waiting.delete(threadId)

        return result
      }

      if (
        this.waiting.get(threadId) === waiting &&
        typeof turnId === 'string'
      ) {
        waiting.turnId = turnId

        if (waiting.completed.has(turnId)) {
          this.waiting.delete(threadId)
        }
      }

      return result
    }).finally(() => {
      // 提交或保存失败时保留错误条目，允许用户明确重试。
      if (
        this.waiting.get(threadId) === waiting &&
        this.entries.some((entry) => entry.id === first.id)
      ) {
        this.waiting.delete(threadId)
      }

      this.draining.delete(threadId)

      this.wake(threadId)
    })
  }

  /** 在 RPC 写入前保存发送中状态，提交失败不自动重发。
   * @param entry 本次队头输入。
   * @param submit 实际提交动作，默认启动下一任务，手动引导时提交给当前任务。
   */
  private async drain(entry: AgentQueuedPrompt, submit = this.submit) {
    try {
      this.save(
        this.entries.map((item) =>
          item === entry
            ? {
                ...item,
                status: 'sending' as const,
                resumeAfterCompletion: false,
              }
            : item,
        ),
      )

      this.changed(this.snapshot(entry.threadId))

      await submit(entry)

      this.save(this.entries.filter((item) => item.id !== entry.id))

      if (!this.first(entry.threadId)) {
        this.executions.delete(entry.threadId)
      }
    } catch (cause) {
      this.blocked.add(entry.threadId)
      const error =
        cause instanceof Error
          ? cause.message
          : '电脑提交失败，请核对会话后重试'

      try {
        this.save(
          this.entries.map((item) =>
            item.id === entry.id
              ? {
                  ...item,
                  status: 'error' as const,
                  error,
                  resumeAfterCompletion: false,
                  resumeOnModelChange:
                    entry.kind !== 'compact' && isModelLimit(error),
                }
              : item,
          ),
        )

        const execution = this.executions.get(entry.threadId)

        if (
          entry.kind !== 'compact' &&
          isModelLimit(error) &&
          execution &&
          execution.model !== entry.model
        ) {
          this.selectExecution(entry.threadId, execution, true)
        }
      } catch {
        this.entries = this.entries.map((item) =>
          item.id === entry.id
            ? {
                ...item,
                status: 'error' as const,
                error: error + '；队列保存失败，请检查电脑存储',
                resumeAfterCompletion: false,
              }
            : item,
        )
      }
    }

    this.changed(this.snapshot(entry.threadId))
  }
}
