import { ClientRequests } from './ClientRequests'
import type {
  RemoteApproval,
  RemoteMessage,
  RemoteInputRequest,
} from '@coder/protocol/remote'
import { CodexAdapter } from '../codex/CodexAdapter'
import { codexUserMessage } from '../codex/CodexUserMessage'
import { resourceType } from '@coder/protocol/resources'
import type { RemoteItem } from '@coder/protocol/remote'
import { createHash } from 'node:crypto'
import { CodexRpcClient } from '../codex/CodexRpcClient'
import { ProjectRegistry } from '../project/ProjectRegistry'
import { assistantWorkProject } from '../../../../packages/feature-catalog/src/workspace'
import { ProjectDiscovery } from '../project/ProjectDiscovery'
import { browseDirectories, createDirectory } from '../project/DirectoryBrowser'
import { contextUsage, readStoredContext } from '../codex/ContextUsage'
import type { RemoteContextUsage } from '@coder/protocol/remote'
import { AgentGateway, type AgentClient } from '../websocket/AgentGateway'
import { listProjectThreads } from '../handlers/thread.handler'
import { AttachmentStore, type StoredAttachment } from './AttachmentStore'
import { ComputerUseRecords } from './ComputerUseRecords'
import { PromptQueue } from './PromptQueue'
import { turnKnowledgeContext } from './MixedAnswers'
import { inputRequest, inputAnswers } from './UserInput'
import { submitTurn } from '../handlers/turn.handler'
import { CompletionMail } from './CompletionMail'
import { ComputerBattery } from './ComputerBattery'
import { ComputerTemperature } from './ComputerTemperature'
import { effectiveInstructions, userSettings } from './UserSettings'
import { prepareSoulTurn, soulProgress, SoulTurnMemory } from './SoulMemory'
import { readRagHistory } from '@coder/rag'
import { ThreadPermissions, permissionMode } from './ThreadPermissions'
import {
  localConfigurationStatus,
  openLocalConfiguration,
} from './LocalConfiguration'
import { latestHistorySnapshot } from './ThreadHistory'
import { openChatFile, restoreReplyImageViews } from './ChatFiles'
import { conversationSnapshotLimit } from '@coder/protocol/thread'
import { skillReferences } from '@coder/protocol/skillReferences'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  CodexAuthentication,
  readLocalCodexLogin,
} from '../codex/CodexAuthentication'
import type {
  CodexThreadResponse,
  CodexNotification,
  CodexServerRequest,
  CodexItem,
  CodexThread,
} from '../codex/types'

export class AgentRuntime {
  private computerUse: ComputerUseRecords
  private permissions: ThreadPermissions
  private authentication: CodexAuthentication
  private loggingOut?: Promise<unknown>
  private imageViews = new Map<
    string,
    { projectId: string; cwd: string; path: string }
  >()
  private liveReplyItems = new Map<
    string,
    { turnId: string; items: Map<string, CodexItem> }
  >()
  private soulMemory = new SoulTurnMemory((event) =>
    this.gateway.broadcast('soul.activity', event, event.threadId),
  )
  private clientRequests = new ClientRequests()
  private loaded = new Map<string, string>()
  private archivedThreads = new Map<string, string>()
  private starting = new Set<string>()
  private reloading = new Set<string>()
  private pendingTurnStarts = new Map<
    string,
    { submitted: boolean; settled: boolean; completed: Map<string, string> }
  >()
  private compacting = new Set<string>()
  private active = new Map<string, string>()
  private retryAttempts = new Map<string, { turnId: string; count: number }>()
  private contexts = new Map<
    string,
    { usage: RemoteContextUsage; turnId?: string }
  >()
  private modelContexts = new Map<string, RemoteContextUsage>()
  private approvals = new Map<
    string,
    { approval: RemoteApproval; rpcId: string | number }
  >()
  private online = true
  private offlineReason = ''
  private selections = new WeakMap<AgentClient, number>()
  private discovery: ProjectDiscovery
  private instructions = new Map<string, string>()
  private eventRevisions = new Map<string, number>()
  private checkingCompletions = new Map<string, object>()
  private recoveredTurns = new Map<string, string>()
  private questions = new Map<
    string,
    { request: RemoteInputRequest; rpcId: string | number }
  >()
  readonly prompts: PromptQueue

  /**
   * 注册 Codex 的事件与审批处理器。
   * @param adapter Codex 原始协议与远程业务协议的适配器。
   * @param rpc 用于标准输入输出通信的 Codex RPC 客户端。
   * @param registry 电脑端配置的项目白名单。
   * @param gateway 负责认证、请求响应和事件广播的 WebSocket 网关。
   * @param desktopStatePath 可选桌面项目名称文件路径。
   * @param attachments 附件仓库，测试可注入隔离目录。
   * @param mail 任务完成通知，测试可注入无外部发信的实现。
   * @param battery 电脑电量采集器，不依赖 Codex 进程。
   * @param queuePath 电脑私有的引导队列存储文件，测试可省略。
   * @param temperature 独立的电脑温度采集器。
   */
  constructor(
    private adapter: CodexAdapter,
    private rpc: CodexRpcClient,
    private registry: ProjectRegistry,
    private gateway: AgentGateway,
    desktopStatePath?: string,
    readonly attachments = new AttachmentStore(),
    private mail = new CompletionMail(),
    private battery?: ComputerBattery,
    queuePath?: string,
    private temperature?: ComputerTemperature,
  ) {
    this.computerUse = new ComputerUseRecords(
      attachments,
      process.env.CODER_API_CONNECTION_ID ||
        process.env.CODER_CODEX_PROFILE ||
        'codex',
    )

    this.permissions = new ThreadPermissions(
      queuePath ? queuePath + '.permissions.json' : undefined,
    )

    this.authentication = new CodexAuthentication(rpc, readLocalCodexLogin)

    this.discovery = new ProjectDiscovery(adapter, registry, desktopStatePath)

    this.prompts = new PromptQueue(
      queuePath,
      (snapshot) => {
        this.gateway.broadcast(
          'promptQueue.updated',
          snapshot,
          snapshot.threadId,
        )

        // 只广播队列标识，手机切换到其他会话后也能释放已经发送的本地缓存。
        this.gateway.broadcast('promptQueue.changed', {
          threadId: snapshot.threadId,
          projectId:
            snapshot.entries[0]?.projectId ||
            this.loaded.get(snapshot.threadId),
          ids: snapshot.entries.map((entry) => entry.id),
        })
      },
      (threadId) =>
        this.online &&
        this.loaded.has(threadId) &&
        !this.active.has(threadId) &&
        !this.starting.has(threadId) &&
        !this.reloading.has(threadId) &&
        !this.compacting.has(threadId),
      async (entry) => {
        if (entry.kind === 'compact') {
          return this.compactThread(entry.threadId)
        }

        const queuedAttachments = this.attachments.queued(
          entry.projectId,
          entry.attachments.map((item) => item.id),
        )
        const client = { threads: new Set([entry.threadId]) } as AgentClient

        return this.handle(
          { version: 1, type: 'request', action: 'turn.start', payload: entry },
          client,
          queuedAttachments,
        )
      },
    )

    rpc.on('notification', (method, payload) => {
      this.handleEvent(method, payload || {})
    })

    rpc.on('serverRequest', (message) => {
      this.handleApproval(message)
    })

    rpc.on('offline', (message) => {
      this.computerUse.close()

      this.online = false

      this.offlineReason = message

      this.adapter.clearUsage()

      this.active.clear()

      this.approvals.clear()

      this.questions.clear()

      this.contexts.clear()

      this.modelContexts.clear()

      this.starting.clear()

      this.pendingTurnStarts.clear()

      this.soulMemory.clear()

      for (const threadId of this.loaded.keys()) {
        this.prompts.failCompaction(
          threadId,
          'Codex 已断开，请核对会话后继续压缩',
        )
      }

      this.compacting.clear()

      this.loaded.clear()

      this.liveReplyItems.clear()

      this.instructions.clear()

      this.eventRevisions.clear()

      this.checkingCompletions.clear()

      this.recoveredTurns.clear()

      this.mail.cancel()

      this.gateway.broadcast('device.offline', { message })
    })

    rpc.on('online', () => {
      this.online = true

      this.offlineReason = ''

      this.gateway.broadcast('device.online', {})
    })
  }

  /**
   * 校验必填文本字段。
   * @param value 待校验的数据字段。
   * @param label 显示在校验错误中的字段名称。
   */
  private text(value: unknown, label: string) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(label + '不能为空')
    }

    return value.trim()
  }

  /**
   * 确认操作目标已在当前连接中打开。
   * @param client 当前已建立连接的手机客户端及会话订阅状态。
   * @param threadId 目标会话标识，用于限制事件订阅和操作范围。
   * @param projectId 电脑端配置的项目标识。
   */
  private assertLoaded(
    client: AgentClient,
    threadId: string,
    projectId: string,
  ) {
    if (
      !client.threads.has(threadId) ||
      this.loaded.get(threadId) !== projectId
    ) {
      throw new Error('请先打开该项目的会话')
    }
  }

  /**
   * 路由手机请求，并限制到项目白名单和已打开的会话。
   * @param message 业务消息或向调用方展示的错误文案。
   * @param client 当前已建立连接的手机客户端及会话订阅状态。
   * @param queuedAttachments 仅电脑后台调度器提供的已保留附件。
   */
  async handle(
    message: RemoteMessage,
    client: AgentClient,
    queuedAttachments?: StoredAttachment[],
  ) {
    const payload = (message.payload || {}) as Record<string, unknown>

    if (
      this.loggingOut &&
      message.action !== 'device.status' &&
      message.action !== 'auth.logout'
    ) {
      throw new Error('正在退出登录，请稍后重试')
    }

    if (message.action === 'auth.logout') {
      if (this.loggingOut) {
        return this.loggingOut
      }

      if (
        !this.online ||
        this.active.size ||
        this.starting.size ||
        this.compacting.size ||
        this.prompts.pendingIds().length
      ) {
        throw new Error('请先结束 Codex 任务并确认代理在线后再退出登录')
      }

      this.loggingOut = this.authentication.logout().finally(() => {
        this.loggingOut = undefined
      })

      return this.loggingOut
    }

    if (message.action === 'project.catalog') {
      return this.registry.catalog()
    }

    if (
      message.action === 'auth.status' ||
      message.action === 'auth.login' ||
      message.action === 'auth.configure'
    ) {
      if (!this.online) {
        throw new Error('Codex 进程未连接，请检查电脑代理后重新检查登录状态')
      }

      if (message.action === 'auth.configure') {
        return this.authentication.configure(payload)
      }

      return message.action === 'auth.login'
        ? this.authentication.login()
        : this.authentication.read()
    }

    if (
      message.action === 'webpage.read' ||
      message.action === 'speech.session'
    ) {
      return this.clientRequests.handle(message.action, client, payload)
    }

    if (message.action === 'device.battery') {
      if (!this.battery) {
        throw new Error('电脑电量采集服务未启动')
      }

      return this.battery.read()
    }

    if (message.action === 'device.temperature') {
      if (!this.temperature) {
        throw new Error('电脑温度采集服务未启动，请更新电脑代理')
      }

      return this.temperature.read()
    }

    if (message.action === 'settings.status') {
      return { ...this.mail.status(), ...localConfigurationStatus() }
    }

    if (message.action === 'settings.openConfiguration') {
      return openLocalConfiguration()
    }

    if (message.action === 'directory.list') {
      return browseDirectories(
        typeof payload.path === 'string' ? payload.path.trim() : '',
        typeof payload.cursor === 'string' ? payload.cursor : undefined,
      )
    }

    if (message.action === 'directory.create') {
      return createDirectory(
        this.text(payload.path, '电脑父目录'),
        this.text(payload.name, '文件夹名称'),
      )
    }

    if (!this.online) {
      if (message.action === 'device.status') {
        return {
          online: false,
          message: this.offlineReason || 'Codex 进程已退出，请重启电脑代理',
          pendingPromptIds: this.prompts.pendingIds(),
          capabilities: [
            'settings.status',
            'settings.openConfiguration',
            'directory.list',
            'directory.create',
            ...(this.battery ? ['device.battery'] : []),
            ...(this.temperature ? ['device.temperature'] : []),
          ],
          version: '0.3.0',
        }
      }

      throw new Error('Codex 进程已退出，请重启电脑代理')
    }

    if (message.action === 'project.list') {
      if (payload.forceReload === true) {
        await this.adapter.syncDesktopHistory()
      }

      const projects = await this.discovery.list(payload.forceReload === true)

      if (payload.sidebar !== true) {
        return projects
      }
      const running = new Map<string, string[]>()

      for (const threadId of this.active.keys()) {
        const projectId = this.loaded.get(threadId)

        if (!projectId) {
          continue
        }
        const ids = running.get(projectId) ?? []

        ids.push(threadId)

        running.set(projectId, ids)
      }

      return projects.map((project) => ({
        ...project,
        runningThreadIds: running.get(project.id) ?? [],
      }))
    }

    if (message.action === 'project.chat') {
      const project =
        payload.projectId === assistantWorkProject.id
          ? this.registry.ensureAssistantWorkspace()
          : this.registry.ensureChat()

      this.gateway.broadcast('projects.changed', {})

      return project
    }

    if (message.action === 'project.add') {
      const previous = this.registry.list()
      const project = this.registry.add(
        this.text(payload.path, '电脑目录'),
        this.text(payload.name, '项目名称'),
      )

      if (!previous.some((item) => item.id === project.id)) {
        this.gateway.broadcast('projects.changed', {})
      }

      return project
    }

    if (message.action === 'project.rename') {
      const project = this.registry.rename(
        this.text(payload.projectId, '项目'),
        this.text(payload.name, '项目名称'),
      )

      this.gateway.broadcast('projects.changed', {})

      return project
    }

    if (message.action === 'project.remove') {
      const projects = this.registry.remove(
        this.text(payload.projectId, '项目'),
      )

      this.gateway.broadcast('projects.changed', {})

      return projects
    }

    if (message.action === 'project.reorder') {
      const projects = this.registry.reorder(payload.ids)

      this.gateway.broadcast('projects.changed', {})

      return projects
    }

    if (message.action === 'device.status') {
      return {
        online: true,
        apiBusy:
          this.active.size > 0 ||
          this.starting.size > 0 ||
          this.compacting.size > 0 ||
          this.prompts.pendingIds().length > 0,
        pendingPromptIds: this.prompts.pendingIds(),
        capabilities: [
          'auth.status',
          'auth.login',
          ...(process.platform === 'linux' &&
          !process.env.CODER_API_CONNECTION_ID
            ? ['auth.configure']
            : []),
          ...(!process.env.CODER_API_CONNECTION_ID ? ['auth.logout'] : []),
          'speech.session',
          'attachment.upload',
          'image.prepare',
          'directory.list',
          'directory.create',
          'project.remove',
          'thread.compact',
          'promptQueue.compact',
          'thread.context',
          'thread.permission',
          'thread.permission.ask',
          'thread.read',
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
          'turn.fast',
          'settings.status',
          'settings.openConfiguration',
          'usage.reset',
          ...(this.battery ? ['device.battery'] : []),
          ...(this.temperature ? ['device.temperature'] : []),
        ],
        version: '0.3.0',
      }
    }

    if (message.action === 'usage.read') {
      return this.adapter.readUsage()
    }

    if (message.action === 'usage.reset') {
      const key = this.text(payload.idempotencyKey, '重置操作标识')

      if (key.length > 128) {
        throw new Error('重置操作标识过长')
      }
      const creditId =
        payload.creditId === undefined
          ? undefined
          : this.text(payload.creditId, '重置资格')

      if (creditId && creditId.length > 512) {
        throw new Error('重置资格标识过长')
      }
      const result = await this.adapter.consumeUsageReset(key, creditId)

      this.gateway.broadcast('usage.updated', result.usage)

      return result
    }

    if (message.action === 'model.list') {
      return (await this.adapter.listModels()).map((model) => {
        const contextWindow = this.modelContexts.get(model.id)?.contextWindow

        return contextWindow ? { ...model, contextWindow } : model
      })
    }

    if (message.action === 'thread.archiveList') {
      const result = await this.adapter.threadList(
        undefined,
        typeof payload.cursor === 'string' ? payload.cursor : undefined,
        true,
      )
      const threads = result.data.flatMap((stored) => {
        this.registry.discover(stored.cwd)
        const project = this.registry
          .list(true)
          .find((item) =>
            process.platform === 'win32'
              ? item.path.toLowerCase() === resolve(stored.cwd).toLowerCase()
              : item.path === resolve(stored.cwd),
          )

        if (!project) {
          return []
        }

        this.archivedThreads.set(stored.id, project.id)

        return [
          {
            ...this.adapter.thread(stored, project.id),
            archived: true,
            readOnly: true,
            turns: [],
          },
        ]
      })

      return { threads, nextCursor: result.nextCursor }
    }

    const projectId = this.text(payload.projectId, '项目')
    const cwd = this.registry.resolve(
      projectId,
      // 引导使用已打开的活动任务，只校验项目白名单和会话归属，避免磁盘目录检查阻塞提交。
      ![
        'thread.list',
        'thread.read',
        'thread.export',
        'thread.archiveRead',
        'thread.unarchive',
        'turn.steer',
        'promptQueue.steer',
      ].includes(message.action),
    )

    if (message.action === 'file.open') {
      return openChatFile(
        this.attachments,
        projectId,
        cwd,
        payload.path,
        payload.reveal === true,
      )
    }

    if (message.action === 'file.prepare') {
      return this.attachments.snapshot(
        projectId,
        cwd,
        this.text(payload.path, '文件路径'),
      )
    }

    if (message.action === 'image.prepare') {
      const threadId = this.text(payload.threadId, '会话')
      const itemId = this.text(payload.itemId, '图片记录')
      const key = JSON.stringify([threadId, itemId])
      let record = this.imageViews.get(key)

      if (!record || record.projectId !== projectId) {
        const stored = await this.adapter.readThread(threadId)

        this.registry.assertThread(projectId, stored.thread.cwd)

        this.rememberThreadImages(projectId, stored.thread)

        record = this.imageViews.get(key)
      }

      if (!record || record.projectId !== projectId) {
        throw new Error('会话记录中没有可读取的图片来源')
      }

      this.registry.assertThread(projectId, record.cwd)

      return this.attachments.snapshotImage(projectId, cwd, record.path, key)
    }

    if (message.action === 'file.preview') {
      return this.attachments.previewText(
        projectId,
        this.text(payload.id, '文件'),
      )
    }

    if (message.action === 'skill.list') {
      return this.adapter.listSkills(cwd, payload.forceReload === true)
    }

    if (message.action === 'soul.progress') {
      return soulProgress(
        cwd,
        userSettings(payload.settings).agentId,
        projectId === 'general-chat',
      )
    }

    if (message.action === 'thread.list') {
      return listProjectThreads(
        this.adapter,
        cwd,
        projectId,
        typeof payload.cursor === 'string' ? payload.cursor : undefined,
      )
    }

    if (message.action === 'thread.start') {
      const selection = (this.selections.get(client) || 0) + 1

      this.selections.set(client, selection)

      const settings = userSettings(payload.settings)
      const result = await this.adapter.startThread(
        cwd,
        effectiveInstructions(settings, projectId),
      )
      const thread = this.adapter.thread(result.thread, projectId)

      thread.permissionMode = this.permissions.get(thread.id)

      this.loaded.set(thread.id, projectId)

      this.instructions.set(
        thread.id,
        effectiveInstructions(settings, projectId),
      )

      if (this.selections.get(client) === selection) {
        client.threads.clear()

        client.threads.add(thread.id)
      }

      return thread
    }

    if (message.action.startsWith('attachment.')) {
      switch (message.action) {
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
    const threadId = this.text(payload.threadId, '会话')

    if (this.reloading.has(threadId)) {
      throw new Error('会话正在刷新，请稍后重试')
    }

    if (message.action === 'thread.unarchive') {
      const { thread } = await this.adapter.readThread(threadId, false, 1)

      this.registry.assertThread(projectId, thread.cwd)

      await this.adapter.unarchiveThread(thread)

      this.archivedThreads.delete(threadId)

      return { archived: false }
    }

    if (
      message.action === 'thread.rename' ||
      message.action === 'thread.archive'
    ) {
      const stored = await this.adapter.readThread(threadId)

      this.registry.assertThread(projectId, stored.thread.cwd)

      if (message.action === 'thread.rename') {
        const name = this.text(payload.name, '会话名称')

        if (name.length > 100) {
          throw new Error('会话名称不能超过 100 字符')
        }

        await this.adapter.renameThread(threadId, name)

        this.gateway.broadcast('thread.renamed', { projectId, threadId, name })

        return { renamed: true }
      }

      if (
        this.active.has(threadId) ||
        this.starting.has(threadId) ||
        stored.thread.turns?.some((turn) => turn.status === 'inProgress')
      ) {
        throw new Error('请先停止当前会话的任务')
      }

      if (this.prompts.snapshot(threadId).entries.length) {
        throw new Error('请先处理或移除该会话的电脑引导队列，再归档会话')
      }

      await this.adapter.archiveThread(threadId)

      this.soulMemory.checkpoint(threadId, 'archived')

      this.archivedThreads.set(threadId, projectId)

      this.loaded.delete(threadId)

      this.liveReplyItems.delete(threadId)

      this.recoveredTurns.delete(threadId)

      this.gateway.broadcast('thread.archived', { projectId, threadId })

      return { archived: true }
    }

    if (
      message.action === 'thread.resume' ||
      message.action === 'thread.read' ||
      message.action === 'thread.export' ||
      message.action === 'thread.archiveRead'
    ) {
      const archived = message.action === 'thread.archiveRead'
      const historyLimit = conversationSnapshotLimit(payload.historyLimit)
      const cursor =
        message.action === 'thread.read' &&
        typeof payload.historyCursor === 'string'
          ? payload.historyCursor
          : undefined
      const paged =
        message.action !== 'thread.export' &&
        payload.historyLimit !== undefined &&
        payload.forceReload !== true

      if (archived && this.archivedThreads.get(threadId) !== projectId) {
        throw new Error('请从归档列表选择会话后查看')
      }

      const selection = (this.selections.get(client) || 0) + 1

      if (!cursor) {
        this.selections.set(client, selection)
      }

      const settings = userSettings(payload.settings)
      let alreadyLoaded = this.loaded.has(threadId)
      const eventRevision = this.eventRevisions.get(threadId) || 0
      let stored = cursor
        ? await this.adapter.readOlderHistory(threadId, cursor, historyLimit)
        : await this.adapter.readThread(
            threadId,
            false,
            paged ? historyLimit : undefined,
          )

      this.registry.assertThread(projectId, stored.thread.cwd)
      let forceReloaded = false

      if (message.action === 'thread.resume' && payload.forceReload === true) {
        if (
          this.active.has(threadId) ||
          this.starting.has(threadId) ||
          this.compacting.has(threadId) ||
          stored.thread.status?.type === 'active' ||
          (stored.thread.status?.type !== 'idle' &&
            stored.thread.status?.type !== 'notLoaded' &&
            stored.thread.turns?.some((turn) => turn.status === 'inProgress'))
        ) {
          throw new Error('当前会话正在运行，请任务结束后再获取桌面会话')
        }

        if (this.reloading.has(threadId)) {
          throw new Error('会话正在刷新，请稍后重试')
        }

        this.reloading.add(threadId)

        let invalidateCache = true

        try {
          forceReloaded = await this.adapter.reloadThread(threadId)

          invalidateCache = forceReloaded

          if (!forceReloaded) {
            throw new Error('未找到该会话的桌面历史，无法获取桌面会话')
          }

          stored = await this.adapter.readThread(threadId, true)

          this.registry.assertThread(projectId, stored.thread.cwd)

          alreadyLoaded = false
        } catch (error) {
          this.reloading.delete(threadId)

          throw error
        } finally {
          if (invalidateCache) {
            this.loaded.delete(threadId)

            this.instructions.delete(threadId)

            this.contexts.delete(threadId)
          }
        }
      }

      if (!cursor && this.selections.get(client) === selection) {
        client.threads.clear()

        client.threads.add(threadId)
      }

      let result: CodexThreadResponse
      let readOnly = message.action !== 'thread.resume'

      try {
        result =
          readOnly || this.loaded.has(threadId)
            ? stored
            : await this.adapter.resumeThread(
                threadId,
                cwd,
                effectiveInstructions(settings, projectId),
                forceReloaded,
                this.permissions.get(threadId),
                stored.historyCursor === undefined ? undefined : stored,
              )
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.includes('already has an active writer')
        ) {
          result = stored

          readOnly = true
        } else {
          if (this.selections.get(client) === selection) {
            client.threads.delete(threadId)
          }

          throw error
        }
      } finally {
        if (forceReloaded) {
          this.reloading.delete(threadId)
        }
      }

      if (!readOnly) {
        this.loaded.set(threadId, projectId)

        if (!alreadyLoaded) {
          this.instructions.set(
            threadId,
            effectiveInstructions(settings, projectId),
          )
        }
      }

      this.rememberThreadImages(projectId, result.thread)

      const thread = this.adapter.thread(
        result.thread,
        projectId,
        message.action !== 'thread.export',
        historyLimit,
      )

      const originalItems = new Map(
        (result.thread.turns || []).flatMap((turn) =>
          (turn.items || []).map((item) => [item.id, item] as const),
        ),
      )

      for (const turn of thread.turns) {
        for (const item of turn.items) {
          const original = originalItems.get(item.id)

          if (original) {
            this.restoreToolAttachments(
              projectId,
              thread.id,
              turn.id,
              original,
              item,
              true,
            )

            this.restoreUserAttachments(
              projectId,
              thread.id,
              result.thread.cwd,
              original,
              item,
            )
          }
        }

        restoreReplyImageViews(
          this.attachments,
          projectId,
          thread.id,
          result.thread.cwd,
          turn,
          originalItems,
        )
      }

      thread.readOnly = readOnly

      thread.permissionMode = this.permissions.get(threadId)

      thread.archived = archived

      if (cursor) {
        return {
          thread,
          historyCursor: result.historyCursor,
          historyReduced: result.historyReduced,
        }
      }

      if (archived) {
        this.loaded.delete(threadId)
      }

      const liveContext = this.contexts.get(threadId)
      const storedContext =
        liveContext && this.adapter.contextModel(threadId, liveContext.turnId)
          ? null
          : await readStoredContext(result.thread.path)

      if (storedContext) {
        const { model, ...usage } = storedContext

        this.rememberModelContext(model, usage)

        thread.context = liveContext?.usage ?? usage
      } else {
        thread.context = liveContext?.usage ?? null
      }
      const lastTurn = thread.turns[thread.turns.length - 1]
      const queueCompaction = this.prompts.compactionTurn(threadId)
      const settled =
        (queueCompaction === undefined || queueCompaction === lastTurn?.id) &&
        (result.thread.status?.type === 'idle' ||
          (!result.thread.status &&
            Boolean(lastTurn) &&
            lastTurn?.id === this.active.get(threadId) &&
            ['completed', 'failed', 'interrupted'].includes(
              lastTurn?.status || '',
            )))
      const snapshotCurrent =
        eventRevision === (this.eventRevisions.get(threadId) || 0)
      const checkingCompletion = this.checkingCompletions.has(threadId)

      if (!readOnly && settled && snapshotCurrent && !checkingCompletion) {
        if (
          lastTurn &&
          ['completed', 'failed', 'interrupted'].includes(lastTurn.status)
        ) {
          this.soulMemory.completed(threadId, lastTurn)
        }

        this.active.delete(threadId)

        this.starting.delete(threadId)

        this.compacting.delete(threadId)

        // 完成通知丢失时只由实际任务标识收尾队列，旧空闲快照不能释放新任务。
        if (lastTurn?.status === 'completed') {
          this.prompts.complete(threadId, lastTurn.id)
        } else if (
          lastTurn &&
          ['failed', 'interrupted'].includes(lastTurn.status)
        ) {
          this.prompts.pause(
            threadId,
            lastTurn.status === 'failed',
            lastTurn.error,
          )
        }
      }

      // 空闲状态是当前运行状态；历史压缩轮可能保留过期的进行中标记。
      if (settled && snapshotCurrent && !checkingCompletion) {
        for (const turn of thread.turns) {
          if (['starting', 'inProgress'].includes(turn.status)) {
            turn.status = 'completed'
          }

          for (const item of turn.items) {
            if (item.type === 'contextCompaction') {
              item.status = 'completed'
            }
          }
        }
      } else if (!archived) {
        // 分页历史可能已把仍在输出的轮次标为完成。只校正运行时确认的同一轮，
        // 让会话恢复和历史导出都能按进行中轮次合并实时消息。
        const activeId = this.active.get(threadId)
        const live =
          activeId && thread.turns.find((turn) => turn.id === activeId)

        if (live && live.status === 'completed') {
          live.status = 'inProgress'

          delete live.completedAt

          delete live.durationMs
        }
      }
      const activeTurn = thread.turns.find(
        (turn) => turn.status === 'inProgress',
      )

      if (
        !settled &&
        snapshotCurrent &&
        activeTurn?.items.some(
          (item) =>
            item.type === 'contextCompaction' && item.status === 'inProgress',
        )
      ) {
        this.compacting.add(threadId)
      }

      if (
        activeTurn &&
        !settled &&
        snapshotCurrent &&
        !readOnly &&
        !alreadyLoaded
      ) {
        this.active.set(threadId, activeTurn.id)
      }

      thread.running = readOnly
        ? Boolean(activeTurn)
        : this.active.has(threadId)

      this.gateway.broadcast('thread.status', {
        threadId,
        projectId: this.loaded.get(threadId),
        running: thread.running,
      })

      return {
        thread:
          message.action === 'thread.export'
            ? thread
            : latestHistorySnapshot(thread, historyLimit),
        activeTurnId: readOnly ? '' : this.active.get(threadId) || '',
        historyCursor: result.historyCursor,
        historyReduced: result.historyReduced,
        forceReloaded,
        compacting: this.compacting.has(threadId),
        approvals: [...this.approvals.values()]
          .map((item) => item.approval)
          .filter((item) => item.threadId === threadId),
        questions: [...this.questions.values()]
          .map((item) => item.request)
          .filter((item) => item.threadId === threadId),
        promptQueue: this.prompts.snapshot(threadId),
      }
    }

    this.assertLoaded(client, threadId, projectId)

    if (message.action === 'thread.resourceProcess') {
      const pid =
        (this.active.has(threadId) || this.compacting.has(threadId)) &&
        this.adapter.processId?.()

      return pid ? { pid, shared: true } : null
    }

    if (message.action === 'thread.permission') {
      if (
        this.active.has(threadId) ||
        this.starting.has(threadId) ||
        this.compacting.has(threadId)
      ) {
        throw new Error('请在当前任务结束后修改权限')
      }

      const mode = this.permissions.set(
        threadId,
        permissionMode(payload.permissionMode ?? null),
      )
      const result = { threadId, permissionMode: mode }

      this.gateway.broadcast('thread.permission', result, threadId)

      return result
    }

    if (message.action.startsWith('promptQueue.')) {
      if (message.action === 'promptQueue.execution') {
        return this.prompts.selectExecution(
          threadId,
          {
            model: payload.model as string | undefined,
            effort: payload.effort as string | undefined,
            fast: payload.fast as boolean | undefined,
          },
          payload.resume === true,
        )
      }

      if (message.action === 'promptQueue.read') {
        const id = typeof payload.id === 'string' ? payload.id : ''

        return {
          ...this.prompts.snapshot(threadId),
          acceptedId:
            id && this.prompts.accepted(id, threadId, projectId)
              ? id
              : undefined,
        }
      }

      const id = this.text(payload.id, '引导标识')

      if (id.length > 128) {
        throw new Error('引导标识过长')
      }

      if (message.action === 'promptQueue.compact') {
        if (this.active.has(threadId)) {
          this.prompts.started(threadId)
        }

        return this.prompts.enqueueCompaction(threadId, projectId, id)
      }

      if (message.action === 'promptQueue.move') {
        return this.prompts.move(threadId, id, payload.targetId)
      }

      if (message.action === 'promptQueue.edit') {
        if (
          typeof payload.text !== 'string' ||
          typeof payload.expectedText !== 'string'
        ) {
          throw new Error('编辑文字与原始文字必须是字符串')
        }

        return this.prompts.edit(
          threadId,
          id,
          payload.text,
          payload.expectedText,
        )
      }

      if (message.action === 'promptQueue.take') {
        if (typeof payload.expectedText !== 'string') {
          throw new Error('原始文字必须是字符串')
        }

        return this.prompts.take(
          threadId,
          id,
          payload.expectedText,
          payload.mode === 'reserve' || payload.mode === 'finish'
            ? payload.mode
            : undefined,
        )
      }

      if (message.action === 'promptQueue.executionTransfer') {
        if (typeof payload.expectedText !== 'string') {
          throw new Error('原始文字必须是字符串')
        }

        return this.prompts.transferExecution(
          threadId,
          id,
          payload.expectedText,
          this.text(payload.target, '目标会话'),
          payload.finish === true,
        )
      }

      if (message.action === 'promptQueue.steer') {
        const expectedTurnId = this.text(payload.expectedTurnId, '当前任务')

        if (
          payload.expectedText !== undefined &&
          typeof payload.expectedText !== 'string'
        ) {
          throw new Error('原始文字必须是字符串')
        }

        if (
          this.compacting.has(threadId) ||
          this.active.get(threadId) !== expectedTurnId
        ) {
          throw new Error('当前任务已变化或正在压缩，引导未发送，请确认后重试')
        }

        return this.prompts.steer(
          threadId,
          id,
          async (entry): Promise<unknown> => {
            const files = this.attachments.queued(
              projectId,
              entry.attachments.map((file) => file.id),
            )

            return this.handle(
              {
                version: 1,
                type: 'request',
                action: 'turn.steer',
                payload: { ...entry, expectedTurnId },
              },
              client,
              files,
            )
          },
          payload.expectedText as string | undefined,
        )
      }

      if (
        message.action === 'promptQueue.remove' ||
        message.action === 'promptQueue.retry'
      ) {
        if (
          this.compacting.has(threadId) &&
          message.action === 'promptQueue.retry'
        ) {
          throw new Error('正在压缩上下文，完成后才能继续队列')
        }

        return this.prompts.update(
          threadId,
          id,
          message.action === 'promptQueue.retry',
        )
      }

      if (message.action !== 'promptQueue.enqueue') {
        throw new Error('不支持该引导队列操作')
      }

      if (this.prompts.accepted(id, threadId, projectId)) {
        return { ...this.prompts.snapshot(threadId), acceptedId: id }
      }

      // 压缩期间仍接收并保存引导，PromptQueue 的 ready 检查负责延后执行。
      const text = typeof payload.text === 'string' ? payload.text.trim() : ''
      const files = this.attachments.resolve(
        client,
        projectId,
        payload.attachmentIds,
      )

      if (
        (!text && !files.length) ||
        text.length > 50000 ||
        (payload.fast !== undefined && typeof payload.fast !== 'boolean')
      ) {
        throw new Error('引导内容、长度或 Fast 参数无效')
      }

      if (this.active.has(threadId)) {
        this.prompts.started(threadId)
      }

      const result = this.prompts.enqueue({
        id,
        projectId,
        threadId,
        text,
        model: typeof payload.model === 'string' ? payload.model : undefined,
        effort: typeof payload.effort === 'string' ? payload.effort : undefined,
        fast: typeof payload.fast === 'boolean' ? payload.fast : undefined,
        attachments: files.map(({ id: fileId, name, size, mime, kind }) => ({
          id: fileId,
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

      this.attachments.retain(files)

      return { ...result, acceptedId: id }
    }

    if (message.action === 'input.response') {
      const id = this.text(payload.id, '提问标识')
      const pending = this.questions.get(id)

      if (!pending || pending.request.threadId !== threadId) {
        throw new Error('这个问题已结束，请刷新会话后查看')
      }

      if (this.compacting.has(threadId)) {
        throw new Error('正在压缩上下文，完成后才能回答问题')
      }

      const answers = inputAnswers(pending.request, payload.answers)

      this.rpc.respond(pending.rpcId, { answers })

      this.soulMemory.answered(threadId, answers)

      this.questions.delete(id)

      this.gateway.broadcast('input.resolved', { id, threadId }, threadId)

      return { resolved: true }
    }

    if (message.action === 'thread.compact') {
      if (this.prompts.hasCompaction(threadId)) {
        throw new Error('压缩上下文已在队列中')
      }

      return this.compactThread(threadId)
    }

    if (message.action === 'turn.start' || message.action === 'turn.steer') {
      if (this.compacting.has(threadId)) {
        throw new Error('正在压缩上下文，完成后才能发送消息或引导')
      }

      const steering = message.action === 'turn.steer'
      const pendingStart = {
        submitted: false,
        settled: false,
        completed: new Map<string, string>(),
      }
      let resumedQueue = false

      if (
        !steering &&
        payload.fast !== undefined &&
        typeof payload.fast !== 'boolean'
      ) {
        throw new Error('Fast 模式参数必须是布尔值')
      }
      const expectedTurnId = steering
        ? this.text(payload.expectedTurnId, '当前任务')
        : ''
      const attachments =
        queuedAttachments ||
        this.attachments.resolve(client, projectId, payload.attachmentIds)
      const text = typeof payload.text === 'string' ? payload.text.trim() : ''

      const knowledgeContext = turnKnowledgeContext(payload, attachments)

      if (!text && !attachments.length) {
        throw new Error('请输入任务内容或添加附件')
      }

      if (text.length > 50000) {
        throw new Error('任务内容不能超过 50000 字符')
      }

      if (steering && this.active.get(threadId) !== expectedTurnId) {
        throw new Error('当前任务已变化或结束，引导未发送，请确认后重新发送')
      }

      if (
        !steering &&
        (this.active.has(threadId) || this.starting.has(threadId))
      ) {
        throw new Error('当前任务尚未结束')
      }

      if (!steering) {
        this.eventRevisions.set(
          threadId,
          (this.eventRevisions.get(threadId) || 0) + 1,
        )

        this.starting.add(threadId)

        this.pendingTurnStarts.set(threadId, pendingStart)
      }

      let memory: ReturnType<SoulTurnMemory['begin']>

      try {
        // 只允许技能目录中已启用的精确引用，手机不能注入任意文件路径。
        const settings = userSettings(payload.settings)
        const instructions = effectiveInstructions(settings, projectId)
        const soul = prepareSoulTurn(cwd, text, {
          agentId: settings.agentId,
          threadId,
          steering,
          generalChat: projectId === 'general-chat',
        })
        const recall = await soul?.retrieve(
          payload.soulCitationOffset,
          payload.ragHistory,
        )
        const soulContext = recall?.context

        if (!this.online) {
          throw new Error('Codex 已离线，本次任务未提交')
        }
        const turnInstructions = [instructions, soulContext]
          .filter(Boolean)
          .join('\n\n')
        const threadInstructions =
          soulContext && !payload.model && !this.adapter.hasTurnModel(threadId)
            ? turnInstructions
            : instructions

        if (
          !steering &&
          this.instructions.get(threadId) !== threadInstructions
        ) {
          await this.adapter.resumeThread(
            threadId,
            cwd,
            threadInstructions,
            false,
            this.permissions.get(threadId),
          )

          this.instructions.set(threadId, threadInstructions)
        }
        // 普通代码片段和 app:// 引用无需阻塞在技能目录查询上。
        const references = skillReferences(text)
        const catalog = references.length
          ? await this.adapter.listSkills(cwd)
          : null
        const skills =
          catalog?.skills.filter(
            (skill) =>
              skill.enabled &&
              references.some(
                (reference) =>
                  reference.name === skill.name &&
                  reference.path.replace(new RegExp('\\\\', 'g'), '/') ===
                    skill.path.replace(new RegExp('\\\\', 'g'), '/'),
              ),
          ) || []

        if (this.compacting.has(threadId)) {
          throw new Error('正在压缩上下文，完成后才能发送消息或引导')
        }

        if (steering) {
          if (this.active.get(threadId) !== expectedTurnId) {
            throw new Error('当前任务已结束，引导未发送，请确认后重新发送')
          }

          // RPC 写入前保留附件，避免已接受引导后手机断线取消文件。
          this.attachments.retain(attachments)

          const result = await this.adapter.steerTurn(
            threadId,
            expectedTurnId,
            text,
            skills,
            attachments,
            knowledgeContext,
          )

          soul?.record(text, attachments.length)

          return result
        }

        // 提交前保留文件，避免手机断线期间删掉 Codex 正在读取的附件。
        this.attachments.retain(attachments)

        this.mail.begin(
          threadId,
          this.registry.list().find((item) => item.id === projectId)?.name ||
            '项目',
          text,
          settings,
        )

        pendingStart.submitted = true

        memory = this.soulMemory.begin(
          threadId,
          soul,
          text,
          attachments.length,
          recall?.citations,
        )
        const execution = {
          model: typeof payload.model === 'string' ? payload.model : undefined,
          effort:
            typeof payload.effort === 'string' ? payload.effort : undefined,
          fast:
            typeof payload.fast === 'boolean' ? payload.fast : undefined,
        }
        const turn = await submitTurn(
          this.adapter,
          threadId,
          text,
          execution.model,
          execution.effort,
          skills,
          attachments,
          execution.fast,
          this.permissions.get(threadId),
          turnInstructions,
          knowledgeContext,
        )

        const reportedContext = this.contexts.get(threadId)

        if (reportedContext?.turnId === turn.id) {
          this.rememberModelContext(
            this.adapter.contextModel(threadId, turn.id),
            reportedContext.usage,
          )
        }

        memory?.accept(turn)

        // Codex may complete before returning a turn ID.
        if (
          pendingStart.completed.has(turn.id) &&
          turn.knowledgeCitations?.length
        ) {
          this.gateway.broadcast(
            'turn.knowledgeCitations',
            { threadId, turnId: turn.id, citations: turn.knowledgeCitations },
            threadId,
          )
        }

        // 启动响应可能先于通知到达；接受后立即占用会话，不能把下一条当作空闲任务。
        if (
          this.pendingTurnStarts.get(threadId) === pendingStart &&
          !pendingStart.settled &&
          !pendingStart.completed.has(turn.id) &&
          !this.active.has(threadId)
        ) {
          this.active.set(threadId, turn.id)

          this.gateway.broadcast('thread.status', {
            threadId,
            turnId: turn.id,
            status: 'inProgress',
            running: true,
          })

          this.gateway.broadcast('turn.started', { threadId, turn }, threadId)
        }

        const completed = pendingStart.completed.get(turn.id)

        if (
          completed === 'completed' ||
          (!completed &&
            !['failed', 'interrupted'].includes(turn.status) &&
            this.active.get(threadId) === turn.id)
        ) {
          resumedQueue = this.prompts.started(
            threadId,
            queuedAttachments ? undefined : execution,
          )
        }

        if (this.active.get(threadId) === turn.id) {
          this.mail.started(threadId, turn.id)
        }

        return turn
      } catch (cause) {
        memory?.cancel()

        if (!steering) {
          this.mail.cancel(threadId)
        }

        throw cause
      } finally {
        if (
          !steering &&
          this.pendingTurnStarts.get(threadId) === pendingStart
        ) {
          this.starting.delete(threadId)

          this.pendingTurnStarts.delete(threadId)

          if (resumedQueue) {
            this.prompts.wake(threadId)
          }
        }
      }
    }

    if (message.action === 'turn.interrupt') {
      const turnId = this.text(payload.turnId, '任务')

      if (this.active.get(threadId) !== turnId) {
        throw new Error('该任务已结束，请刷新会话')
      }

      return this.adapter.interrupt(threadId, turnId)
    }

    if (message.action === 'approval.response') {
      const id = this.text(payload.id, '审批')
      const pending = this.approvals.get(id)

      if (!pending || pending.approval.threadId !== threadId) {
        throw new Error('审批已失效')
      }

      if (payload.decision !== 'accept' && payload.decision !== 'decline') {
        throw new Error('审批决定无效')
      }

      this.rpc.respond(pending.rpcId, { decision: payload.decision })

      this.approvals.delete(id)

      this.gateway.broadcast('approval.resolved', { id, threadId }, threadId)

      return { resolved: true }
    }

    throw new Error('暂不支持此操作：' + message.action)
  }

  /** 空闲通知本身不含任务结果；核对原任务的最终状态后完成记忆和后台引导。
   * @param threadId 已加载的会话。
   * @param turnId 收到空闲通知时的活动任务。
   * @param projectId 已加载会话所属的项目。
   * @param initialDelay 等待正常完成通知的时间。
   */
  private async recoverTurnCompletion(
    threadId: string,
    turnId: string,
    projectId: string,
    initialDelay = 0,
  ) {
    const check = {}

    this.checkingCompletions.set(threadId, check)
    const stillCurrent = () =>
      this.checkingCompletions.get(threadId) === check &&
      this.loaded.get(threadId) === projectId &&
      this.active.get(threadId) === turnId

    try {
      for (const wait of [initialDelay, 250, 1000]) {
        if (wait) {
          await delay(wait, undefined, { ref: false })
        }

        if (!stillCurrent()) {
          return
        }
        let response: CodexThreadResponse

        try {
          response = await this.adapter.readThread(threadId)

          this.registry.assertThread(projectId, response.thread.cwd)
        } catch {
          // 历史可能尚未写入，短暂等待后继续核对原任务。
          continue
        }

        if (!stillCurrent()) {
          return
        }
        const { thread } = response
        const turn = thread.turns?.at(-1)

        if (
          (!thread.status || thread.status.type === 'idle') &&
          turn?.id === turnId &&
          ['completed', 'failed', 'interrupted'].includes(turn.status)
        ) {
          this.recoveredTurns.set(threadId, turnId)

          this.handleEvent('turn/completed', { threadId, turn }, true)

          return
        }
      }
    } finally {
      if (this.checkingCompletions.get(threadId) === check) {
        this.checkingCompletions.delete(threadId)
      }
    }
  }

  /** 将原生会话报告的窗口关联到同一账号的实际模型。
   * @param model 原生轮次或历史确认的模型标识。
   * @param context 最近一次上下文计数。
   */
  private rememberModelContext(
    model: string | undefined,
    context: RemoteContextUsage,
  ) {
    if (
      model &&
      context.contextWindow &&
      Number.isSafeInteger(context.contextWindow) &&
      context.updatedAt >= (this.modelContexts.get(model)?.updatedAt ?? 0)
    ) {
      this.modelContexts.set(model, context)
    }
  }

  /**
   * 转换 Codex 事件，只广播手机需要的数据。
   * @param method Codex 请求或通知的方法名称。
   * @param payload 当前操作对应的业务参数或通知内容。
   * @param recovered 是否由电脑核对任务历史后补发。
   */
  private handleEvent(
    method: string,
    payload: CodexNotification,
    recovered = false,
  ) {
    if (method === 'account/updated') {
      this.adapter.clearUsage()

      this.modelContexts.clear()

      return
    }

    const threadId = payload.threadId || ''
    const projectId = this.loaded.get(threadId)

    if (
      !recovered &&
      method === 'turn/completed' &&
      payload.turn?.id &&
      this.recoveredTurns.get(threadId) === payload.turn.id
    ) {
      return
    }

    if (threadId) {
      this.eventRevisions.set(
        threadId,
        (this.eventRevisions.get(threadId) || 0) + 1,
      )
    }

    if (method === 'thread/compacted') {
      this.soulMemory.automatic(threadId)

      const legacyCompaction =
        !this.active.has(threadId) &&
        this.prompts.compactionTurn(threadId) === ''

      this.compacting.delete(threadId)

      if (!this.active.has(threadId)) {
        this.starting.delete(threadId)
      }

      this.gateway.broadcast(
        'thread.compacted',
        { threadId, turnId: payload.turnId },
        threadId,
      )

      if (legacyCompaction) {
        this.prompts.complete(threadId)
      } else {
        this.prompts.wake(threadId)
      }

      return
    }

    if (method === 'thread/status/changed' && payload.status) {
      const turnId = this.active.get(threadId)
      const queued =
        payload.status.type === 'idle' &&
        Boolean(turnId) &&
        this.prompts.snapshot(threadId).entries.length > 0
      const verifyCompletion =
        payload.status.type === 'idle' &&
        projectId &&
        turnId &&
        !this.reloading.has(threadId) &&
        (queued || this.soulMemory.tracks(threadId, turnId))

      if (verifyCompletion) {
        if (!this.checkingCompletions.has(threadId)) {
          void this.recoverTurnCompletion(
            threadId,
            turnId,
            projectId,
            queued ? 0 : 160,
          ).catch((cause: unknown) =>
            console.warn('任务完成状态核对失败：', cause),
          )
        }
      } else if (
        payload.status.type !== 'active' &&
        !(
          payload.status.type === 'idle' &&
          this.prompts.compactionTurn(threadId) === ''
        )
      ) {
        this.checkingCompletions.delete(threadId)
        const pending = this.pendingTurnStarts.get(threadId)

        if (pending?.submitted) {
          pending.settled = true
        }

        this.active.delete(threadId)

        this.starting.delete(threadId)

        this.compacting.delete(threadId)

        this.clearQuestions(threadId)
      } else {
        this.checkingCompletions.delete(threadId)
      }

      this.gateway.broadcast('thread.status', {
        threadId,
        projectId: this.loaded.get(threadId),
        running: payload.status.type === 'active',
        status: payload.status.type,
      })

      if (
        payload.status.type === 'systemError' ||
        (payload.status.type === 'notLoaded' && !this.reloading.has(threadId))
      ) {
        this.prompts.pause(threadId)
      }

      return
    }

    if (method === 'thread/tokenUsage/updated') {
      const context = contextUsage(
        payload.tokenUsage?.last.totalTokens,
        payload.tokenUsage?.modelContextWindow,
      )

      if (context && this.loaded.has(threadId)) {
        this.contexts.set(threadId, { usage: context, turnId: payload.turnId })

        this.rememberModelContext(
          this.adapter.contextModel(threadId, payload.turnId),
          context,
        )

        if (this.contexts.size > 100) {
          this.contexts.delete(this.contexts.keys().next().value!)
        }

        this.gateway.broadcast(
          'thread.context',
          { threadId, context },
          threadId,
        )
      }

      return
    }

    if (method === 'skills/changed') {
      this.gateway.broadcast('skills.changed', {})

      return
    }

    if (method === 'account/rateLimits/updated') {
      void this.adapter.updateUsage(payload).then((usage) => {
        this.gateway.broadcast('usage.updated', usage)
      })

      return
    }

    if (method === 'turn/started' && payload.turn) {
      const turn = projectId
        ? this.turnWithToolAttachments(projectId, threadId, payload.turn)
        : this.adapter.turn(payload.turn)

      this.soulMemory.started(threadId, turn)

      this.checkingCompletions.delete(threadId)

      this.active.set(threadId, payload.turn.id)

      this.prompts.compactionTurn(threadId, payload.turn.id)

      this.prompts.started(threadId)

      this.mail.started(threadId, payload.turn.id)

      this.gateway.broadcast('thread.status', {
        threadId,
        projectId: this.loaded.get(threadId),
        turnId: payload.turn.id,
        status: 'inProgress',
        running: true,
      })

      this.gateway.broadcast(
        'turn.started',
        {
          threadId,
          turn,
        },
        threadId,
      )
    } else if (method === 'turn/completed' && payload.turn) {
      const compactionTurn = this.prompts.compactionTurn(threadId)

      if (compactionTurn !== undefined && compactionTurn !== payload.turn.id) {
        return
      }

      this.retryAttempts.delete(threadId)

      const pending = this.pendingTurnStarts.get(threadId)

      if (pending?.submitted) {
        pending.completed.set(payload.turn.id, payload.turn.status)
      }

      if (
        this.active.has(threadId) &&
        this.active.get(threadId) !== payload.turn.id
      ) {
        return
      }

      this.checkingCompletions.delete(threadId)

      this.active.delete(threadId)

      this.compacting.delete(threadId)

      const live = this.liveReplyItems.get(threadId)
      const original = payload.turn
      const originals = new Map(original.items?.map((item) => [item.id, item]))

      if (live?.turnId === original.id) {
        this.liveReplyItems.delete(threadId)

        if (original.status === 'completed') {
          for (const [id, item] of live.items) {
            const snapshot = originals.get(id)

            if (!snapshot) {
              originals.set(id, item)
            } else if (snapshot.type === item.type && item.type === 'imageView') {
              originals.set(id, { ...snapshot, path: snapshot.path || item.path })
            } else if (snapshot.type === item.type && !snapshot.text) {
              originals.set(id, { ...snapshot, text: item.text })
            }
          }
        }
      }

      const completed = projectId
        ? this.turnWithToolAttachments(projectId, threadId, {
            ...original,
            items: [...originals.values()],
          })
        : this.adapter.turn(original)

      this.soulMemory.completed(threadId, completed)

      this.gateway.broadcast('thread.status', {
        threadId,
        projectId,
        turnId: payload.turn.id,
        status: payload.turn.status,
        running: false,
      })

      void this.mail.completed(threadId, completed).catch(() => {
        this.gateway.broadcast('notification.email', {
          threadId,
          status: 'failed',
          message: '邮件发送失败，请检查电脑端 SMTP 配置或授权码',
        })
      })

      this.starting.delete(threadId)

      for (const [id, pending] of this.approvals) {
        if (pending.approval.threadId === threadId) {
          this.approvals.delete(id)
        }
      }

      this.gateway.broadcast(
        'turn.completed',
        {
          threadId,
          turn: completed,
        },
        threadId,
      )

      this.computerUse.finish(threadId, payload.turn.id)

      this.clearQuestions(threadId)

      if (payload.turn.status === 'completed') {
        this.prompts.complete(threadId, payload.turn.id)
      } else {
        this.prompts.pause(
          threadId,
          payload.turn.status === 'failed',
          completed.error,
        )
      }
    } else if (
      method === 'item/agentMessage/delta' ||
      method === 'item/reasoning/summaryTextDelta' ||
      method === 'item/commandExecution/outputDelta'
    ) {
      if (method === 'item/agentMessage/delta') {
        this.mail.reply(
          threadId,
          payload.turnId || '',
          payload.itemId || '',
          payload.delta || '',
          true,
        )
      }

      this.gateway.broadcast(
        'turn.delta',
        {
          threadId,
          turnId: payload.turnId,
          itemId: payload.itemId,
          type:
            method === 'item/agentMessage/delta'
              ? 'agentMessage'
              : method === 'item/reasoning/summaryTextDelta'
                ? 'reasoning'
                : 'commandExecution',
          delta: payload.delta,
        },
        threadId,
      )
    } else if (
      (method === 'item/started' || method === 'item/completed') &&
      payload.item
    ) {
      const projectId = this.loaded.get(threadId)
      const { item: source, turnId } = payload

      // 完成通知有时省略执行项，保留已经收到的图片来源和最终答复。
      if (
        projectId &&
        turnId &&
        ((source.type === 'imageView' && source.path) ||
          (method === 'item/completed' &&
            source.type === 'agentMessage' &&
            source.phase !== 'commentary'))
      ) {
        const current = this.liveReplyItems.get(threadId)
        const live =
          current?.turnId === turnId
            ? current
            : { turnId, items: new Map<string, CodexItem>() }

        live.items.set(source.id, source)

        this.liveReplyItems.set(threadId, live)
      }

      if (projectId && payload.item.type === 'imageView') {
        this.rememberImage(
          projectId,
          threadId,
          this.registry.resolve(projectId, false),
          payload.item,
        )
      }

      if (payload.item.type === 'contextCompaction') {
        if (method === 'item/started') {
          this.compacting.add(threadId)

          const turnId = this.prompts.compactionTurn(threadId, payload.turnId)

          if (turnId && !this.active.has(threadId)) {
            this.active.set(threadId, turnId)
          }
        } else {
          this.compacting.delete(threadId)

          this.soulMemory.automatic(threadId)
        }
      }

      if (payload.item.type === 'agentMessage') {
        if (method === 'item/completed') {
          this.soulMemory.reply(
            threadId,
            payload.turnId || '',
            payload.item.text || '',
          )
        }

        this.mail.reply(
          threadId,
          payload.turnId || '',
          payload.item.id,
          payload.item.text || '',
        )
      }
      const item = this.adapter.item(
        payload.item.type === 'contextCompaction' ||
          payload.item.type === 'agentMessage'
          ? {
              ...payload.item,
              status:
                payload.item.status ||
                (method === 'item/completed' ? 'completed' : 'inProgress'),
            }
          : payload.item,
      )

      if (projectId) {
        item.status ||= method === 'item/completed' ? 'completed' : 'inProgress'

        this.restoreToolAttachments(
          projectId,
          threadId,
          payload.turnId || '',
          payload.item,
          item,
        )
      }

      if (projectId && payload.item.type === 'userMessage') {
        this.restoreUserAttachments(
          projectId,
          threadId,
          this.registry.resolve(projectId, false),
          payload.item,
          item,
        )
      }

      this.gateway.broadcast(
        'turn.item',
        {
          threadId,
          turnId: payload.turnId,
          item,
        },
        threadId,
      )
    } else if (method === 'turn/diff/updated') {
      this.gateway.broadcast(
        'turn.diff',
        { threadId, turnId: payload.turnId, diff: payload.diff },
        threadId,
      )
    } else if (method === 'error') {
      const willRetry = payload.willRetry === true
      const turnId = payload.turnId || this.active.get(threadId) || ''
      const previous = this.retryAttempts.get(threadId)
      const retryAttempt = willRetry
        ? (previous?.turnId === turnId ? previous.count : 0) + 1
        : undefined

      if (willRetry) {
        this.retryAttempts.set(threadId, { turnId, count: retryAttempt! })
      } else {
        this.retryAttempts.delete(threadId)

        this.starting.delete(threadId)

        this.compacting.delete(threadId)

        this.prompts.failCompaction(
          threadId,
          payload.error?.message || 'Codex 压缩上下文失败',
        )
      }

      this.gateway.broadcast(
        'turn.error',
        {
          threadId,
          turnId,
          willRetry,
          ...(willRetry ? { retryAttempt } : {}),
          message: payload.error?.message || 'Codex 执行失败',
        },
        threadId,
      )
    } else if (method === 'serverRequest/resolved') {
      const id = String(payload.requestId)

      this.approvals.delete(id)
      const question = this.questions.get(id)

      this.questions.delete(id)

      if (question) {
        this.gateway.broadcast(
          'input.resolved',
          { id, threadId: question.request.threadId },
          question.request.threadId,
        )
      }

      this.gateway.broadcast('approval.resolved', { id, threadId }, threadId)
    }
  }

  /** 对已加载的空闲会话启动原生压缩。
   * @param threadId 目标会话。
   */
  private async compactThread(threadId: string) {
    if (
      this.active.has(threadId) ||
      this.starting.has(threadId) ||
      this.compacting.has(threadId)
    ) {
      throw new Error('当前任务尚未结束，暂时不能压缩上下文')
    }

    this.eventRevisions.set(
      threadId,
      (this.eventRevisions.get(threadId) || 0) + 1,
    )

    this.starting.add(threadId)

    this.compacting.add(threadId)

    try {
      const result = await this.adapter.compactThread(threadId)

      this.soulMemory.checkpoint(threadId, 'manualCompaction')

      return result
    } catch (error) {
      this.starting.delete(threadId)

      this.compacting.delete(threadId)

      throw error
    }
  }

  /** 将历史用户附件转换为现有附件卡片，原件失效时保留名称和原因。
   * @param projectId 已校验的项目标识。
   * @param threadId 附件所属会话。
   * @param cwd 已校验的会话工作目录。
   * @param original Codex 原始消息，路径不接受客户端输入。
   * @param item 即将返回或广播的手机消息。
   */
  private restoreUserAttachments(
    projectId: string,
    threadId: string,
    cwd: string,
    original: CodexItem,
    item: RemoteItem,
  ) {
    if (original.type !== 'userMessage' || item.attachments?.length) {
      return
    }
    const { files } = codexUserMessage(original)

    if (!files.length) {
      return
    }

    item.attachments = files.map((file) => {
      const reference = JSON.stringify([threadId, item.id, file.path])

      try {
        return this.attachments.snapshotImported(
          projectId,
          cwd,
          file.path,
          reference,
          file.image,
          file.nativeImage,
        )
      } catch (error) {
        const type = resourceType(file.name)
        const reason = error instanceof Error ? error.message : ''

        return {
          id: createHash('sha256')
            .update(JSON.stringify([projectId, reference]))
            .digest('hex')
            .slice(0, 32),
          name:
            file.name.replace(new RegExp('\\\\', 'g'), '/').split('/').at(-1) ||
            '附件',
          size: 0,
          mime: type.mime,
          kind: file.image ? ('image' as const) : ('file' as const),
          unavailableReason: new RegExp(
            '^(?:原文件|文件为空|文件正在变化|图片格式无效)',
          ).test(reason)
            ? reason
            : '原文件暂时无法读取',
        }
      }
    })
  }

  /** 保存生成的图片和桌面截图，并记录实际桌面操作。
   * @param projectId 已校验的项目。
   * @param threadId 原生会话。
   * @param turnId 当前执行轮次。
   * @param original CLI 的原始执行项。
   * @param item 即将展示的操作记录。
   * @param replay 是否只恢复历史，避免重复审计。
   */
  private restoreToolAttachments(
    projectId: string,
    threadId: string,
    turnId: string,
    original: CodexItem,
    item: RemoteItem,
    replay = false,
  ) {
    if (original.type === 'imageGeneration') {
      if (item.status === 'completed') {
        try {
          item.attachments = [
            this.attachments.snapshotGeneratedImage(
              projectId,
              threadId,
              item.id,
              typeof original.result === 'string' ? original.result : undefined,
              original.savedPath,
              process.env.CODEX_HOME,
            ),
          ]
        } catch {
          item.text = '生成的图片暂时无法读取'
        }
      }

      return
    }

    if (
      original.type !== 'mcpToolCall' ||
      original.server !== 'coder_computer'
    ) {
      return
    }

    const result =
      typeof original.result === 'object' ? original.result : undefined

    this.computerUse.record({
      projectId,
      threadId,
      turnId,
      item,
      name: original.server,
      arguments: original.arguments,
      content: result,
      error:
        original.error?.message ||
        (result?.isError
          ? result.content
              ?.filter(
                (part) =>
                  part.type === 'text' &&
                  !part.text?.includes('computerOperation'),
              )
              .map((part) => part.text)
              .join('\n')
          : undefined),
      replay,
    })
  }

  /** 为完整轮次恢复工具图片，供完成事件和混排读取。
   * @param projectId 会话所属项目。
   * @param threadId 原生会话标识。
   * @param original CLI 原始轮次。
   */
  private turnWithToolAttachments(
    projectId: string,
    threadId: string,
    original: NonNullable<CodexNotification['turn']>,
  ) {
    const turn = this.adapter.turn(original)
    const originals = new Map(original.items?.map((item) => [item.id, item]))

    for (const item of turn.items) {
      const source = originals.get(item.id)

      if (source) {
        this.restoreToolAttachments(
          projectId,
          threadId,
          turn.id,
          source,
          item,
          true,
        )
      }
    }

    restoreReplyImageViews(
      this.attachments,
      projectId,
      threadId,
      this.registry.resolve(projectId, false),
      turn,
      originals,
    )

    return turn
  }

  /** 仅记录代理实际收到的图片工具来源，不接受手机提供的文件路径。
   * @param projectId 已加载会话所属的项目。
   * @param threadId 图片工具所属的会话。
   * @param cwd 已校验的会话工作目录。
   * @param item Codex 返回的原始执行项。
   */
  private rememberImage(
    projectId: string,
    threadId: string,
    cwd: string,
    item: CodexItem,
  ) {
    if (
      item.type === 'imageView' &&
      typeof item.path === 'string' &&
      item.path.trim()
    ) {
      this.imageViews.set(JSON.stringify([threadId, item.id]), {
        projectId,
        cwd,
        path: item.path,
      })
    }
  }

  /** 读取会话时登记图片来源，缩略图请求无需再次读取整段历史。
   * @param projectId 已校验的项目标识。
   * @param thread Codex 返回的原始会话记录。
   */
  private rememberThreadImages(projectId: string, thread: CodexThread) {
    for (const turn of thread.turns || []) {
      for (const item of turn.items || []) {
        this.rememberImage(projectId, thread.id, thread.cwd, item)
      }
    }
  }

  /**
   * 按会话权限处理当前任务的工具操作，保留用户提问并拒绝未知交互。
   * @param message 业务消息或向调用方展示的错误文案。
   */
  private handleApproval(message: CodexServerRequest) {
    const payload = message.params || {}

    if (message.method === 'item/tool/requestUserInput') {
      try {
        const request = inputRequest(String(message.id), payload)

        this.questions.set(request.id, { request, rpcId: message.id })

        this.gateway.broadcast('input.request', request, request.threadId)
      } catch (cause) {
        this.rpc.rejectRequest(
          message.id,
          cause instanceof Error ? cause.message : '提问格式无效',
        )
      }

      return
    }
    const command = message.method === 'item/commandExecution/requestApproval'
    const file = message.method === 'item/fileChange/requestApproval'

    if (!command && !file) {
      this.rpc.rejectRequest(message.id, '该移动端暂不支持此交互请求')

      this.gateway.broadcast(
        'turn.error',
        {
          threadId: payload.threadId,
          message: 'Codex 请求了暂不支持的交互：' + message.method,
        },
        payload.threadId,
      )

      return
    }

    if (
      !this.loaded.has(payload.threadId) ||
      !this.active.has(payload.threadId) ||
      this.active.get(payload.threadId) !== payload.turnId
    ) {
      this.rpc.rejectRequest(message.id, '工具权限请求不属于当前运行任务')

      return
    }

    if (this.permissions.get(payload.threadId) === 'full') {
      this.rpc.respond(message.id, { decision: 'accept' })

      return
    }

    const approval: RemoteApproval = {
      id: String(message.id),
      threadId: payload.threadId,
      turnId: payload.turnId,
      kind: command ? 'command' : 'file',
      description: command ? payload.command || '执行命令' : '修改项目文件',
      reason: payload.reason,
    }

    this.approvals.set(approval.id, { approval, rpcId: message.id })

    this.gateway.broadcast('approval.request', approval, approval.threadId)
  }

  /** 任务结束后移除已失效的结构化问题。
   * @param threadId 已结束任务的会话。
   */
  private clearQuestions(threadId: string) {
    for (const [id, item] of this.questions) {
      if (item.request.threadId === threadId) {
        this.questions.delete(id)

        this.gateway.broadcast('input.resolved', { id, threadId }, threadId)
      }
    }
  }
}
