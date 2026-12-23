import { ClientRequests } from '../services/ClientRequests'
import { openChatFile } from '../services/ChatFiles'
import { conversationSnapshotLimit } from '@coder/protocol/thread'
import type {
  RemoteMessage,
  RemoteTurn,
  RemoteUsage,
  RemoteCliAuthentication,
  RemoteModel,
} from '@coder/protocol/remote'
import type { AgentClient, AgentGateway } from '../websocket/AgentGateway'
import { ProjectRegistry } from '../project/ProjectRegistry'
import { providerProjects } from '../handlers/providerProjects'
import { AttachmentStore } from '../services/AttachmentStore'
import type { StoredAttachment } from '../services/AttachmentStore'
import { PromptQueue } from '../services/PromptQueue'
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
import type { ComputerBattery } from '../services/ComputerBattery'
import type { ComputerTemperature } from '../services/ComputerTemperature'
import { AcpAdapter } from './AcpAdapter'
import type { AcpSession } from './AcpSessions'
import { acpObject, type AcpFrame } from './AcpProcess'
import type { CliProvider } from '@coder/protocol/apiConnections'
import type { EventEmitter } from 'node:events'
import { ComputerUseRecords } from '../services/ComputerUseRecords'

/** Shared remote operations implemented by ACP and native exec adapters. */
export type RuntimeAdapter = Pick<
  AcpAdapter,
  | 'initialize'
  | 'sessions'
  | 'listModels'
  | 'skills'
  | 'approvals'
  | 'inputs'
  | 'respond'
  | 'respondInput'
  | 'interrupt'
  | 'steer'
  | 'validateSettings'
  | 'close'
> & {
  computerUse?: ComputerUseRecords
  driver: { provider: CliProvider; label: string }
  on: EventEmitter['on']
  busy?: () => boolean
  activeProcessId?: (threadId: string) => number | undefined
  resetAuthentication?: () => Promise<void>
  refreshModels?: () => Promise<RemoteModel[]>
  active: (
    threadId: string,
  ) => { turn: RemoteTurn; compacting?: boolean } | undefined
  canCompact?: () => boolean
  start: (
    session: AcpSession,
    text: string,
    files: StoredAttachment[],
    model?: string,
    effort?: string,
    compact?: boolean,
    memory?: string,
    knowledgeContext?: string,
  ) => RemoteTurn
}

export interface AcpServices {
  authentication?: {
    read: () => Promise<RemoteCliAuthentication>
    login: () => Promise<RemoteCliAuthentication>
    logout?: () => Promise<RemoteCliAuthentication>
    configure?: (payload: unknown) => Promise<RemoteCliAuthentication>
  }
  queuePath?: string
  usage?: { read: () => Promise<RemoteUsage>; close: () => void }
  battery?: ComputerBattery
  temperature?: ComputerTemperature
  mail?: CompletionMail
}

/** 将手机已有协议路由到 ACP 独立模块，仅声明已实现的能力。 */
export class AcpRuntime {
  private prompts: PromptQueue
  private online = false
  private starting = true
  private recallingMemory = new Set<string>()
  private closing = false
  private failure: string
  private initializing?: Promise<void>
  private loggingOut?: Promise<RemoteCliAuthentication>
  private mail: CompletionMail
  private soulMemory = new SoulTurnMemory((event) =>
    this.gateway.broadcast('soul.activity', event, event.threadId),
  )
  private clientRequests = new ClientRequests()

  /** 连接独立 Acp 服务与共享的传输基础设施。
   * @param adapter ACP 适配器。
   * @param registry ACP 专用项目列表。
   * @param gateway 手机传输网关。
   * @param attachments ACP 专用附件仓库。
   * @param services 可选的设备采集和邮件服务。
   */
  constructor(
    private adapter: RuntimeAdapter,
    private registry: ProjectRegistry,
    private gateway: AgentGateway,
    readonly attachments: AttachmentStore,
    private services: AcpServices = {},
  ) {
    adapter.computerUse = new ComputerUseRecords(
      attachments,
      process.env.CODER_API_CONNECTION_ID || adapter.driver.provider,
    )

    this.failure = `${adapter.driver.label} CLI 正在初始化`

    this.mail = services.mail || new CompletionMail()

    this.prompts = new PromptQueue(
      services.queuePath,
      (snapshot) => {
        gateway.broadcast('promptQueue.updated', snapshot, snapshot.threadId)

        gateway.broadcast('promptQueue.changed', {
          threadId: snapshot.threadId,
          projectId: adapter.sessions.get(snapshot.threadId).projectId,
          ids: snapshot.entries.map((entry) => entry.id),
        })
      },
      (threadId) =>
        this.online &&
        !this.closing &&
        !adapter.sessions.get(threadId).archived &&
        !adapter.active(threadId),
      async (entry) => {
        if (entry.kind === 'compact') {
          return this.compactSession(adapter.sessions.get(entry.threadId))
        }

        return this.handle(
          { version: 1, type: 'request', action: 'turn.start', payload: entry },
          { threads: new Set([entry.threadId]) } as AgentClient,
          attachments.queued(
            entry.projectId,
            entry.attachments.map((file) => file.id),
          ),
        )
      },
    )

    adapter.on('event', (action: string, payload: AcpFrame) => {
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

        this.mail.started(threadId, String(acpObject(payload.turn).id || ''))
      } else if (action === 'turn.delta' && payload.type === 'agentMessage') {
        this.mail.reply(
          threadId,
          String(payload.turnId),
          String(payload.itemId),
          String(payload.delta || ''),
          true,
        )
      } else if (action === 'turn.completed') {
        const turn = payload.turn as RemoteTurn

        adapter.computerUse?.finish(threadId, turn.id)

        void this.mail
          .completed(threadId, payload.turn as RemoteTurn)
          .catch(() =>
            gateway.broadcast('notification.email', {
              threadId,
              status: 'failed',
              message: '邮件发送失败，请检查电脑端 SMTP 配置',
            }),
          )

        if (turn.status === 'completed') {
          this.prompts.complete(threadId, turn.id)
        } else {
          this.prompts.pause(threadId, turn.status === 'failed', turn.error)
        }
      }
    })
  }

  /** 启动支持压缩的 CLI 会话的原生操作。
   * @param session 要压缩的会话。
   */
  private compactSession(session: AcpSession) {
    if (!this.adapter.canCompact?.()) {
      throw new Error('当前 CLI 未提供手动压缩能力，请更新 CLI 后重试')
    }

    if (
      this.adapter.active(session.id) ||
      this.recallingMemory.has(session.id)
    ) {
      throw new Error('请先结束当前任务，再压缩上下文')
    }

    this.adapter.start(session, '', [], undefined, undefined, true)

    this.soulMemory.checkpoint(session.id, 'manualCompaction')

    return { compacting: true }
  }

  /** 更新 CLI 状态，初始化失败仍保留设备和配置服务。
   * @param online CLI 是否已完成初始化。
   * @param message 可展示的初始化错误。
   */
  setOnline(online: boolean, message = '') {
    if (this.closing) {
      return
    }

    this.online = online

    this.starting = false

    this.failure = message

    this.gateway.broadcast(
      online ? 'device.online' : 'device.offline',
      online ? {} : { message },
    )
  }

  /** 合并启动与登录后的初始化，重新加载 CLI 保存的凭据和模型目录。 */
  initialize(): Promise<void> {
    if (this.initializing) {
      return this.initializing
    }

    const pending = this.adapter.initialize().then(() => this.setOnline(true))

    this.initializing = pending

    const clear = () => {
      this.initializing = undefined
    }

    void pending.then(clear, clear)

    return pending
  }

  /** 处理已认证的手机请求，在执行前校验项目、会话与订阅归属。
   * @param message WebSocket 请求。
   * @param client 已认证的手机和订阅状态。
   * @param queuedFiles 已由电脑队列验证并保留的附件。
   */
  async handle(
    message: RemoteMessage,
    client: AgentClient,
    queuedFiles?: StoredAttachment[],
  ): Promise<unknown> {
    const payload = acpObject(message.payload)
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
        this.adapter.busy?.() ||
        this.prompts.pendingIds().length ||
        this.initializing
      ) {
        throw new Error('请先结束当前 CLI 任务再退出登录')
      }

      this.loggingOut = (async () => {
        await this.adapter.resetAuthentication?.()

        const state = await this.services.authentication!.logout!()

        this.setOnline(false, '请登录 ' + this.adapter.driver.label)

        return state
      })().finally(() => {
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
        throw new Error('当前 CLI 不支持此配置方式')
      }

      const state = await (action === 'auth.configure'
        ? this.services.authentication.configure!(payload)
        : action === 'auth.login'
          ? this.services.authentication.login()
          : this.services.authentication.read())

      if (this.loggingOut) {
        return this.loggingOut
      }

      if (
        state.state === 'authenticated' &&
        (!this.online || action === 'auth.configure')
      ) {
        await this.initialize()
      }

      return state
    }

    if (action === 'device.status') {
      return {
        cliProvider: this.adapter.driver.provider,
        online: this.online,
        initializing: this.starting && !this.closing,
        apiBusy:
          this.adapter.busy?.() === true ||
          this.prompts.pendingIds().length > 0,
        message: this.failure,
        pendingPromptIds: this.prompts.pendingIds(),
        version: '0.1.0',
        capabilities: [
          'settings.status',
          'settings.openConfiguration',
          ...(this.services.authentication
            ? ['auth.status', 'auth.login']
            : []),
          ...(this.services.authentication?.logout ? ['auth.logout'] : []),
          ...(this.services.authentication?.configure
            ? ['auth.configure']
            : []),
          ...(this.services.usage ? ['usage.read'] : []),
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
                ...(this.adapter.canCompact?.()
                  ? ['thread.compact', 'promptQueue.compact']
                  : []),
                'thread.permission',
                ...(this.adapter.driver.provider === 'deepseek'
                  ? []
                  : ['thread.permission.ask']),
                'thread.archiveList',
                'thread.archiveRead',
                ...(this.adapter.driver.provider === 'deepseek'
                  ? []
                  : ['turn.steer', 'input.response', 'skill.list']),
                ...[
                  'read',
                  'enqueue',
                  'edit',
                  'take',
                  'move',
                  'remove',
                  'retry',
                  'steer',
                ]
                  .filter(
                    (action) =>
                      action !== 'steer' ||
                      this.adapter.driver.provider !== 'deepseek',
                  )
                  .map((action) => 'promptQueue.' + action),
                'promptQueue.enqueueWhileCompacting',
              ]
            : []),
        ],
      }
    }

    if (action === 'device.battery' && this.services.battery) {
      return this.services.battery.read()
    }

    if (action === 'device.temperature' && this.services.temperature) {
      return this.services.temperature.read()
    }

    if (action === 'settings.status') {
      return { ...this.mail.status(), ...localConfigurationStatus() }
    }

    if (action === 'settings.openConfiguration') {
      return openLocalConfiguration()
    }

    if (action === 'usage.read' && this.services.usage) {
      return this.services.usage.read()
    }

    if (action === 'webpage.read' || action === 'speech.session') {
      return this.clientRequests.handle(action, client, payload)
    }

    if (this.closing || !this.online) {
      throw new Error(
        this.failure ||
          `${this.adapter.driver.label} CLI 未就绪，请在电脑端登录并重启 ${this.adapter.driver.label} 代理`,
      )
    }

    if (action.startsWith('project.') || action.startsWith('directory.')) {
      return providerProjects(this.registry, this.gateway, action, payload)
    }

    if (action === 'model.list') {
      return this.adapter.refreshModels
        ? this.adapter.refreshModels()
        : this.adapter.listModels()
    }

    if (action === 'usage.read') {
      return {
        buckets: [],
        fetchedAt: Date.now(),
        unavailableReason: `${this.adapter.driver.label} ACP 不提供账号额度查询`,
      }
    }

    if (action === 'skill.list') {
      return this.adapter.skills(
        this.registry.resolve(requiredText(payload.projectId, '项目')),
      )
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
        'thread.archiveRead',
        'thread.unarchive',
        'thread.export',
      ].includes(action),
    )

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
      const session = this.adapter.sessions.create(
        projectId,
        cwd,
        effectiveInstructions(userSettings(payload.settings), projectId),
      )

      client.threads.clear()

      client.threads.add(session.id)

      return this.adapter.sessions.public(session)
    }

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
          throw new Error(`${this.adapter.driver.label} 附件操作不支持`)
      }
    }

    const threadId = requiredText(payload.threadId, '会话')
    const session = this.adapter.sessions.get(threadId)

    if (session.projectId !== projectId) {
      throw new Error(`${this.adapter.driver.label} 会话不属于当前项目`)
    }

    this.registry.assertThread(projectId, session.cwd)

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
      if (
        action !== 'thread.export' &&
        Boolean(session.archived) !== (action === 'thread.archiveRead')
      ) {
        throw new Error(
          `请从对应的会话或归档列表打开 ${this.adapter.driver.label} 会话`,
        )
      }

      client.threads.clear()

      client.threads.add(threadId)

      return {
        thread: this.adapter.sessions.public(
          session,
          true,
          action === 'thread.export',
          conversationSnapshotLimit(payload.historyLimit),
        ),
        activeTurnId: this.adapter.active(threadId)?.turn.id || '',
        compacting: this.adapter.active(threadId)?.compacting === true,
        approvals: this.adapter.approvals(threadId),
        questions: this.adapter.inputs(threadId),
        promptQueue: this.prompts.snapshot(threadId),
      }
    }

    if (action === 'thread.rename' || action === 'thread.archive') {
      if (action === 'thread.rename') {
        const name = requiredText(payload.name, '会话名称')

        if (name.length > 100) {
          throw new Error('会话名称不能超过 100 字符')
        }

        const previousName = session.name

        session.name = name

        try {
          this.adapter.sessions.save(session)
        } catch (cause) {
          session.name = previousName

          throw cause
        }

        this.gateway.broadcast('thread.renamed', { projectId, threadId, name })

        return { renamed: true }
      }

      if (this.adapter.active(threadId) || this.recallingMemory.has(threadId)) {
        throw new Error(`请先停止当前 ${this.adapter.driver.label} 任务`)
      }

      this.adapter.sessions.save({ ...session, archived: true })

      this.soulMemory.checkpoint(threadId, 'archived')

      this.gateway.broadcast('thread.archived', { projectId, threadId })

      return { archived: true }
    }

    if (session.archived || !client.threads.has(threadId)) {
      throw new Error(
        `请先打开该项目的未归档 ${this.adapter.driver.label} 会话`,
      )
    }

    if (action === 'thread.resourceProcess') {
      const pid = this.adapter.activeProcessId?.(threadId)

      return pid ? { pid, shared: false } : null
    }

    if (action === 'thread.permission') {
      if (this.adapter.active(threadId) || this.recallingMemory.has(threadId)) {
        throw new Error('请在当前任务结束后修改权限')
      }

      const mode = permissionMode(payload.permissionMode ?? null)

      if (mode === 'ask' && this.adapter.driver.provider === 'deepseek') {
        throw new Error('当前 Deep Code CLI 不支持远程工具审批')
      }

      this.adapter.sessions.save({ ...session, permissionMode: mode })

      const result = { threadId, permissionMode: mode }

      this.gateway.broadcast('thread.permission', result, threadId)

      return result
    }

    if (action === 'thread.context') {
      return { threadId, context: session.context || null }
    }

    if (action === 'thread.compact') {
      if (this.prompts.hasCompaction(threadId)) {
        throw new Error('压缩上下文已在队列中')
      }

      return this.compactSession(session)
    }

    if (action.startsWith('promptQueue.')) {
      return handleProviderQueue(
        {
          provider: 'ACP',
          prompts: this.prompts,
          attachments: this.attachments,
          adapter: this.adapter,
          canCompact:
            action === 'promptQueue.compact' && this.adapter.canCompact?.(),
          compacting:
            action === 'promptQueue.retry' &&
            this.adapter.active(threadId)?.compacting,
        },
        action,
        payload,
        client,
        session,
      )
    }

    if (action === 'approval.response') {
      return this.adapter.respond(
        threadId,
        requiredText(payload.id, '审批'),
        payload.decision,
      )
    }

    if (action === 'input.response') {
      const result = await this.adapter.respondInput(
        threadId,
        requiredText(payload.id, '提问'),
        payload.answers,
      )

      this.soulMemory.answered(threadId, payload.answers)

      return result
    }

    if (action === 'turn.interrupt') {
      return this.adapter.interrupt(
        threadId,
        requiredText(payload.turnId, '任务'),
      )
    }

    if (action === 'turn.start' || action === 'turn.steer') {
      const files =
        queuedFiles ||
        this.attachments.resolve(client, projectId, payload.attachmentIds)
      const text = typeof payload.text === 'string' ? payload.text.trim() : ''

      if ((!text && !files.length) || text.length > 50000) {
        throw new Error(
          `${this.adapter.driver.label} 任务内容不能为空，文本不能超过 50000 字符`,
        )
      }

      const knowledgeContext = turnKnowledgeContext(payload, files)

      if (action === 'turn.steer') {
        const soul = prepareSoulTurn(cwd, text, {
          agentId: userSettings(payload.settings).agentId,
          steering: true,
          generalChat: projectId === 'general-chat',
        })
        const result = this.adapter.steer(
          threadId,
          requiredText(payload.expectedTurnId, '当前任务'),
          text,
          files,
          knowledgeContext,
        )

        this.attachments.retain(files)

        soul?.record(text, files.length)

        return result
      }

      if (this.adapter.active(threadId) || this.recallingMemory.has(threadId)) {
        throw new Error(`当前 ${this.adapter.driver.label} 任务尚未结束`)
      }

      this.adapter.validateSettings(payload.model, payload.effort, payload.fast)
      const settings = userSettings(payload.settings)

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

      this.attachments.retain(files)

      let memory: ReturnType<SoulTurnMemory['begin']>

      this.recallingMemory.add(threadId)

      try {
        const recall = await soul?.retrieve(
          payload.soulCitationOffset,
          payload.ragHistory,
        )

        if (this.closing || !this.online) {
          throw new Error('CLI 已离线，本次任务未提交')
        }

        memory = this.soulMemory.begin(
          threadId,
          soul,
          text,
          files.length,
          recall?.citations,
        )
        const model =
          typeof payload.model === 'string' ? payload.model : undefined
        const effort =
          typeof payload.effort === 'string' ? payload.effort : undefined
        const turn = this.adapter.start(
          session,
          text,
          files,
          model,
          effort,
          false,
          recall?.context,
          knowledgeContext,
        )

        memory?.accept(turn)

        if (!queuedFiles && this.adapter.active(threadId)?.turn.id === turn.id) {
          this.prompts.started(threadId, { model, effort, fast: false })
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

    throw new Error(`${this.adapter.driver.label} 暂不支持此操作：` + action)
  }

  /** 停止 ACP 任务，释放附件和邮件状态。 */
  close() {
    this.closing = true

    this.online = false

    this.adapter.close()

    this.adapter.computerUse?.close()

    this.services.usage?.close()

    this.attachments.close()

    this.mail.cancel()
  }
}
