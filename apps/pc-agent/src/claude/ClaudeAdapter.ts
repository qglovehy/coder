import { EventEmitter } from 'node:events'
import { configuredApiModel } from '../api/modelEfforts'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  RemoteModel,
  RemoteTurn,
  RemoteUsage,
} from '@coder/protocol/remote'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import type { StoredAttachment } from '../services/AttachmentStore'
import { splitTurnKnowledgeContext } from '../services/MixedAnswers'
import type { ClaudeConfiguration } from './config'
import { ClaudeProcess, type ClaudeFrame } from './ClaudeProcess'
import { ClaudeSessions, type ClaudeSession } from './ClaudeSessions'
import { ClaudeEvents, claudeObject } from './ClaudeEvents'
import type { ComputerUseRecords } from '../services/ComputerUseRecords'

interface ActiveTask {
  process: ClaudeProcess
  session: ClaudeSession
  turn: RemoteTurn
  events: ClaudeEvents
  compact: boolean
  stopping: boolean
  steering?: {
    text: string
    files: StoredAttachment[]
    knowledgeContext?: string
  }
}

/** Claude implementation emits the existing remote protocol without Codex imports. */
export class ClaudeAdapter extends EventEmitter {
  computerUse?: ComputerUseRecords
  private tasks = new Map<string, ActiveTask>()
  private models: RemoteModel[] = []
  private commands = new Set<string>()
  private closed = false
  private initialization?: ClaudeProcess

  /** Bind the CLI to isolated proxy history.
   * @param configuration Claude executable and private environment.
   * @param sessions Private persistent conversation store.
   */
  constructor(
    private configuration: ClaudeConfiguration,
    readonly sessions: ClaudeSessions,
  ) {
    super()
  }

  /** Read live CLI model and command metadata without running a model prompt.
   * @param cwd Existing working directory for CLI initialization.
   */
  async initialize(cwd: string) {
    const cli = new ClaudeProcess(this.configuration)

    this.initialization = cli

    try {
      this.metadata(await cli.start({ cwd }))
    } finally {
      cli.stop()

      await cli.exited

      this.initialization = undefined
    }
  }

  /** Normalize CLI model metadata; unavailable features remain absent.
   * @param metadata Initialization response from the installed Claude CLI.
   */
  private metadata(metadata: ClaudeFrame) {
    if (Array.isArray(metadata.models)) {
      this.models = metadata.models.flatMap((value): RemoteModel[] => {
        const model = claudeObject(value)

        if (
          typeof model.value !== 'string' ||
          typeof model.displayName !== 'string'
        ) {
          return []
        }

        const efforts =
          model.supportsEffort === true &&
          Array.isArray(model.supportedEffortLevels)
            ? model.supportedEffortLevels.filter(
                (effort): effort is string => typeof effort === 'string',
              )
            : []

        return [
          {
            id: model.value,
            name: model.displayName,
            isDefault: model.value === 'default',
            efforts,
            defaultEffort: efforts.includes('high') ? 'high' : efforts[0] || '',
            ...(model.supportsFastMode === true &&
            (!metadata.fast_mode_disabled_reason ||
              metadata.fast_mode_disabled_reason === 'sdk_opt_in_required')
              ? { fastServiceTier: 'fast' }
              : {}),
          },
        ]
      })
    }

    if (Array.isArray(metadata.commands)) {
      this.commands = new Set(
        metadata.commands
          .map((value) => String(claudeObject(value).name || ''))
          .filter(Boolean),
      )
    }

    const configured = this.configuration.environment.CODER_API_MODEL

    if (configured) {
      this.models = [configuredApiModel(configured, this.models)]
    }
  }

  /** Return models actually reported by the installed CLI. */
  listModels() {
    return structuredClone(this.models)
  }

  /** Query whether the installed CLI provides manual context compaction. */
  supportsCompaction() {
    return this.commands.has('compact')
  }

  /** Subscription remaining percentages are not available through this CLI protocol. */
  readUsage(): RemoteUsage {
    return {
      buckets: [],
      fetchedAt: Date.now(),
      unavailableReason: 'Claude CLI 未提供可核验的账户剩余额度接口',
      rateLimitResetCredits: null,
    }
  }

  /** Query whether this process currently owns an active turn.
   * @param threadId Owned conversation identifier.
   */
  active(threadId: string) {
    return this.tasks.get(threadId)
  }

  /** 判断是否仍有后台任务，防止修改接入时中断其他会话。 */
  busy() {
    return this.tasks.size > 0
  }

  /** Validate model settings without converting Codex IDs into unrelated Claude IDs.
   * @param model Requested Claude model alias.
   * @param effort Requested effort value.
   * @param fast Requested fast mode.
   */
  validateSettings(model?: string, effort?: string, fast?: boolean) {
    const selected = this.models.find((entry) =>
      model ? entry.id === model : entry.isDefault,
    )

    if (!selected) {
      throw new Error('请选择 Claude CLI 实际提供的模型')
    }

    if (fast && !selected.fastServiceTier) {
      throw new Error('当前 Claude 模型或账户不支持 Fast 模式')
    }

    if (effort && !selected.efforts.includes(effort)) {
      throw new Error('当前 Claude 模型不支持所选思考强度')
    }

    return selected
  }

  /** Build input content from uploaded files whose paths were validated by the proxy.
   * @param text User text.
   * @param files Owned uploaded attachments.
   */
  private content(text: string, files: StoredAttachment[]) {
    const content: ClaudeFrame[] = []
    const references = files
      .filter((file) => file.kind !== 'image')
      .map((file) => `${file.name}: ${file.path}`)
    const prompt = [
      text,
      references.length
        ? '用户附带的电脑文件，请按需读取：\n' + references.join('\n')
        : '',
    ]
      .filter(Boolean)
      .join('\n\n')

    if (prompt) {
      content.push({ type: 'text', text: prompt })
    }

    for (const file of files.filter((file) => file.kind === 'image')) {
      if (
        !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(
          file.mime,
        )
      ) {
        throw new Error('Claude 图片输入仅支持 PNG、JPEG、GIF 和 WebP')
      }

      content.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: file.mime,
          data: readFileSync(file.path).toString('base64'),
        },
      })
    }

    return content
  }

  /** Send a user message into this CLI and store its public attachment metadata.
   * @param task Current remote task and CLI process.
   * @param text User or steering text.
   * @param files Retained proxy attachments.
   * @param knowledgeContext Excerpts for this steering input.
   */
  private async prompt(
    task: ActiveTask,
    text: string,
    files: StoredAttachment[],
    knowledgeContext?: string,
  ) {
    const content = this.content(
      knowledgeContext ? text + '\n\n' + knowledgeContext : text,
      files,
    )
    const id = randomUUID()

    await task.process.write({
      type: 'user',
      uuid: id,
      session_id: task.session.id,
      parent_tool_use_id: null,
      message: { role: 'user', content },
    })

    task.events.item({
      id,
      type: task.compact ? 'contextCompaction' : 'userMessage',
      text: task.compact ? '正在压缩上下文' : text,
      status: task.compact ? 'inProgress' : 'completed',
      attachments: files.map(({ id, name, size, mime, kind }) => ({
        id,
        name,
        size,
        mime,
        kind,
      })),
    })

    this.sessions.save(task.session)
  }

  /** Start a new CLI turn while rejecting concurrent operations on the same session.
   * @param session Verified private conversation.
   * @param text User text or /compact.
   * @param files Retained attachments.
   * @param settings Requested model, effort, speed and per-turn memory context.
   * @param compact Whether this is a manual context-compaction operation.
   */
  async start(
    session: ClaudeSession,
    text: string,
    files: StoredAttachment[],
    settings: {
      model?: string
      effort?: string
      fast?: boolean
      memory?: string
    },
    compact = false,
  ): Promise<RemoteTurn> {
    if (this.closed || session.archived || this.tasks.has(session.id)) {
      throw new Error('Claude 会话已归档、正在运行或代理正在退出')
    }

    if (compact && (!session.cliStarted || !this.commands.has('compact'))) {
      throw new Error('当前 Claude 会话或 CLI 不支持手动压缩')
    }

    const selected = this.validateSettings(
      settings.model,
      settings.effort,
      settings.fast,
    )

    this.content(text, files)
    const { context, format } = splitTurnKnowledgeContext(settings.memory)
    const turn: RemoteTurn = {
      id: randomUUID(),
      status: 'inProgress',
      items: [],
      startedAt: Date.now(),
    }
    const cli = new ClaudeProcess(this.configuration)
    const events = new ClaudeEvents(
      session.id,
      turn,
      session.cwd,
      (action, payload) => this.emit('event', action, payload),
      (usage) => {
        session.context = usage

        this.emit('event', 'thread.context', {
          threadId: session.id,
          context: usage,
        })
      },
      (item, content, name, input, error) =>
        this.computerUse?.record({
          projectId: session.projectId,
          threadId: session.id,
          turnId: turn.id,
          item,
          content,
          name,
          arguments: input,
          error,
        }),
    )
    const task: ActiveTask = {
      process: cli,
      session,
      turn,
      events,
      compact,
      stopping: false,
    }

    this.tasks.set(session.id, task)

    session.turns.push(turn)

    session.running = true

    session.updatedAt = Math.floor(Date.now() / 1000)

    if (session.turns.length === 1 && !compact) {
      session.name = conversationTitle({
        preview: text || files[0]?.name || '新会话',
      }).slice(0, 40)

      this.emit('event', 'thread.renamed', {
        projectId: session.projectId,
        threadId: session.id,
        name: session.name,
      })
    }

    try {
      this.sessions.save(session)

      cli.on('frame', (frame: ClaudeFrame) => {
        try {
          this.frame(task, frame)
        } catch (cause) {
          this.finish(
            task,
            'failed',
            cause instanceof Error ? cause.message : String(cause),
          )
        }
      })

      cli.on('failure', (error: Error) =>
        this.finish(
          task,
          task.stopping ? 'interrupted' : 'failed',
          error.message,
        ),
      )

      const initialization = await cli.start({
        cwd: session.cwd,
        sessionId: session.id,
        resume: session.cliStarted,
        permissionMode: session.permissionMode,
        model: selected.id === 'default' ? undefined : selected.id,
        effort: settings.effort,
        instructions: [session.instructions, context]
          .filter(Boolean)
          .join('\n\n'),
        fast: settings.fast,
      })

      this.metadata(initialization)

      if (settings.fast && initialization.fast_mode_state !== 'on') {
        throw new Error(
          'Claude 未启用 Fast 模式：' +
            String(initialization.fast_mode_disabled_reason || 'CLI 未确认'),
        )
      }

      if (this.closed || this.tasks.get(session.id) !== task) {
        throw new Error('Claude 任务启动已取消')
      }

      this.emit('event', 'turn.started', {
        threadId: session.id,
        turn: structuredClone(turn),
      })

      this.emit('event', 'thread.status', {
        threadId: session.id,
        turnId: turn.id,
        status: 'inProgress',
        running: true,
      })

      await this.prompt(task, text, files, format)

      return structuredClone(turn)
    } catch (cause) {
      this.finish(
        task,
        'failed',
        cause instanceof Error ? cause.message : String(cause),
      )

      throw cause
    }
  }

  /** Route task frames and continue an interrupted turn when steering was accepted.
   * @param task Task which owns the CLI output.
   * @param frame Raw CLI output frame.
   */
  private frame(task: ActiveTask, frame: ClaudeFrame) {
    if (this.tasks.get(task.session.id) !== task) {
      return
    }

    if (
      frame.parent_tool_use_id &&
      ['stream_event', 'assistant', 'user', 'result'].includes(
        String(frame.type),
      )
    ) {
      return
    }

    if (frame.session_id && frame.session_id !== task.session.id) {
      throw new Error('Claude 返回了不同的会话标识，已停止以避免串会话')
    }

    if (frame.type === 'control_request') {
      this.emit('permission', task.session.id, task.turn.id, frame)

      return
    }

    if (frame.type === 'control_cancel_request') {
      this.emit(
        'cancelPermission',
        task.session.id,
        String(frame.request_id || ''),
      )

      return
    }

    if (
      !task.session.cliStarted &&
      (frame.type === 'assistant' || (frame.type === 'user' && frame.uuid))
    ) {
      task.session.cliStarted = true

      this.sessions.save(task.session)
    }

    task.events.receive(frame)

    if (frame.type === 'result') {
      const modelUsage = claudeObject(frame.modelUsage)
      const windows = Object.values(modelUsage)
        .map((value) => Number(claudeObject(value).contextWindow))
        .filter((value) => Number.isSafeInteger(value) && value > 0)

      if (task.session.context && windows.length === 1) {
        task.session.context.contextWindow = windows[0]

        this.emit('event', 'thread.context', {
          threadId: task.session.id,
          context: task.session.context,
        })
      }

      if (task.steering && !task.stopping) {
        const pending = task.steering

        task.steering = undefined

        void this.prompt(
          task,
          pending.text,
          pending.files,
          pending.knowledgeContext,
        ).catch((cause: Error) => this.finish(task, 'failed', cause.message))

        return
      }

      const failure =
        frame.is_error === true ||
        (frame.subtype && frame.subtype !== 'success')
      const error = failure
        ? (Array.isArray(frame.errors) ? frame.errors.join('\n') : '') ||
          String(frame.result || frame.subtype || 'Claude 执行失败')
        : undefined

      if (
        task.compact &&
        !task.events.compacted &&
        !failure &&
        !task.stopping
      ) {
        this.finish(
          task,
          'failed',
          'Claude CLI 未确认上下文压缩，未将普通回复当作压缩成功',
        )
      } else {
        this.finish(
          task,
          task.stopping ? 'interrupted' : failure ? 'failed' : 'completed',
          error,
          Number(frame.duration_ms),
        )
      }
    }
  }

  /** Finish once, persisting terminal status before advancing the server-side queue.
   * @param task Owned CLI task.
   * @param status Confirmed terminal state.
   * @param error Optional failure reason.
   * @param duration Optional duration supplied by the CLI.
   */
  private finish(
    task: ActiveTask,
    status: string,
    error?: string,
    duration?: number,
  ) {
    if (this.tasks.get(task.session.id) !== task) {
      return
    }

    this.tasks.delete(task.session.id)

    task.process.stop()

    task.turn.status = status

    task.turn.error = error

    task.turn.completedAt = Date.now()

    task.turn.durationMs =
      Number.isFinite(duration) && Number(duration) >= 0
        ? duration
        : task.turn.completedAt - (task.turn.startedAt || task.turn.completedAt)

    task.session.running = false

    task.session.updatedAt = Math.floor(Date.now() / 1000)

    for (const item of task.turn.items) {
      if (item.status === 'inProgress') {
        item.status = status === 'completed' ? 'completed' : status
      }
    }

    try {
      this.sessions.save(task.session)
    } catch (cause) {
      task.turn.status = 'failed'

      task.turn.error =
        'Claude 会话保存失败：' +
        (cause instanceof Error ? cause.message : String(cause))
    }

    this.emit('event', 'thread.status', {
      threadId: task.session.id,
      turnId: task.turn.id,
      status: task.turn.status,
      running: false,
    })

    this.emit('event', 'turn.completed', {
      threadId: task.session.id,
      turn: structuredClone(task.turn),
    })
  }

  /** Stop the current model step and continue the same remote turn with new instructions.
   * @param threadId Open conversation.
   * @param expectedTurnId Current turn required by the existing protocol.
   * @param text Steering text.
   * @param files Retained steering attachments.
   * @param knowledgeContext Excerpts for this steering input.
   */
  async steer(
    threadId: string,
    expectedTurnId: string,
    text: string,
    files: StoredAttachment[],
    knowledgeContext?: string,
  ) {
    const task = this.tasks.get(threadId)

    if (
      !task ||
      task.turn.id !== expectedTurnId ||
      task.stopping ||
      task.compact ||
      task.steering
    ) {
      throw new Error('当前 Claude 任务已变化、正在压缩或已有引导正在提交')
    }

    this.content(text, files)

    task.steering = { text, files, knowledgeContext }

    try {
      await task.process.control({ subtype: 'interrupt' })
    } catch (cause) {
      task.steering = undefined

      this.finish(task, 'failed', 'Claude 引导提交未确认，请检查历史后重试')

      throw cause
    }

    return { turnId: task.turn.id }
  }

  /** Interrupt an owned task, forcing its process to stop if the CLI cannot respond.
   * @param threadId Open conversation.
   * @param turnId Expected active task.
   */
  async interrupt(threadId: string, turnId: string) {
    const task = this.tasks.get(threadId)

    if (!task || task.turn.id !== turnId) {
      throw new Error('该 Claude 任务已结束')
    }

    task.stopping = true

    task.steering = undefined

    try {
      await task.process.control({ subtype: 'interrupt' })
    } finally {
      this.finish(task, 'interrupted')
    }

    return { interrupted: true }
  }

  /** Answer a pending CLI permission request using its exact request identifier.
   * @param threadId Conversation owning the request.
   * @param requestId CLI control request identifier.
   * @param response Permission callback result.
   */
  async respond(threadId: string, requestId: string, response: ClaudeFrame) {
    const task = this.tasks.get(threadId)

    if (!task) {
      throw new Error('Claude 提问或审批已失效')
    }

    await task.process.write({
      type: 'control_response',
      response: { subtype: 'success', request_id: requestId, response },
    })
  }

  /** Stop only CLI processes created by this Claude adapter. */
  close() {
    this.closed = true

    this.initialization?.stop()

    for (const task of [...this.tasks.values()]) {
      task.stopping = true

      this.finish(task, 'interrupted', 'Claude 代理正在退出')
    }
  }
}
