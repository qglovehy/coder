import { ClientRequests } from '../services/ClientRequests'
import { openChatFile } from '../services/ChatFiles'
import { conversationSnapshotLimit } from '@coder/protocol/thread'
import type {
  RemoteApproval,
  RemoteInputRequest,
  RemoteMessage,
  RemoteTurn,
  RemoteCliAuthentication,
} from '@coder/protocol/remote'
import { AgentGateway, type AgentClient } from '../websocket/AgentGateway'
import { ProjectRegistry } from '../project/ProjectRegistry'
import { providerProjects } from '../handlers/providerProjects'
import {
  AttachmentStore,
  type StoredAttachment,
} from '../services/AttachmentStore'
import { PromptQueue } from '../services/PromptQueue'
import { isModelLimit } from '@coder/protocol/modelLimit'
import { requiredText } from '../handlers/requiredText'
import { handleProviderQueue } from '../services/ProviderQueue'
import { turnKnowledgeContext } from '../services/MixedAnswers'
import { CompletionMail } from '../services/CompletionMail'
import { effectiveInstructions, userSettings } from '../services/UserSettings'
import {
  prepareSoulTurn,
  soulProgress,
  SoulTurnMemory,
} from '../services/SoulMemory'
import { permissionMode } from '../services/ThreadPermissions'
import {
  localConfigurationStatus,
  openLocalConfiguration,
} from '../services/LocalConfiguration'
import { inputAnswers, inputRequest } from '../services/UserInput'
import type { ComputerBattery } from '../services/ComputerBattery'
import type { ComputerTemperature } from '../services/ComputerTemperature'
import { ClaudeAdapter } from './ClaudeAdapter'
import type { ClaudeFrame } from './ClaudeProcess'
import type { ClaudeSession } from './ClaudeSessions'
import { claudeObject } from './ClaudeEvents'
import { claudeSkills } from './ClaudeSkills'
import { ComputerUseRecords } from '../services/ComputerUseRecords'

interface PendingPermission {
  threadId: string
  turnId: string
  input: ClaudeFrame
  question?: RemoteInputRequest
  approval?: RemoteApproval
}

export interface ClaudeRuntimeServices {
  queuePath: string
  cliDirectory: string
  battery?: ComputerBattery
  temperature?: ComputerTemperature
  mail?: CompletionMail
  authentication?: {
    read: () => Promise<RemoteCliAuthentication>
    login: () => Promise<RemoteCliAuthentication>
    configure?: (payload: unknown) => Promise<RemoteCliAuthentication>
    logout?: () => Promise<RemoteCliAuthentication>
  }
}

/** Independent Claude request routing using the unchanged mobile WebSocket contract. */
export class ClaudeRuntime {
  readonly prompts: PromptQueue
  private loaded = new Map<string, string>()
  private permissions = new Map<string, PendingPermission>()
  private soulMemory = new SoulTurnMemory((event) =>
    this.gateway.broadcast('soul.activity', event, event.threadId),
  )
  private clientRequests = new ClientRequests()
  private mail: CompletionMail
  private online = false
  private starting = true
  private recallingMemory = new Set<string>()
  private failure = ''
  private closing = false
  private loggingOut?: Promise<RemoteCliAuthentication>
  private preparingAuthentication = 0

  /** Connect isolated Claude services to the existing transport.
   * @param adapter Independent Claude CLI adapter.
   * @param registry Project registry with Claude-only persistence.
   * @param gateway Existing, unmodified WebSocket gateway instance.
   * @param attachments Attachment store using a dedicated Claude root.
   * @param services Independent queue, CLI directory, and optional device services.
   */
  constructor(
    private adapter: ClaudeAdapter,
    private registry: ProjectRegistry,
    private gateway: AgentGateway,
    readonly attachments: AttachmentStore,
    private services: ClaudeRuntimeServices,
  ) {
    adapter.computerUse = new ComputerUseRecords(
      attachments,
      process.env.CODER_API_CONNECTION_ID || 'claude',
    )

    this.mail = services.mail || new CompletionMail()

    this.prompts = new PromptQueue(
      services.queuePath,
      (snapshot) => {
        gateway.broadcast('promptQueue.updated', snapshot, snapshot.threadId)

        gateway.broadcast('promptQueue.changed', {
          threadId: snapshot.threadId,
          projectId: this.loaded.get(snapshot.threadId),
          ids: snapshot.entries.map((entry) => entry.id),
        })
      },
      (threadId) =>
        this.online &&
        !this.closing &&
        this.loaded.has(threadId) &&
        !adapter.active(threadId),
      async (entry) => {
        if (entry.kind === 'compact') {
          return this.compactSession(
            this.session(entry.projectId, entry.threadId),
          )
        }

        const client = { threads: new Set([entry.threadId]) } as AgentClient

        return this.handle(
          { version: 1, type: 'request', action: 'turn.start', payload: entry },
          client,
          attachments.queued(
            entry.projectId,
            entry.attachments.map((file) => file.id),
          ),
        )
      },
    )

    adapter.on('event', (action: string, payload: ClaudeFrame) => {
      const threadId = String(payload.threadId || '')

      if (action === 'turn.started') {
        this.prompts.compactionTurn(threadId, (payload.turn as RemoteTurn).id)

        this.soulMemory.started(threadId, payload.turn as RemoteTurn)
      } else if (action === 'turn.completed') {
        this.soulMemory.completed(threadId, payload.turn as RemoteTurn)
      } else if (action === 'thread.compacted') {
        this.soulMemory.automatic(threadId)
      }

      gateway.broadcast(
        action,
        payload,
        ['thread.status', 'thread.renamed'].includes(action)
          ? undefined
          : threadId,
      )

      if (action === 'turn.started') {
        this.prompts.started(threadId)

        this.mail.started(threadId, String(claudeObject(payload.turn).id || ''))
      } else if (action === 'turn.delta' && payload.type === 'agentMessage') {
        this.mail.reply(
          threadId,
          String(payload.turnId),
          String(payload.itemId),
          String(payload.delta || ''),
          true,
        )
      } else if (
        action === 'turn.item' &&
        claudeObject(payload.item).type === 'agentMessage'
      ) {
        const item = claudeObject(payload.item)

        this.mail.reply(
          threadId,
          String(payload.turnId),
          String(item.id),
          String(item.text || ''),
        )
      } else if (action === 'turn.completed') {
        const turn = payload.turn as RemoteTurn

        adapter.computerUse?.finish(threadId, turn.id)

        this.clearPermissions(threadId)

        void this.mail.completed(threadId, turn).catch(() =>
          gateway.broadcast('notification.email', {
            threadId,
            status: 'failed',
            message: '邮件发送失败，请检查电脑端 SMTP 配置',
          }),
        )

        if (turn.status === 'completed') {
          this.prompts.complete(threadId, turn.id)
        } else {
          this.prompts.pause(
            threadId,
            turn.status === 'failed' && isModelLimit(turn.error || ''),
            turn.error,
          )
        }
      }
    })

    adapter.on(
      'permission',
      (threadId: string, turnId: string, frame: ClaudeFrame) =>
        this.permission(threadId, turnId, frame),
    )

    adapter.on('cancelPermission', (threadId: string, id: string) =>
      this.clearPermission(threadId, id),
    )
  }

  /** Announce CLI availability while device services remain independent.
   * @param online Whether CLI metadata initialization succeeded.
   * @param message Optional initialization failure reason.
   */
  setOnline(online: boolean, message?: string) {
    if (this.closing) {
      return
    }

    this.online = online

    this.starting = false

    this.failure = online ? '' : message || 'Claude CLI 尚未就绪'

    this.gateway.broadcast(
      online ? 'device.online' : 'device.offline',
      online ? {} : { message: message || 'Claude CLI 尚未就绪' },
    )
  }

  /** Check both stored ownership and current project-directory association.
   * @param projectId Verified project identifier.
   * @param threadId Requested session identifier.
   */
  private session(projectId: string, threadId: string) {
    const session = this.adapter.sessions.get(threadId)

    if (session.projectId !== projectId) {
      throw new Error('Claude 会话不属于当前项目')
    }

    this.registry.assertThread(projectId, session.cwd)

    return session
  }

  /** 启动已加载 Claude 会话的原生压缩。
   * @param session 要压缩的会话。
   */
  private async compactSession(session: ClaudeSession) {
    if (this.recallingMemory.has(session.id)) {
      throw new Error('当前任务正在准备，请稍后再压缩上下文')
    }
    const result = await this.adapter.start(session, '/compact', [], {}, true)

    this.soulMemory.checkpoint(session.id, 'manualCompaction')

    return result
  }

  /** Require an open, writable session before submission or answering a question.
   * @param client Authenticated WebSocket client.
   * @param session Stored Claude conversation.
   */
  private assertLoaded(client: AgentClient, session: ClaudeSession) {
    if (
      session.archived ||
      !client.threads.has(session.id) ||
      this.loaded.get(session.id) !== session.projectId
    ) {
      throw new Error('请先打开该项目的未归档 Claude 会话')
    }
  }

  /** Route existing remote actions without importing the Codex runtime.
   * @param message Existing WebSocket request envelope.
   * @param client Authenticated client and thread subscriptions.
   * @param queuedFiles Files retained by the private background queue.
   */
  async handle(
    message: RemoteMessage,
    client: AgentClient,
    queuedFiles?: StoredAttachment[],
  ): Promise<unknown> {
    const payload = claudeObject(message.payload)
    const action = message.action

    if (
      this.loggingOut &&
      action !== 'device.status' &&
      action !== 'auth.logout'
    ) {
      throw new Error('正在退出登录，请稍后重试')
    }

    if (action === 'auth.logout' && this.services.authentication?.logout) {
      if (this.loggingOut) {
        return this.loggingOut
      }

      if (
        this.adapter.busy() ||
        this.prompts.pendingIds().length ||
        this.starting ||
        this.preparingAuthentication > 0
      ) {
        throw new Error('请先结束 Claude 任务再退出登录')
      }

      this.loggingOut = this.services.authentication
        .logout()
        .then((state) => {
          this.setOnline(false, '请登录 Claude')

          return state
        })
        .finally(() => {
          this.loggingOut = undefined
        })

      return this.loggingOut
    }

    if (action === 'project.catalog') {
      return this.registry.catalog()
    }

    if (
      this.services.authentication &&
      (action === 'auth.status' ||
        action === 'auth.login' ||
        action === 'auth.configure')
    ) {
      if (
        action === 'auth.configure' &&
        !this.services.authentication.configure
      ) {
        throw new Error('当前 CLI 不支持此授权方式')
      }

      const state = await (action === 'auth.configure'
        ? this.services.authentication.configure!(message.payload)
        : action === 'auth.login'
          ? this.services.authentication.login()
          : this.services.authentication.read())

      if (this.loggingOut) {
        return this.loggingOut
      }

      if (state.state === 'authenticated' && !this.online) {
        this.preparingAuthentication++

        try {
          await this.adapter.initialize(this.services.cliDirectory)

          this.setOnline(true)
        } catch {
          return {
            state: 'unavailable',
            message: 'Claude 授权已完成，模型准备失败，请重新检查',
          }
        } finally {
          this.preparingAuthentication--
        }
      } else if (state.state === 'required') {
        this.setOnline(false, '请登录 Claude')
      }

      return state
    }

    if (action === 'device.status') {
      return {
        cliProvider: 'claude',
        online: this.online,
        initializing: this.starting && !this.closing,
        message: this.failure,
        apiBusy: this.adapter.busy() || this.prompts.pendingIds().length > 0,
        pendingPromptIds: this.prompts.pendingIds(),
        version: '0.3.0',
        capabilities: [
          'settings.status',
          ...(this.services.authentication
            ? ['auth.status', 'auth.login']
            : []),
          ...(this.services.authentication?.logout ? ['auth.logout'] : []),
          ...(this.services.authentication?.configure
            ? ['auth.configure']
            : []),
          'settings.openConfiguration',
          ...(this.services.battery ? ['device.battery'] : []),
          ...(this.services.temperature ? ['device.temperature'] : []),
          ...(this.online
            ? [
                'speech.session',
                'attachment.upload',
                'directory.list',
                'directory.create',
                'project.remove',
                'thread.read',
                'thread.context',
                'thread.permission',
                'thread.permission.ask',
                ...(this.adapter.supportsCompaction()
                  ? ['thread.compact', 'promptQueue.compact']
                  : []),
                ...(this.adapter
                  .listModels()
                  .some((model) => model.fastServiceTier)
                  ? ['turn.fast']
                  : []),
                'turn.steer',
                'promptQueue.enqueue',
                'promptQueue.enqueueWhileCompacting',
                'promptQueue.edit',
                'promptQueue.steer',
                'promptQueue.take',
                'promptQueue.move',
                'thread.archiveList',
                'thread.archiveRead',
                'input.response',
              ]
            : []),
        ],
      }
    }

    if (action === 'device.battery') {
      if (!this.services.battery) {
        throw new Error('电脑电量采集服务未启动')
      }

      return this.services.battery.read()
    }

    if (action === 'device.temperature') {
      if (!this.services.temperature) {
        throw new Error('电脑温度采集服务未启动')
      }

      return this.services.temperature.read()
    }

    if (action === 'settings.status') {
      return { ...this.mail.status(), ...localConfigurationStatus() }
    }

    if (action === 'settings.openConfiguration') {
      return openLocalConfiguration()
    }

    if (action === 'webpage.read' || action === 'speech.session') {
      return this.clientRequests.handle(action, client, payload)
    }

    if (!this.online || this.closing) {
      throw new Error('Claude CLI 未就绪，请检查电脑端配置并重启 Claude 代理')
    }

    if (action.startsWith('project.') || action.startsWith('directory.')) {
      return providerProjects(this.registry, this.gateway, action, payload)
    }

    if (action === 'model.list') {
      return this.adapter.listModels()
    }

    if (action === 'usage.read') {
      return this.adapter.readUsage()
    }

    if (action === 'usage.reset') {
      throw new Error('Claude CLI 不提供 Codex 的额度重置能力')
    }

    if (action === 'thread.archiveList') {
      return this.adapter.sessions.list(
        undefined,
        true,
        typeof payload.cursor === 'string' ? payload.cursor : undefined,
      )
    }

    const projectId = requiredText(payload.projectId, '项目')
    const cwd = this.registry.resolve(
      projectId,
      ![
        'thread.list',
        'thread.read',
        'thread.export',
        'thread.archiveRead',
        'thread.unarchive',
        'turn.steer',
        'promptQueue.steer',
      ].includes(action),
    )

    if (action === 'file.open') {
      return openChatFile(
        this.attachments,
        projectId,
        cwd,
        payload.path,
        payload.reveal === true,
      )
    }

    if (action === 'file.prepare') {
      return this.attachments.snapshot(
        projectId,
        cwd,
        requiredText(payload.path, '文件路径'),
      )
    }

    if (action === 'file.preview') {
      return this.attachments.previewText(
        projectId,
        requiredText(payload.id, '文件'),
      )
    }

    if (action === 'skill.list') {
      return claudeSkills(cwd, this.services.cliDirectory)
    }

    if (action === 'soul.progress') {
      return soulProgress(
        cwd,
        userSettings(payload.settings).agentId,
        projectId === 'general-chat',
      )
    }

    if (action === 'thread.list') {
      return this.adapter.sessions.list(
        projectId,
        false,
        typeof payload.cursor === 'string' ? payload.cursor : undefined,
      )
    }

    if (action === 'thread.start') {
      const settings = userSettings(payload.settings)
      const session = this.adapter.sessions.create(
        projectId,
        cwd,
        effectiveInstructions(settings, projectId),
      )

      this.loaded.set(session.id, projectId)

      client.threads.clear()

      client.threads.add(session.id)

      return this.adapter.sessions.public(session)
    }

    if (action.startsWith('attachment.')) {
      switch (action) {
        case 'attachment.begin':
          return this.attachments.begin(client, projectId, payload)
        case 'attachment.chunk':
          return this.attachments.chunk(client, projectId, payload)
        case 'attachment.finish':
          return this.attachments.finish(client, projectId, payload.id)
        case 'attachment.cancel':
          return this.attachments.cancel(client, projectId, payload.id)
        case 'attachment.read':
          return this.attachments.read(projectId, payload)
        default:
          throw new Error('附件操作不支持')
      }
    }

    const threadId = requiredText(payload.threadId, '会话')
    const session = this.session(projectId, threadId)

    if (action === 'thread.unarchive') {
      if (session.archived) {
        this.adapter.sessions.save({ ...session, archived: false })
      }

      return { archived: false }
    }

    if (
      [
        'thread.resume',
        'thread.read',
        'thread.archiveRead',
        'thread.export',
      ].includes(action)
    ) {
      const archived =
        action === 'thread.archiveRead' ||
        (action === 'thread.export' && Boolean(session.archived))

      if (Boolean(session.archived) !== archived) {
        throw new Error(
          archived ? '该会话没有归档' : '该会话已归档，请从归档列表打开',
        )
      }

      client.threads.clear()

      client.threads.add(threadId)

      if (!archived) {
        this.loaded.set(threadId, projectId)
      }

      const active = this.adapter.active(threadId)

      return {
        thread: this.adapter.sessions.public(
          session,
          true,
          action === 'thread.export',
          conversationSnapshotLimit(payload.historyLimit),
        ),
        activeTurnId: active?.turn.id || '',
        compacting: active?.compact || false,
        approvals: [...this.permissions.values()]
          .filter(
            (pending) => pending.threadId === threadId && pending.approval,
          )
          .map((pending) => pending.approval),
        questions: [...this.permissions.values()]
          .filter(
            (pending) => pending.threadId === threadId && pending.question,
          )
          .map((pending) => pending.question),
        promptQueue: this.prompts.snapshot(threadId),
      }
    }

    if (action === 'thread.rename' || action === 'thread.archive') {
      if (this.adapter.active(threadId) || this.recallingMemory.has(threadId)) {
        throw new Error('请先停止当前 Claude 任务')
      }

      if (action === 'thread.rename') {
        const name = requiredText(payload.name, '会话名称')

        if (name.length > 100) {
          throw new Error('会话名称不能超过 100 字符')
        }

        this.adapter.sessions.save({ ...session, name })

        this.gateway.broadcast('thread.renamed', { projectId, threadId, name })

        return { renamed: true }
      }

      if (this.prompts.snapshot(threadId).entries.length) {
        throw new Error('请先处理或移除 Claude 会话的电脑队列')
      }

      this.adapter.sessions.save({ ...session, archived: true })

      this.soulMemory.checkpoint(threadId, 'archived')

      this.loaded.delete(threadId)

      this.gateway.broadcast('thread.archived', { projectId, threadId })

      return { archived: true }
    }

    this.assertLoaded(client, session)

    if (action === 'thread.resourceProcess') {
      const pid = this.adapter.active(threadId)?.process.pid

      return pid ? { pid, shared: false } : null
    }

    if (action === 'thread.permission') {
      if (this.adapter.active(threadId) || this.recallingMemory.has(threadId)) {
        throw new Error('请在当前任务结束后修改权限')
      }

      const mode = permissionMode(payload.permissionMode ?? null)

      this.adapter.sessions.save({ ...session, permissionMode: mode })

      const result = { threadId, permissionMode: mode }

      this.gateway.broadcast('thread.permission', result, threadId)

      return result
    }

    if (action === 'thread.context') {
      return { threadId, context: session.context || null }
    }

    if (action.startsWith('promptQueue.')) {
      return handleProviderQueue(
        {
          provider: 'Claude',
          prompts: this.prompts,
          attachments: this.attachments,
          adapter: this.adapter,
          canCompact:
            action === 'promptQueue.compact' &&
            this.adapter.supportsCompaction(),
          compacting:
            action === 'promptQueue.retry' &&
            this.adapter.active(threadId)?.compact,
        },
        action,
        payload,
        client,
        session,
      )
    }

    if (action === 'input.response' || action === 'approval.response') {
      const id = requiredText(payload.id, '提问或审批')
      const pending = this.permissions.get(id)

      if (
        !pending ||
        pending.threadId !== threadId ||
        this.adapter.active(threadId)?.turn.id !== pending.turnId
      ) {
        throw new Error('Claude 提问或审批已失效')
      }

      let response: ClaudeFrame

      if (action === 'input.response' && pending.question) {
        const submitted = inputAnswers(pending.question, payload.answers)
        const answers = Object.fromEntries(
          pending.question.questions.map((question) => [
            question.question,
            submitted[question.id].answers.join(', ') || 'Skipped',
          ]),
        )

        response = {
          behavior: 'allow',
          updatedInput: { ...pending.input, answers },
        }
      } else if (
        action === 'approval.response' &&
        pending.approval &&
        ['accept', 'decline'].includes(String(payload.decision))
      ) {
        response =
          payload.decision === 'accept'
            ? { behavior: 'allow', updatedInput: pending.input }
            : { behavior: 'deny', message: '用户拒绝执行' }
      } else {
        throw new Error('Claude 答案或审批决定无效')
      }

      await this.adapter.respond(threadId, id, response)

      if (action === 'input.response') {
        this.soulMemory.answered(threadId, payload.answers)
      }

      this.clearPermission(threadId, id)

      return { resolved: true }
    }

    if (action === 'turn.interrupt') {
      return this.adapter.interrupt(
        threadId,
        requiredText(payload.turnId, '任务'),
      )
    }

    if (action === 'thread.compact') {
      if (this.prompts.hasCompaction(threadId)) {
        throw new Error('压缩上下文已在队列中')
      }

      return this.compactSession(session)
    }

    if (action === 'turn.start' || action === 'turn.steer') {
      const files =
        queuedFiles ||
        this.attachments.resolve(client, projectId, payload.attachmentIds)
      const text = typeof payload.text === 'string' ? payload.text.trim() : ''

      if (
        (!text && !files.length) ||
        text.length > 50000 ||
        (payload.fast !== undefined && typeof payload.fast !== 'boolean')
      ) {
        throw new Error('任务内容、长度或 Fast 参数无效')
      }

      this.attachments.retain(files)

      const knowledgeContext = turnKnowledgeContext(payload, files)

      if (action === 'turn.steer') {
        const soul = prepareSoulTurn(cwd, text, {
          agentId: userSettings(payload.settings).agentId,
          steering: true,
          generalChat: projectId === 'general-chat',
        })
        const result = await this.adapter.steer(
          threadId,
          requiredText(payload.expectedTurnId, '当前任务'),
          text,
          files,
          knowledgeContext,
        )

        soul?.record(text, files.length)

        return result
      }

      if (this.adapter.active(threadId) || this.recallingMemory.has(threadId)) {
        throw new Error('当前 Claude 任务尚未结束')
      }

      const settings = userSettings(payload.settings)
      const turnSettings = {
        model: typeof payload.model === 'string' ? payload.model : undefined,
        effort: typeof payload.effort === 'string' ? payload.effort : undefined,
        fast: typeof payload.fast === 'boolean' ? payload.fast : undefined,
      }

      this.adapter.validateSettings(
        turnSettings.model,
        turnSettings.effort,
        turnSettings.fast,
      )

      session.instructions = effectiveInstructions(settings, projectId)
      const soul = prepareSoulTurn(cwd, text, {
        agentId: settings.agentId,
        threadId,
        generalChat: projectId === 'general-chat',
      })

      this.mail.begin(
        threadId,
        this.registry.list().find((project) => project.id === projectId)
          ?.name || '项目',
        text,
        settings,
      )

      let memory: ReturnType<SoulTurnMemory['begin']>

      this.recallingMemory.add(threadId)

      try {
        const recall = await soul?.retrieve(
          payload.soulCitationOffset,
          payload.ragHistory,
        )

        if (this.closing || !this.online) {
          throw new Error('Claude 已离线，本次任务未提交')
        }

        memory = this.soulMemory.begin(
          threadId,
          soul,
          text,
          files.length,
          recall?.citations,
        )
        const turn = await this.adapter.start(session, text, files, {
          ...turnSettings,
          memory:
            [recall?.context, knowledgeContext].filter(Boolean).join('\n\n') ||
            undefined,
        })

        memory?.accept(turn)

        if (!queuedFiles && this.adapter.active(threadId)?.turn.id === turn.id) {
          this.prompts.started(threadId, turnSettings)
        }

        return turn
      } catch (cause) {
        memory?.cancel()

        this.mail.cancel(threadId)

        throw cause
      } finally {
        this.recallingMemory.delete(threadId)
      }
    }

    throw new Error('Claude 暂不支持此操作：' + action)
  }

  /** Route tool approvals using the current conversation's permissions and preserve questions.
   * @param threadId Session owning the control request.
   * @param turnId Turn owning the control request.
   * @param frame Claude control-protocol request.
   */
  private permission(threadId: string, turnId: string, frame: ClaudeFrame) {
    const id = requiredText(frame.request_id, 'Claude 控制请求')
    const request = claudeObject(frame.request)
    const input = claudeObject(request.input)
    const pending: PendingPermission = { threadId, turnId, input }

    if (request.subtype !== 'can_use_tool') {
      void this.adapter
        .respond(threadId, id, {
          behavior: 'deny',
          message: '代理不支持此 Claude 控制请求',
        })
        .catch((cause: Error) =>
          this.gateway.broadcast(
            'turn.error',
            { threadId, message: 'Claude 控制请求回复失败：' + cause.message },
            threadId,
          ),
        )

      return
    }

    if (request.tool_name === 'AskUserQuestion') {
      if (!Array.isArray(input.questions)) {
        throw new Error('Claude 提问格式无效')
      }

      pending.question = inputRequest(id, {
        threadId,
        turnId,
        itemId: String(request.tool_use_id || id),
        questions: input.questions.map((value, index) => {
          const question = claudeObject(value)

          return {
            id: String(index),
            header: question.header,
            question: question.question,
            isOther: true,
            multiSelect: question.multiSelect === true,
            options: question.options,
          }
        }),
      })

      this.permissions.set(id, pending)

      this.gateway.broadcast('input.request', pending.question, threadId)
    } else if (this.adapter.sessions.get(threadId).permissionMode !== 'ask') {
      void this.adapter
        .respond(threadId, id, {
          behavior: 'allow',
          updatedInput: input,
        })
        .catch((cause: Error) =>
          this.gateway.broadcast(
            'turn.error',
            {
              threadId,
              message: 'Claude 工具权限回复失败：' + cause.message,
            },
            threadId,
          ),
        )
    } else {
      pending.approval = {
        id,
        threadId,
        turnId,
        kind: ['Edit', 'Write', 'MultiEdit'].includes(String(request.tool_name))
          ? 'file'
          : 'command',
        description:
          String(request.tool_name || 'Claude Tool') +
          '\n' +
          JSON.stringify(input, null, 2).slice(0, 20000),
        reason:
          typeof request.decision_reason === 'string'
            ? request.decision_reason
            : undefined,
      }

      this.permissions.set(id, pending)

      this.gateway.broadcast('approval.request', pending.approval, threadId)
    }
  }

  /** Resolve one card only if it belongs to the indicated conversation.
   * @param threadId Owner of the pending card.
   * @param id CLI control request identifier.
   */
  private clearPermission(threadId: string, id: string) {
    const pending = this.permissions.get(id)

    if (pending?.threadId !== threadId) {
      return
    }

    this.permissions.delete(id)

    this.gateway.broadcast(
      pending.question ? 'input.resolved' : 'approval.resolved',
      { id, threadId },
      threadId,
    )
  }

  /** Clear cards after a task finishes or is interrupted.
   * @param threadId Completed conversation.
   */
  private clearPermissions(threadId: string) {
    for (const [id, pending] of this.permissions) {
      if (pending.threadId === threadId) {
        this.clearPermission(threadId, id)
      }
    }
  }

  /** Stop private work and release the dedicated attachment store. */
  close() {
    this.closing = true

    this.online = false

    this.adapter.close()

    this.adapter.computerUse?.close()

    this.mail.cancel()

    this.attachments.close()
  }
}
