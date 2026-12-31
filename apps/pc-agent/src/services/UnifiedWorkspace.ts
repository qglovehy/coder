import { mergeRunningTurn, mergeTurn } from './WorkspaceTurns'
import { EventEmitter } from 'node:events'
import { openChatFile } from './ChatFiles'
import {
  mergeTurnOrder,
  conversationSnapshotLimit,
} from '@coder/protocol/thread'
import { mixedAnswerVersion } from '@coder/protocol/mixedAnswer'
import { turnKnowledgeContext } from './MixedAnswers'
import {
  presentConversationTurn,
  presentGeneratedImages,
} from '@coder/protocol/conversationMixedAnswer'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import {
  imagePromptCommand,
  type CliProvider,
} from '@coder/protocol/apiConnections'
import type {
  RemoteAttachment,
  RemoteConversation,
  RemoteConversationProgress,
  RemoteExecution,
  RemoteItem,
  RemoteModel,
  RemotePromptQueue,
  RemoteQueuedPrompt,
  RemoteSkillCatalog,
  RemoteThreadUsage,
  RemoteTurn,
  RemoteUsage,
} from '@coder/protocol/remote'
import type { AgentClient } from '../websocket/AgentGateway'
import { ProjectRegistry, type ProjectConfig } from '../project/ProjectRegistry'
import { AttachmentStore } from './AttachmentStore'
import {
  WorkspaceHistory,
  saveWorkspaceFile,
  workspaceId,
  type WorkspaceBinding,
  type WorkspaceConversation,
} from './WorkspaceHistory'
import { workspaceHandoff } from './WorkspaceHandoff'
import type { AgentQueuedPrompt } from './PromptQueue'
import { isModelLimit } from '@coder/protocol/modelLimit'
import { toWorkspacePayload, toNativeTaskPayload } from './WorkspaceProtocol'
import {
  attachmentLimits,
  assistantAttachmentScope,
  knowledgeNoteAttachmentScope,
} from '@coder/protocol/attachments'
import { projectContext, userSettings } from './UserSettings'
import { checkpointSoulHistory, soulProgress } from './SoulMemory'
import { permissionMode } from './ThreadPermissions'
import { assistantWorkProject } from '../../../../packages/feature-catalog/src/workspace'
import {
  taskScheduleAttachmentScope,
  type TaskScheduleRun,
} from '@coder/protocol/taskSchedule'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import { conversationProgress } from '@coder/protocol/conversationProgress'
import { splitCodexDesktopMessage } from '@coder/protocol/codexDesktopMessage'
import { readRagHistory } from '@coder/rag'
import type { SessionProcess } from './ProcessMemory'
import type { ConversationGrant } from '../../../../packages/plugin-harness/src/PluginHarness'
import type { PersonalKnowledge } from './PersonalKnowledge'
import { defaultConversationKnowledgeScope } from '@coder/protocol/personalKnowledge'
import type { KnowledgeCitation } from '@coder/protocol/personalKnowledge'
import type { PromptCategories } from '@coder/protocol/promptLibrary'
import {
  mergeSkillCatalogs,
  sharedSkillContext,
  skillCatalogForTurn,
} from './SharedSkillCatalog'

type Payload = Record<string, unknown>
type Execute = (
  provider: CliProvider,
  key: string,
  action: string,
  payload: Payload,
  client: AgentClient,
) => Promise<unknown>
type Emit = (action: string, payload: unknown, threadId?: string) => void

/** 判断轮次是否仍在接收实时输出。
 * @param turn 会话中的任务轮次。
 */
function runningTurn(turn: RemoteTurn) {
  return turn.status === 'starting' || turn.status === 'inProgress'
}

/** 校验必填的业务标识，不允许对象或空字符串进入来源映射。
 * @param value 请求中的字段。
 * @param label 面向用户的字段名。
 */
function required(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) {
    throw new Error(label + '无效')
  }

  return value.trim()
}

/** 从内部请求结果读取业务对象。
 * @param value CLI 规范化后的响应。
 */
function object(value: unknown): Payload {
  return value && typeof value === 'object' ? (value as Payload) : {}
}

/** 统一项目与会话的调度层；每个原生会话拥有独立内部订阅。 */
export class UnifiedWorkspace {
  readonly history: WorkspaceHistory
  readonly attachments: AttachmentStore
  private heldAttachmentClients = new WeakSet<AgentClient>()
  private clients = new Map<string, AgentClient>()
  private locks = new Map<
    string,
    { action: string; completed: Promise<void> }
  >()
  private queues = new Map<string, RemotePromptQueue>()
  private queueInstance = randomUUID()
  private queueRevision = 0
  private sendingQueuedToNewThread = new Map<string, string>()
  private dirty = new Map<string, ReturnType<typeof setTimeout>>()
  private failures = new Map<string, string>()
  private scan?: Promise<void>
  private scannedAt = 0
  private scannedProviders = new Set<CliProvider>()
  private eventRevisions = new Map<string, number>()
  private progressUpdates = new Map<string, RemoteConversationProgress>()
  private progressTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private creatingProviders = new Map<CliProvider, number>()
  private deferredImports = new Map<
    string,
    { provider: CliProvider; projectId: string; thread: RemoteConversation }
  >()
  private liveBindings = new Set<string>()
  /** 本次运行中已恢复的原生会话；历史快照完整不代表执行引擎已经加载。 */
  private loadedBindings = new Set<string>()
  private queuedExecutions = new Map<string, RemoteExecution>()
  private startingCitations = new Map<string, KnowledgeCitation[]>()
  private queuedCitations = new Map<string, KnowledgeCitation[]>()
  private startingAutomation = new Set<string>()
  private codexSkills = new Map<
    string,
    {
      expires: number
      pending: Promise<RemoteSkillCatalog>
    }
  >()
  readonly warnings = new Map<CliProvider, string>()

  /** 使用现有执行器和项目白名单创建统一工作区。
   * @param registry 主代理统一维护的项目注册表。
   * @param directory 独立的统一历史目录。
   * @param providers 当前安装的 CLI 和 API 接入。
   * @param execute 调用原生运行时，不经过统一路由递归。
   * @param emit 广播统一标识的事件。
   * @param canDiscover 后台发现是否应读取该接入的原生历史。
   * @param knowledge Optional local knowledge retrieval service.
   * @param generateImages 调用已配置的图片 API。
   * @param fallbackSkills Codex 扫描不可用时读取 CodeR 共用技能。
   * @param agentLibrary 当前电脑的共享智能体。
   */
  constructor(
    readonly registry: ProjectRegistry,
    directory: string,
    private providers: () => CliProvider[],
    private execute: Execute,
    private emit: Emit,
    private canDiscover: (provider: CliProvider) => boolean = () => true,
    private knowledge?: Pick<
      PersonalKnowledge,
      'conversationScope' | 'conversationContext'
    >,
    private generateImages?: (
      prompt: string,
      count: number,
    ) => Promise<Buffer[]>,
    private fallbackSkills?: () => RemoteSkillCatalog,
    private agentLibrary?: () => PromptCategories,
  ) {
    this.history = new WorkspaceHistory(directory)

    this.attachments = new AttachmentStore(join(directory, 'attachments'))
  }

  /** 技能新增、编辑或删除后，使之前的目录结果失效。 */
  invalidateSkills() {
    this.codexSkills.clear()
  }

  /** 通过当前项目在指定原生 CLI 中扫描技能。
   * @param provider 需要读取的 CLI 接入。
   * @param project 已验证的工作区项目。
   * @param forceReload 是否要求 CLI 重新读取文件。
   */
  private async listRuntimeSkills(
    provider: CliProvider,
    project: ProjectConfig,
    forceReload: boolean,
  ) {
    const key = 'skills-' + provider
    const client = this.client(key)
    const native = object(
      await this.execute(
        provider,
        key,
        'project.add',
        {
          path: project.path,
          name: project.name,
        },
        client,
      ),
    )
    const value = object(
      await this.execute(
        provider,
        key,
        'skill.list',
        {
          projectId: native.id,
          forceReload,
        },
        client,
      ),
    )

    return {
      skills: Array.isArray(value.skills) ? value.skills : [],
      errors: Array.isArray(value.errors) ? value.errors : [],
    } as RemoteSkillCatalog
  }

  /** 同一项目共用主 Codex 的原生扫描结果，保留项目作用域与禁用状态。
   * @param project 经过验证的当前项目。
   * @param forceReload 是否跳过短时目录缓存。
   */
  private sharedSkills(project: ProjectConfig, forceReload = false) {
    const fallback = () => this.availableSharedSkills()

    if (!this.providers().includes('codex') || !this.canDiscover('codex')) {
      return Promise.resolve(fallback())
    }

    const existing = this.codexSkills.get(project.id)

    if (
      existing &&
      (!forceReload || existing.expires === Infinity) &&
      Date.now() < existing.expires
    ) {
      return existing.pending
    }

    const entry = {
      expires: Infinity,
      pending: this.listRuntimeSkills('codex', project, forceReload),
    }

    entry.pending = entry.pending
      .catch(() => fallback())
      .finally(() => {
        entry.expires = Date.now() + 10000
      })

    this.codexSkills.set(project.id, entry)

    return entry.pending
  }

  /** 读取本机共享技能。目录异常时继续原任务。 */
  private availableSharedSkills(): RemoteSkillCatalog {
    try {
      return this.fallbackSkills?.() ?? { skills: [], errors: [] }
    } catch {
      return { skills: [], errors: ['CodeR 共享技能目录暂时无法读取'] }
    }
  }

  /** 判断统一工作区负责的业务动作。
   * @param action 已认证的请求动作。
   */
  handles(action: string) {
    return new RegExp(
      '^(project\\.|thread\\.|turn\\.|promptQueue\\.|attachment\\.|file\\.|image\\.|skill\\.list$|approval\\.response$|input\\.response$|soul\\.progress$)',
    ).test(action)
  }

  /** 在服务端创建并启动异常修复会话，使用稳定标识复用失败或超时的提交。
   * @param grant 用户从目标项目会话签发的自动修复授权。
   * @param input 固定任务内容及事件对应的稳定标识。
   */
  async startAutomation(
    grant: ConversationGrant,
    input: { id: string; text: string },
  ) {
    const { projectId, automation: execution } = grant

    if (
      !execution ||
      projectId === 'general-chat' ||
      !this.providers().includes(execution.provider) ||
      !this.registry.list().some((project) => project.id === projectId)
    ) {
      throw new Error('自动修复的项目或执行引擎不可用')
    }

    this.registry.resolve(projectId)
    const id = workspaceId(
      'project-automation',
      JSON.stringify([projectId, input.id]),
    )
    let record = this.history.conversations.get(id)

    if (record?.automation && record.turns.length) {
      return { threadId: id }
    }

    if (this.startingAutomation.has(projectId)) {
      throw new Error('项目有任务正在处理，稍后自动重试')
    }

    if (
      record &&
      (!record.automation ||
        record.projectId !== projectId ||
        record.archived ||
        record.readOnly ||
        record.permissionMode !== 'full')
    ) {
      throw new Error('自动修复会话已归档或不可编辑')
    }

    this.startingAutomation.add(projectId)

    try {
      await this.checkAutomationProject(projectId, id)

      if (!record) {
        record = this.history.create(projectId, execution, {
          id,
          name: '异常自动修复 · ' + id.slice(0, 8),
          automation: true,
        })

        this.emit('projects.changed', {})
      }

      const client = {
        socket: new EventEmitter() as unknown as WebSocket,
        authenticated: true,
        alive: true,
        threads: new Set([id]),
      }
      const result = await this.handle(
        record.execution.provider,
        'promptQueue.enqueue',
        {
          id: input.id,
          projectId,
          threadId: id,
          text: input.text,
          settings: userSettings(grant.settings),
          attachmentIds: [],
        },
        client,
      )

      if (object(result).acceptedId !== input.id) {
        throw new Error('修复消息入队未确认，稍后自动重试')
      }

      return { threadId: id }
    } finally {
      this.startingAutomation.delete(projectId)
    }
  }

  /** 在创建执行会话之前检查任务保存的模型接入和登录状态。 */
  async requireScheduledTaskAccess({ provider }: RemoteExecution) {
    if (!this.providers().includes(provider)) {
      throw new Error('请先登录或配置任务使用的模型接入')
    }
    const key = 'schedule-access-' + provider
    const client = this.client(key)
    const status = object(await this.execute(provider, key, 'device.status', {}, client))

    if (Array.isArray(status.capabilities) && status.capabilities.includes('auth.status')) {
      const auth = object(await this.execute(provider, key, 'auth.status', {}, client))

      if (auth.state !== 'authenticated') {
        throw new Error('请先登录或配置任务使用的模型接入')
      }
    }

    if (status.online === false) {
      throw new Error('任务使用的模型接入暂不可用')
    }
  }

  /** 在小 R 专用目录领取一次计划任务，重试沿用同一会话和消息标识。
   * @param execution 保存任务时选择的模型接入。
   * @param input 一次执行的名称、内容和稳定标识。
   */
  async startScheduledTask(
    execution: RemoteExecution,
    input: { id: string; name: string; text: string; attachments?: RemoteAttachment[] },
  ) {
    if (!this.providers().includes(execution.provider)) {
      throw new Error('定时任务的模型接入不可用')
    }
    const { id: projectId } = this.registry.ensureAssistantWorkspace()
    const id = workspaceId('scheduled-task', input.id)
    let record = this.history.conversations.get(id)

    if (
      record?.projectId === projectId &&
      (record.turns.length ||
        this.queueSnapshot(record).acceptedIds.includes(input.id))
    ) {
      return id
    }

    if (
      record &&
      (record.projectId !== projectId || record.archived || record.readOnly)
    ) {
      throw new Error('定时任务会话已归档或不可编辑')
    }

    if (!record) {
      record = this.history.create(projectId, execution, {
        id,
        name: '定时任务 · ' + input.name,
        permissionMode: 'ask',
      })

      this.emit('projects.changed', {})
    }
    const client = {
      socket: new EventEmitter() as unknown as WebSocket,
      authenticated: true,
      alive: true,
      threads: new Set([id]),
    }
    const uploads: string[] = []

    try {
      await this.copyAttachments(taskScheduleAttachmentScope, projectId, input.attachments ?? [], client, uploads)

      const result = await this.handle(
        record.execution.provider,
        'promptQueue.enqueue',
        {
          id: input.id,
          projectId,
          threadId: id,
          text: input.text,
          attachmentIds: uploads,
        },
        client,
      )

      if (object(result).acceptedId !== input.id) {
        throw new Error('计划任务入队未确认')
      }

      return id
    } finally {
      for (const id of uploads) {
        try {
          this.attachments.cancel(client, projectId, id)
        } catch {
          // 已接收的副本随会话保留。
        }
      }
    }
  }

  /** 从独立任务会话读取首轮执行结果。
   * @param threadId 本次任务创建的会话标识。
   */
  scheduledTaskStatus(
    threadId: string,
  ): Pick<TaskScheduleRun, 'state' | 'error'> {
    const record = this.history.conversations.get(threadId)

    if (
      !record ||
      record.projectId !== assistantWorkProject.id ||
      record.archived
    ) {
      return { state: 'failed', error: '执行会话已找不到或已归档' }
    }
    const turn = record.turns[0]

    if (turn?.status === 'completed' && !turn.error) {
      return { state: 'completed' }
    }

    if (turn && !runningTurn(turn)) {
      return { state: 'failed', error: '执行未完成，请查看会话' }
    }

    if (turn || record.running) {
      return { state: 'running' }
    }

    if (
      this.queueSnapshot(record).entries.some(
        (entry) => entry.status === 'error',
      )
    ) {
      return { state: 'failed', error: '任务未能开始，请查看会话' }
    }

    return { state: 'queued' }
  }

  /** 避免同一工作区同时修复；代理重启后核对历史上仍显示运行的会话。
   * @param projectId 当前项目。
   * @param threadId 本次修复的稳定会话标识。
   */
  private async checkAutomationProject(projectId: string, threadId: string) {
    for (const record of this.history.conversations.values()) {
      if (
        record.projectId !== projectId ||
        record.id === threadId ||
        record.archived
      ) {
        continue
      }

      if (this.locks.has(record.id)) {
        throw new Error('项目有任务正在处理，稍后自动重试')
      }

      for (const binding of record.bindings) {
        if (
          record.running &&
          !this.loadedBindings.has(binding.key) &&
          binding === record.bindings.at(-1)
        ) {
          await this.locked(record, 'automation.check', async (current) => {
            try {
              await this.restore(current, binding, {})
            } catch (cause) {
              await this.unavailable(current, binding, cause)

              if (current.running) {
                throw cause
              }
            }
          })
        }

        if (
          this.queues
            .get(binding.key)
            ?.entries.some(
              (item) => item.status === 'pending' || item.status === 'sending',
            )
        ) {
          throw new Error('项目有任务正在处理，稍后自动重试')
        }
      }

      if (record.running) {
        throw new Error('项目有任务正在处理，稍后自动重试')
      }
    }
  }

  /** 为原生会话维持独立的订阅及附件上传归属。
   * @param key 原生会话或资源连接标识。
   */
  private client(key: string) {
    let client = this.clients.get(key)

    if (!client) {
      client = {
        socket: new EventEmitter() as unknown as WebSocket,
        authenticated: true,
        alive: true,
        threads: new Set(),
      }

      this.clients.set(key, client)
    }

    return client
  }

  /** 在固定来源上执行动作，避免手机断线或切换影响后台任务。
   * @param binding 已持久化的原生来源。
   * @param action 原生业务动作。
   * @param payload 经过校验的业务字段。
   */
  private call(
    binding: WorkspaceBinding,
    action: string,
    payload: Payload = {},
  ) {
    return this.execute(
      binding.provider,
      binding.key,
      action,
      { ...payload, projectId: binding.projectId, threadId: binding.threadId },
      this.client(binding.key),
    )
  }

  /** 查询正在执行的原生会话，从已有的运行时绑定取进程归属。 */
  async activeSessionProcesses() {
    const sessions = []

    for (const record of this.history.conversations.values()) {
      const binding = record.bindings.at(-1)

      if (!record.running || !binding || !this.liveBindings.has(binding.key)) {
        continue
      }

      sessions.push(
        this.call(binding, 'thread.resourceProcess')
          .catch(() => null)
          .then((value) => {
            const current = this.history.conversations.get(record.id)

            if (!current?.running || !this.liveBindings.has(binding.key)) {
              return null
            }
            const process = value as Partial<SessionProcess> | null

            return {
              threadId: current.id,
              title: current.name,
              provider: binding.provider,
              process:
                process &&
                typeof process.pid === 'number' &&
                Number.isSafeInteger(process.pid) &&
                process.pid > 0 &&
                typeof process.shared === 'boolean'
                  ? { pid: process.pid, shared: process.shared }
                  : null,
            }
          }),
      )
    }

    return (await Promise.all(sessions)).filter((session) => session !== null)
  }

  /** 获取会话并强制校验其统一项目归属。
   * @param payload 手机请求中的会话与项目标识。
   */
  private record(payload: Payload) {
    const record = this.history.conversations.get(
      required(payload.threadId, '会话'),
    )

    if (!record || record.projectId !== required(payload.projectId, '项目')) {
      throw new Error('会话不存在或不属于当前项目')
    }

    return record
  }

  /** 串行化会话修改；队列读取和接收等待当前操作完成后再校验最新会话。
   * @param record 要修改的统一会话。
   * @param action 允许排队的协议动作，其他修改仍直接报告并发冲突。
   * @param operation 本次原子业务操作。
   */
  private async locked<T>(
    record: WorkspaceConversation,
    action: string,
    operation: (record: WorkspaceConversation) => Promise<T>,
  ) {
    let previous = this.locks.get(record.id)

    while (previous) {
      if (
        ![
          'promptQueue.read',
          'promptQueue.enqueue',
          'promptQueue.compact',
        ].includes(action)
      ) {
        throw new Error('会话正在处理，请稍后重试')
      }

      await previous.completed
      const current = this.history.conversations.get(record.id)

      if (!current || current.projectId !== record.projectId) {
        throw new Error('会话已变化，请重新打开后发送')
      }

      record = current

      previous = this.locks.get(record.id)
    }
    let release!: () => void
    const completed = new Promise<void>((resolve) => {
      release = resolve
    })

    this.locks.set(record.id, { action, completed })

    try {
      return await operation(record)
    } finally {
      this.locks.delete(record.id)

      release()
    }
  }

  /** 查找队列实际来源，接力后仍保留暂停内容的操作入口。
   * @param record 当前统一会话。
   * @param id 可选的队列条目标识。
   */
  private queueBinding(record: WorkspaceConversation, id?: unknown) {
    return (
      (typeof id === 'string'
        ? record.bindings.find((binding) =>
            this.queues
              .get(binding.key)
              ?.entries.some((entry) => entry.id === id),
          )
        : undefined) ||
      record.bindings.find((binding) => {
        const queue = this.queues.get(binding.key)

        return typeof id === 'string'
          ? queue?.acceptedIds?.includes(id)
          : Boolean(queue?.entries.length)
      }) ||
      record.bindings.at(-1)
    )
  }

  /** 保留最新的原生队列，异步响应可能早于已收到的推送。
   * @param binding 队列的原生会话。
   * @param value 可能带有队列快照的响应。
   */
  private rememberQueue(binding: WorkspaceBinding, value: unknown) {
    const queue = value as RemotePromptQueue | undefined
    const current = this.queues.get(binding.key)

    if (
      Array.isArray(queue?.entries) &&
      (!current ||
        current.instanceId !== queue.instanceId ||
        typeof queue.revision !== 'number' ||
        typeof current.revision !== 'number' ||
        queue.revision >= current.revision)
    ) {
      this.queues.set(binding.key, queue)
    }
  }

  /** 合并同一会话各接入的待发送内容，避免切换或编辑后覆盖其他接入的引导。
   * @param record 引导所属的统一会话。
   * @param acceptedId 本次请求确认的提交标识。
   */
  private queueSnapshot(
    record: WorkspaceConversation,
    acceptedId?: string,
  ): RemotePromptQueue {
    const entries: RemoteQueuedPrompt[] = []
    const acceptedIds = new Set<string>()

    for (const binding of record.bindings) {
      const native = this.queues.get(binding.key)

      if (native) {
        const queue = this.translate(
          record,
          binding,
          native,
        ) as RemotePromptQueue

        entries.push(...queue.entries)

        queue.acceptedIds?.forEach((id) => acceptedIds.add(id))
      }
    }

    return {
      threadId: record.id,
      revision: ++this.queueRevision,
      instanceId: this.queueInstance,
      entries,
      acceptedIds: [...acceptedIds],
      ...(acceptedId && { acceptedId }),
    }
  }

  /** 校验会话空闲；手动新任务允许保留已经暂停的队列。
   * @param record 要修改的统一会话。
   * @param allowPausedQueue 是否允许在暂停队列之外手动启动新任务。
   */
  private idle(record: WorkspaceConversation, allowPausedQueue = false) {
    if (
      record.running ||
      record.turns.some((turn) =>
        ['starting', 'inProgress'].includes(turn.status),
      ) ||
      (!allowPausedQueue &&
        [...this.sendingQueuedToNewThread.values()].includes(record.id)) ||
      record.bindings.some((binding) => {
        const entries = this.queues.get(binding.key)?.entries || []
        const first = entries.find(
          (entry) => !entry.movingToNewThread && !entry.executionTarget,
        )
        const paused =
          allowPausedQueue &&
          (!first || first.status === 'error') &&
          entries.every((entry) => ['error', 'pending'].includes(entry.status))

        return entries.length > 0 && !paused
      })
    ) {
      throw new Error(
        '请先结束当前任务并处理电脑队列，再切换执行方式或修改会话',
      )
    }
  }

  /** 保存并取消尚未执行的流式快照写入。
   * @param record 已修改的统一会话。
   * @param fallbackTitle 首条发送已确认但原生消息尚未回显时使用的标题。
   */
  private save(record: WorkspaceConversation, fallbackTitle = '') {
    clearTimeout(this.dirty.get(record.id))

    this.dirty.delete(record.id)

    const previousName = record.name

    if (!record.name || record.name === '新会话') {
      record.name = (
        conversationTitle({ turns: record.turns }, '') ||
        fallbackTitle ||
        '新会话'
      ).slice(0, 40)
    }

    try {
      this.history.save(record)
    } catch (cause) {
      record.name = previousName

      throw cause
    }

    this.failures.delete(record.id)

    if (record.name !== previousName) {
      this.emit('thread.renamed', {
        threadId: record.id,
        projectId: record.projectId,
        name: record.name,
      })
    }
  }

  /** 合并高频流式写入；失败明确广播，读取时继续报告持久化错误。
   * @param record 收到流式更新的统一会话。
   */
  private scheduleSave(record: WorkspaceConversation) {
    if (this.dirty.has(record.id)) {
      return
    }

    this.dirty.set(
      record.id,
      setTimeout(() => {
        try {
          this.save(record)
        } catch (cause) {
          this.dirty.delete(record.id)
          const message =
            cause instanceof Error ? cause.message : '统一历史保存失败'

          this.failures.set(record.id, message)

          this.emit(
            'workspace.error',
            { threadId: record.id, message },
            record.id,
          )
        }
      }, 150),
    )
  }

  /** 分页导入某接入的旧项目及会话索引，不合并独立聊天。
   * @param provider 要扫描的接入。
   * @param force 是否刷新原生历史发现。
   * @param visibility 本次扫描中各目录的可见状态。
   */
  private async importProvider(
    provider: CliProvider,
    force: boolean,
    visibility: Map<string, boolean>,
  ) {
    const key = 'catalog-' + provider

    await this.execute(
      provider,
      key,
      'project.list',
      { forceReload: force },
      this.client(key),
    )
    const projects = (await this.execute(
      provider,
      key,
      'project.catalog',
      {},
      this.client(key),
    )) as { id: string; path?: string; name: string; hidden?: boolean }[]

    for (const project of projects) {
      if (!project.path) {
        continue
      }

      this.registry.remember(project.path, project.name)
      const unified = this.registry.projectForPath(project.path)

      if (!unified) {
        continue
      }

      visibility.set(
        unified.id,
        visibility.get(unified.id) === true || project.hidden !== true,
      )
      let cursor: string | null = null
      const cursors = new Set<string>()

      do {
        const result = (await this.execute(
          provider,
          key,
          'thread.list',
          { projectId: project.id, cursor: cursor || undefined },
          this.client(key),
        )) as { threads: RemoteConversation[]; nextCursor: string | null }

        for (const thread of result.threads) {
          this.importThread(provider, unified.id, thread)
        }

        cursor = result.nextCursor

        if (cursor && (cursors.has(cursor) || cursors.size >= 500)) {
          throw new Error('历史会话分页异常，请检查 CLI')
        }

        if (cursor) {
          cursors.add(cursor)
        }
      } while (cursor)
    }
    let cursor: string | null = null
    const cursors = new Set<string>()

    do {
      const result = (await this.execute(
        provider,
        key,
        'thread.archiveList',
        { cursor: cursor || undefined },
        this.client(key),
      )) as { threads: RemoteConversation[]; nextCursor: string | null }

      for (const thread of result.threads) {
        let project = projects.find((entry) => entry.id === thread.projectId)

        if (!project) {
          const catalog = (await this.execute(
            provider,
            key,
            'project.catalog',
            {},
            this.client(key),
          )) as typeof projects

          projects.push(
            ...catalog.filter(
              (entry) => !projects.some((existing) => existing.id === entry.id),
            ),
          )

          project = projects.find((entry) => entry.id === thread.projectId)
        }

        if (project?.path) {
          this.registry.remember(project.path, project.name)
        }
        const unified =
          project?.path && this.registry.projectForPath(project.path)

        if (unified) {
          visibility.set(
            unified.id,
            visibility.get(unified.id) === true || project?.hidden !== true,
          )

          this.importThread(provider, unified.id, thread)
        }
      }

      cursor = result.nextCursor

      if (cursor && (cursors.has(cursor) || cursors.size >= 500)) {
        throw new Error('归档会话分页异常，请检查 CLI')
      }

      if (cursor) {
        cursors.add(cursor)
      }
    } while (cursor)
  }

  /** 按接入和原生会话建立幂等映射，保留已有统一会话的改名与归档。
   * @param provider 原生来源接入。
   * @param projectId 统一项目标识。
   * @param thread 原生会话列表项。
   */
  private importThread(
    provider: CliProvider,
    projectId: string,
    thread: RemoteConversation,
  ) {
    const existing = this.history.find(provider, thread.id)

    if (existing) {
      if (existing.bindings.length === 1) {
        existing.desktopAvailable = thread.desktopAvailable
      }

      return
    }

    if (this.creatingProviders.get(provider)) {
      this.deferredImports.set(JSON.stringify([provider, thread.id]), {
        provider,
        projectId,
        thread: structuredClone(thread),
      })

      return
    }
    const binding: WorkspaceBinding = {
      key: randomUUID(),
      provider,
      projectId: thread.projectId,
      threadId: thread.id,
      hydrated: false,
      handoff: '',
      archived: Boolean(thread.archived),
      legacy: true,
    }
    const record: WorkspaceConversation = {
      ...thread,
      id: workspaceId(provider, thread.id),
      projectId,
      turns: [],
      execution: { provider },
      executionRevision: 0,
      bindings: [binding],
    }

    this.save(record)
  }

  /** 合并并发历史发现；个别未安装或离线引擎不隐藏其他项目。
   * @param force 是否忽略短期缓存。
   */
  private async discover(force: boolean): Promise<void> {
    const providers = this.providers().filter(this.canDiscover)

    if (this.scan) {
      await this.scan

      if (providers.some((provider) => !this.scannedProviders.has(provider))) {
        return this.discover(force)
      }

      return
    }

    if (
      !force &&
      Date.now() - this.scannedAt < 30000 &&
      providers.every((provider) => this.scannedProviders.has(provider))
    ) {
      return
    }

    this.scan = (async () => {
      const initial = new Set(
        this.registry.list(true).map((project) => project.id),
      )
      const visibility = new Map<string, boolean>()

      for (let index = 0; index < providers.length; index += 3) {
        await Promise.all(
          providers.slice(index, index + 3).map(async (provider) => {
            try {
              await this.importProvider(provider, force, visibility)

              this.warnings.delete(provider)
            } catch (cause) {
              this.warnings.set(
                provider,
                cause instanceof Error ? cause.message : '历史发现失败',
              )
            }
          }),
        )
      }

      for (const [id, visible] of visibility) {
        if (!visible && !initial.has(id)) {
          this.registry.remove(id)
        }
      }

      this.scannedAt = Date.now()

      this.scannedProviders = new Set(providers)

      this.emit('workspace.warnings', Object.fromEntries(this.warnings))
    })()

    try {
      await this.scan
    } finally {
      this.scan = undefined
    }
  }

  /** 首次按需启动后后台索引原生历史，合并常规项目扫描。 */
  async discoverStartedProvider() {
    await this.discover(false)

    this.emit('projects.changed', {})
  }

  /** 将原生轮次、消息和附件映射到统一的稳定标识。
   * @param record 统一会话。
   * @param binding 原生来源。
   * @param value 原生规范化 DTO。
   * @param parent 当前 DTO 的字段名。
   * @param deferPresentation 等待完成快照与已接收的轮次数据合并后再解析混排。
   */
  private translate(
    record: WorkspaceConversation,
    binding: WorkspaceBinding,
    value: unknown,
    parent = '',
    deferPresentation = false,
  ): unknown {
    return toWorkspacePayload(
      {
        projectId: record.projectId,
        threadId: record.id,
        bindingKey: binding.key,
        provider: binding.provider,
        deferPresentation,
        resource: (attachment) =>
          this.history.resource(record.projectId, binding, attachment),
      },
      value,
      parent,
    )
  }

  /** 合并原生快照，保留历史顺序、每轮执行来源及其他引擎的记录。
   * @param record 统一会话。
   * @param binding 快照来源。
   * @param thread 原生历史快照，可只包含最近一页。
   * @param replace 是否明确覆盖这一来源的桌面历史。
   * @param preserveLive 是否保留快照请求期间收到的较新流式内容。
   */
  private merge(
    record: WorkspaceConversation,
    binding: WorkspaceBinding,
    thread: RemoteConversation,
    replace = false,
    preserveLive = false,
  ) {
    if (!binding.hydrated && record.permissionMode === undefined) {
      record.permissionMode = thread.permissionMode || 'full'
    }
    const turns = this.translate(
      record,
      binding,
      thread.turns,
      'turns',
    ) as RemoteTurn[]
    const previous = new Map(record.turns.map((turn) => [turn.id, turn]))

    for (const turn of turns) {
      const saved = previous.get(turn.id)

      turn.execution = saved?.execution || {
        provider: binding.provider,
      }

      if (saved?.soul && !turn.soul) {
        turn.soul = saved.soul
      }

      turn.knowledgeCitations =
        saved?.knowledgeCitations ?? turn.knowledgeCitations
    }

    if (replace) {
      record.turns = record.turns.filter(
        (turn) => !turn.id.startsWith(binding.key + '_'),
      )
    }

    record.turns = mergeTurnOrder(record.turns, turns, (saved, turn) => {
      if (preserveLive) {
        return saved
      }

      if (!runningTurn(turn)) {
        return turn
      }

      return runningTurn(saved) ? mergeRunningTurn(saved, turn) : saved
    })

    binding.hydrated = true

    if (binding === record.bindings.at(-1) && !preserveLive) {
      record.running = Boolean(thread.running)

      record.readOnly = thread.readOnly && !record.archived

      record.context = thread.context
    }
  }

  /** 读取完整原生历史并恢复队列、审批和任务状态。
   * @param record 统一会话。
   * @param binding 要恢复的原生来源。
   * @param payload 原请求中的个性化设置。
   * @param force 是否主动获取单一 Codex 来源的桌面历史。
   */
  private async restore(
    record: WorkspaceConversation,
    binding: WorkspaceBinding,
    payload: Payload,
    force = false,
  ) {
    const settings = this.settings(payload, binding, record.id)
    const action = binding.archived
      ? 'thread.archiveRead'
      : record.archived
        ? 'thread.read'
        : 'thread.resume'
    const revision = this.eventRevisions.get(binding.key) || 0
    const restored = object(
      await this.call(binding, action, {
        settings,
        forceReload: force,
        ...(record.bindings.length === 1 && payload.historyLimit !== undefined
          ? { historyLimit: payload.historyLimit }
          : {}),
      }),
    )

    if (
      action === 'thread.resume' &&
      !(restored.thread as RemoteConversation).readOnly
    ) {
      this.loadedBindings.add(binding.key)
    } else {
      this.loadedBindings.delete(binding.key)
    }
    const complete =
      restored.historyCursor !== undefined
        ? restored
        : object(await this.call(binding, 'thread.export', { settings }))
    const thread = complete.thread as RemoteConversation

    if (!thread?.id || !Array.isArray(thread.turns)) {
      throw new Error('原生引擎未返回完整历史，请更新电脑代理')
    }

    this.merge(
      record,
      binding,
      thread,
      force,
      restored.historyReduced === true ||
        revision !== (this.eventRevisions.get(binding.key) || 0),
    )

    if (binding === record.bindings.at(-1)) {
      record.readOnly =
        record.archived ||
        (binding.provider === record.execution.provider &&
          (restored.thread as RemoteConversation).readOnly)
    }

    if (restored.promptQueue) {
      this.rememberQueue(binding, restored.promptQueue)
    }

    this.save(record)

    if (record.running) {
      this.liveBindings.add(binding.key)
    } else {
      this.liveBindings.delete(binding.key)
    }

    return this.translate(record, binding, restored) as Payload
  }

  /** 保留已保存历史；仅在运行时确认无任务、无队列且未收到新运行事件时收尾重启前的任务。
   * @param record 恢复失败的统一会话。
   * @param binding 不可用的原生来源。
   * @param cause 原始恢复错误。
   */
  private async unavailable(
    record: WorkspaceConversation,
    binding: WorkspaceBinding,
    cause: unknown,
  ) {
    if (
      binding !== record.bindings.at(-1) ||
      (binding.provider !== record.execution.provider && !record.running)
    ) {
      return
    }

    record.executionError =
      cause instanceof Error
        ? cause.message
        : '原执行引擎不可用，请选择其他接入继续'

    record.readOnly = binding.provider === record.execution.provider

    if (record.running && !this.liveBindings.has(binding.key)) {
      let status: Payload = {}

      try {
        status = object(
          await this.execute(
            binding.provider,
            binding.key,
            'device.status',
            {},
            this.client(binding.key),
          ),
        )
      } catch {
        // 未能确认原生进程状态时保留运行标记，避免误启动另一任务。
      }

      if (
        (status.online === false || status.apiBusy === false) &&
        status.apiBusy !== true &&
        Array.isArray(status.pendingPromptIds) &&
        status.pendingPromptIds.length === 0 &&
        status.initializing !== true &&
        !this.liveBindings.has(binding.key)
      ) {
        for (const turn of record.turns) {
          if (
            turn.id.startsWith(binding.key + '_') &&
            ['starting', 'inProgress'].includes(turn.status)
          ) {
            turn.status = 'interrupted'

            turn.error = '代理重启后原任务未能恢复'
          }
        }

        record.running = record.turns.some((turn) =>
          ['starting', 'inProgress'].includes(turn.status),
        )

        this.emit('thread.status', {
          threadId: record.id,
          projectId: record.projectId,
          running: record.running,
        })
      }
    }

    this.save(record)
  }

  /** 将用户指令与固定交接资料组合，保留用户请求原文。
   * @param payload 当前请求中的设置。
   * @param binding 接力来源，未创建时可省略。
   * @param threadId 当前统一聊天标识，用于确定项目归属。
   * @param useSavedAgent 是否使用会话已保存的选择。
   */
  private settings(
    payload: Payload,
    binding?: WorkspaceBinding,
    threadId?: string,
    useSavedAgent = true,
  ) {
    const settings = userSettings(payload.settings)
    const record = threadId
      ? this.history.conversations.get(threadId)
      : undefined
    const library =
      useSavedAgent && record?.agentId !== undefined
        ? this.agentLibrary?.()
        : undefined
    const agent =
      library?.categories.find(({ id }) => id === record?.agentId) ??
      library?.categories.find(({ id }) => id === library.activeId)

    return {
      ...settings,
      ...(agent && {
        agentId: agent.id,
        customInstructions: agent.instructions,
      }),
      workspaceContext:
        projectContext(record?.projectId, binding?.handoff) || undefined,
    }
  }

  /** 在首次发送或跨引擎后创建独立原生会话，并先持久化映射。
   * @param record 统一会话。
   * @param payload 当前请求的设置。
   * @param provider 本轮提交指定的接入，默认使用聊天的下一轮选择。
   */
  private async binding(
    record: WorkspaceConversation,
    payload: Payload,
    provider = record.execution.provider,
  ) {
    let binding = record.bindings.at(-1)

    if (binding?.provider === provider) {
      return binding
    }

    this.creatingProviders.set(
      provider,
      (this.creatingProviders.get(provider) || 0) + 1,
    )

    try {
      const project = this.registry
        .list(true)
        .find((entry) => entry.id === record.projectId)!
      const key = randomUUID()
      const nativeProject = (await this.execute(
        provider,
        key,
        'project.add',
        { path: project.path, name: project.name },
        this.client(key),
      )) as { id: string }
      const contextPath = record.turns.length
        ? join(this.history.directory, 'context', key + '.json')
        : undefined

      if (contextPath) {
        mkdirSync(join(this.history.directory, 'context'), {
          recursive: true,
          mode: 0o700,
        })

        saveWorkspaceFile(contextPath, {
          id: record.id,
          projectId: record.projectId,
          name: record.name,
          updatedAt: record.updatedAt,
          turns: record.turns,
        })
      }
      const handoff = workspaceHandoff(record, contextPath)
      const native = (await this.execute(
        provider,
        key,
        'thread.start',
        {
          projectId: nativeProject.id,
          settings: this.settings(
            payload,
            { handoff } as WorkspaceBinding,
            record.id,
          ),
        },
        this.client(key),
      )) as RemoteConversation

      binding = {
        key,
        provider,
        projectId: nativeProject.id,
        threadId: native.id,
        hydrated: true,
        handoff,
      }

      record.bindings.push(binding)

      this.loadedBindings.add(binding.key)

      record.context = null

      record.desktopAvailable = false

      this.save(record)

      if (record.permissionMode === 'ask') {
        await this.call(binding, 'thread.permission', { permissionMode: 'ask' })
      }

      return binding
    } finally {
      const pending = (this.creatingProviders.get(provider) || 1) - 1

      if (pending) {
        this.creatingProviders.set(provider, pending)
      } else {
        this.creatingProviders.delete(provider)

        for (const [id, pendingImport] of this.deferredImports) {
          if (pendingImport.provider === provider) {
            this.deferredImports.delete(id)

            this.importThread(
              provider,
              pendingImport.projectId,
              pendingImport.thread,
            )
          }
        }
      }
    }
  }

  /** 验证并切换会话执行选择，失败保留原选择；高中低与 Fast 以目标目录为准。
   * @param record 统一会话。
   * @param execution 用户选择的接入及模型参数。
   * @param revision 客户端读取时的修订号。
   */
  async select(
    record: WorkspaceConversation,
    execution: RemoteExecution,
    revision: unknown,
  ) {
    return this.locked(record, 'thread.execution', async () => {
      if (
        typeof execution.provider !== 'string' ||
        (execution.model !== undefined &&
          typeof execution.model !== 'string') ||
        (execution.effort !== undefined &&
          typeof execution.effort !== 'string') ||
        (execution.fast !== undefined && typeof execution.fast !== 'boolean')
      ) {
        throw new Error('执行配置格式无效，请重新选择接入和模型')
      }

      if (
        record.archived ||
        revision !== record.executionRevision ||
        !this.providers().includes(execution.provider)
      ) {
        throw new Error('执行选择已变化或接入不可用，请刷新会话后重试')
      }
      const key = 'selection-' + execution.provider
      let status = object(
        await this.execute(
          execution.provider,
          key,
          'device.status',
          {},
          this.client(key),
        ),
      )

      const deadline = Date.now() + 20000

      while (
        status.online === false &&
        status.initializing === true &&
        Date.now() < deadline
      ) {
        await new Promise<void>((done) => setTimeout(done, 150))

        status = object(
          await this.execute(
            execution.provider,
            key,
            'device.status',
            {},
            this.client(key),
          ),
        )
      }

      const authentication = (
        status.capabilities as string[] | undefined
      )?.includes('auth.status')
        ? object(
            await this.execute(
              execution.provider,
              key,
              'auth.status',
              {},
              this.client(key),
            ),
          )
        : undefined
      const requiresAuthentication =
        authentication && authentication.state !== 'authenticated'

      if (status.online === false && !requiresAuthentication) {
        throw new Error(
          typeof status.message === 'string'
            ? status.message
            : '目标 CLI 暂不可用',
        )
      }

      if (
        record.permissionMode === 'ask' &&
        !requiresAuthentication &&
        !(status.capabilities as string[] | undefined)?.includes(
          'thread.permission.ask',
        )
      ) {
        throw new Error('目标 CLI 不支持操作前询问，请先修改会话权限')
      }
      const models = requiresAuthentication
        ? []
        : ((await this.execute(
            execution.provider,
            key,
            'model.list',
            {},
            this.client(key),
          )) as RemoteModel[])
      const remembered = record.selections?.[execution.provider]
      const model =
        models.find(
          (entry) => entry.id === (execution.model || remembered?.model),
        ) ||
        (!execution.model
          ? models.find((entry) => entry.isDefault) || models[0]
          : undefined)

      if (
        !requiresAuthentication &&
        (!model ||
          (execution.effort && !model.efforts.includes(execution.effort)) ||
          (execution.fast && !model.fastServiceTier))
      ) {
        throw new Error('目标模型或推理档位不可用，请重新选择')
      }
      const rememberedEffort =
        remembered?.effort && model?.efforts.includes(remembered.effort)
          ? remembered.effort
          : undefined

      if (
        record.archived ||
        revision !== record.executionRevision ||
        !this.providers().includes(execution.provider)
      ) {
        throw new Error('执行选择已变化或接入不可用，请刷新会话后重试')
      }

      const selected: RemoteExecution = requiresAuthentication
        ? { provider: execution.provider }
        : {
            provider: execution.provider,
            model: model!.id,
            effort:
              execution.effort ||
              rememberedEffort ||
              (model!.efforts.includes(model!.defaultEffort)
                ? model!.defaultEffort
                : model!.efforts[0]) ||
              '',
            fast:
              execution.fast ??
              (remembered?.fast === true && Boolean(model?.fastServiceTier)),
          }
      const next = {
        ...record,
        execution: selected,
        executionError: undefined,
        readOnly:
          record.running || execution.provider === record.execution.provider
            ? record.readOnly
            : false,
        selections: {
          ...record.selections,
          [record.execution.provider]: record.execution,
          [selected.provider]: selected,
        },
        executionRevision: record.executionRevision + 1,
        context:
          record.running ||
          (execution.provider === record.execution.provider &&
            selected.model === record.execution.model)
            ? record.context
            : null,
      }

      const modelChanged =
        !requiresAuthentication &&
        selected.provider === record.execution.provider &&
        selected.model !== record.execution.model

      // 先同步配置，再保存会话选择；自动续发必须在保存成功之后触发。
      const updatedQueues: WorkspaceBinding[] = []

      for (const binding of record.bindings) {
        if (
          binding.provider === selected.provider &&
          this.queues.get(binding.key)?.entries.length
        ) {
          await this.call(binding, 'promptQueue.execution', {
            ...selected,
          })

          updatedQueues.push(binding)
        }
      }

      this.save(next)

      Object.assign(record, next)

      this.emit(
        'thread.execution',
        {
          threadId: record.id,
          execution: selected,
          executionRevision: record.executionRevision,
          readOnly: record.readOnly === true,
        },
        record.id,
      )

      if (modelChanged) {
        for (const binding of updatedQueues) {
          await this.call(binding, 'promptQueue.execution', {
            ...selected,
            resume: true,
          })
        }
      }

      if (
        !requiresAuthentication &&
        !record.running &&
        !record.turns.some(runningTurn)
      ) {
        const origin = this.queueBinding(record)
        const pending =
          origin &&
          this.queues
            .get(origin.key)
            ?.entries.filter((entry) => !entry.movingToNewThread)
        const last = record.turns.at(-1)

        if (
          origin &&
          origin.provider !== selected.provider &&
          pending?.[0]?.status === 'error' &&
          (isModelLimit(pending[0].error) ||
            (last?.status === 'failed' &&
              last.id.startsWith(origin.key + '_') &&
              isModelLimit(last.error || '')))
        ) {
          try {
            const destination = await this.binding(record, {})

            await this.transferExecutionQueue(
              record,
              origin,
              destination,
              pending,
              selected,
            )
          } catch (cause) {
            return {
              ...this.history.public(record, false),
              executionError:
                cause instanceof Error
                  ? cause.message
                  : '引导切换模型未确认，请重试',
            }
          }
        }
      }

      return this.history.public(record, false)
    })
  }

  /** 允许内部定时入队读取已保留附件。标记只存在于服务端连接对象上。
   * @param client 插件入队使用的内部连接。
   */
  holdRetainedAttachments(client: AgentClient) {
    this.heldAttachmentClients.add(client)
  }

  /** 在目标原生会话中分块上传统一附件，不暴露服务器文件路径。
   * @param record 统一会话。
   * @param binding 目标原生来源。
   * @param payload 提交的附件标识。
   * @param client 拥有上传的手机连接，或已标记的内部定时连接。
   * @param attachmentSources 转交附件时由代理保留的原始上传标识。
   */
  private async transfer(
    record: WorkspaceConversation,
    binding: WorkspaceBinding,
    payload: Payload,
    client: AgentClient,
    attachmentSources?: ReadonlyMap<string, string>,
  ) {
    const files = this.heldAttachmentClients.has(client)
      ? this.attachments.queued(
          record.projectId,
          Array.isArray(payload.attachmentIds)
            ? payload.attachmentIds.filter(
                (id): id is string => typeof id === 'string',
              )
            : [],
        )
      : this.attachments.resolve(
          client,
          record.projectId,
          payload.attachmentIds,
        )
    const ids: string[] = []

    for (const file of files) {
      const begin = object(
        await this.call(binding, 'attachment.begin', {
          name: file.name,
          size: file.size,
          mime: file.mime,
        }),
      )
      const id = required(begin.id, '附件')
      const handle = await open(file.path, 'r')

      try {
        const buffer = Buffer.alloc(attachmentLimits.chunkBytes)
        let offset = 0

        while (offset < file.size) {
          const { bytesRead } = await handle.read(
            buffer,
            0,
            Math.min(buffer.length, file.size - offset),
            offset,
          )

          if (!bytesRead) {
            throw new Error('附件读取不完整，请重新选择')
          }

          await this.call(binding, 'attachment.chunk', {
            id,
            offset,
            data: buffer.subarray(0, bytesRead).toString('base64'),
          })

          offset += bytesRead
        }

        await this.call(binding, 'attachment.finish', { id })

        this.history.resource(
          record.projectId,
          binding,
          {
            id,
            name: file.name,
            size: file.size,
            mime: file.mime,
            kind: file.kind,
          },
          attachmentSources?.get(file.id) ?? file.id,
        )

        ids.push(id)
      } catch (cause) {
        await this.call(binding, 'attachment.cancel', { id }).catch(
          () => undefined,
        )

        throw cause
      } finally {
        await handle.close()
      }
    }

    return { files, ids }
  }

  /** 获取按最近活动排序的统一会话索引。
   * @param projectId 普通会话的项目过滤条件。
   * @param archived 是否读取归档。
   */
  private conversationsForList(projectId: unknown, archived: boolean) {
    return [...this.history.conversations.values()]
      .filter(
        (entry) =>
          Boolean(entry.archived) === archived &&
          (archived || entry.projectId === projectId),
      )
      .sort(
        (left, right) =>
          right.updatedAt - left.updatedAt || left.id.localeCompare(right.id),
      )
  }

  /** 分页读取统一索引，游标只在统一列表内生效。
   * @param payload 项目过滤条件及上一页游标。
   * @param archived 是否读取归档。
   */
  private list(payload: Payload, archived: boolean) {
    const offset = payload.cursor === undefined ? 0 : Number(payload.cursor)

    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      (payload.cursor !== undefined && String(offset) !== payload.cursor)
    ) {
      throw new Error('会话分页游标无效')
    }
    const records = this.conversationsForList(payload.projectId, archived)

    return {
      threads: records
        .slice(offset, offset + 30)
        .map((record) => this.history.public(record, false)),
      nextCursor: offset + 30 < records.length ? String(offset + 30) : null,
    }
  }

  /** 搜索全部归档并返回指定页，最后一页清空时回退到上一页。
   * @param payload 页码、每页条数和会话或项目名称关键词。
   */
  private archivePage(payload: Payload) {
    const page = payload.page
    const size = payload.pageSize
    const query = payload.query

    if (
      typeof page !== 'number' ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > 50 ||
      typeof query !== 'string' ||
      query.length > 200
    ) {
      throw new Error('归档搜索或分页参数无效')
    }
    const keyword = query.trim().toLowerCase()
    const projects = new Map(
      this.registry.list(true).map(({ id, name }) => [id, name]),
    )
    const records = this.conversationsForList(undefined, true).filter(
      (record) =>
        !keyword ||
        (record.name === '新会话'
          ? this.history.displayName(record)
          : conversationTitle(record)
        )
          .toLowerCase()
          .includes(keyword) ||
        projects.get(record.projectId)?.toLowerCase().includes(keyword),
    )
    const pageCount = Math.max(1, Math.ceil(records.length / size))
    const current = Math.min(page, pageCount)

    return {
      page: current,
      pageCount,
      threads: records
        .slice((current - 1) * size, current * size)
        .map((record) => ({
          ...this.history.public(record, false),
          projectName: projects.get(record.projectId),
        })),
    }
  }

  /** 处理已认证的统一工作区请求。
   * @param provider 手机当前选择的默认接入。
   * @param action 远程业务动作。
   * @param payload 经过协议解析的请求参数。
   * @param client 当前手机连接。
   * @param assistantAgent 小R派发时使用自己的分工，指定 ID 时在发送成功后固定到会话。
   */
  async handle(
    provider: CliProvider,
    action: string,
    payload: Payload,
    client: AgentClient,
    assistantAgent?: { pin?: string },
  ): Promise<unknown> {
    if (action === 'project.list') {
      await this.discover(payload.forceReload === true)

      const projects = this.registry.list()

      if (payload.sidebar !== true) {
        return projects
      }
      const sidebarProjects =
        payload.assistantWorkspace === true
          ? [
              ...projects,
              this.registry
                .list(true)
                .find(({ id }) => id === assistantWorkProject.id) ??
                assistantWorkProject,
            ]
          : projects
      const running = new Map<string, RemoteConversationProgress[]>()

      for (const record of this.history.conversations.values()) {
        if (record.running && !record.archived) {
          const conversations = running.get(record.projectId) ?? []

          conversations.push(
            this.conversationProgress(record, record.updatedAt * 1000),
          )

          running.set(record.projectId, conversations)
        }
      }

      return sidebarProjects.map((project) => {
        const runningProgress = running.get(project.id) ?? []

        return {
          ...project,
          runningProgress,
          runningThreadIds: runningProgress.map(({ threadId }) => threadId),
        }
      })
    }

    if (action.startsWith('project.')) {
      let result

      switch (action) {
        case 'project.chat':
          result =
            payload.projectId === assistantWorkProject.id
              ? this.registry.ensureAssistantWorkspace()
              : this.registry.ensureChat()

          break
        case 'project.add':
          result = this.registry.add(
            required(payload.path, '目录'),
            required(payload.name, '项目名称'),
          )
          break
        case 'project.rename':
          result = this.registry.rename(
            required(payload.projectId, '项目'),
            required(payload.name, '项目名称'),
          )
          break
        case 'project.remove': {
          const projectId = required(payload.projectId, '项目')

          for (const record of this.history.conversations.values()) {
            if (record.projectId === projectId) {
              if (this.locks.has(record.id)) {
                throw new Error('项目内的会话正在处理，请稍后重试')
              }

              this.idle(record)
            }
          }

          result = this.registry.remove(projectId)

          break
        }
        case 'project.reorder':
          result = this.registry.reorder(payload.ids)
          break
        default:
          throw new Error('不支持的项目操作')
      }

      this.emit('projects.changed', {})

      return result
    }

    if (action === 'thread.archiveList') {
      await this.discover(false)

      return this.list(payload, true)
    }

    if (action === 'thread.archivePage') {
      await this.discover(false)

      return this.archivePage(payload)
    }

    if (
      action === 'file.open' &&
      (payload.projectId === '' || payload.projectId === undefined)
    ) {
      return openChatFile(this.attachments, '', undefined, payload.path, true)
    }
    const projectId = required(payload.projectId, '项目')

    if (
      projectId === assistantAttachmentScope &&
      (action === 'attachment.read' || action === 'file.preview')
    ) {
      return action === 'attachment.read'
        ? this.attachments.read(projectId, payload)
        : this.attachments.previewText(projectId, required(payload.id, '附件'))
    }

    if (
      projectId === knowledgeNoteAttachmentScope &&
      action === 'attachment.read'
    ) {
      this.attachments.resolve(client, projectId, [payload.id])

      return this.attachments.read(projectId, payload)
    }

    if (action.startsWith('attachment.') && action !== 'attachment.read') {
      if (
        projectId !== knowledgeNoteAttachmentScope &&
        projectId !== assistantAttachmentScope &&
        projectId !== taskScheduleAttachmentScope
      ) {
        this.registry.resolve(projectId)
      }

      switch (action) {
        case 'attachment.begin':
          return this.attachments.begin(client, projectId, payload)
        case 'attachment.chunk':
          return this.attachments.chunk(client, projectId, payload)
        case 'attachment.finish':
          return this.attachments.finish(client, projectId, payload.id)
        case 'attachment.cancel':
          return this.attachments.cancel(client, projectId, payload.id)
        default:
          throw new Error('不支持的附件操作')
      }
    }

    if (action === 'thread.list') {
      if (projectId !== assistantWorkProject.id) {
        this.registry.resolve(projectId, false)
      }

      await this.discover(false)

      return this.list(payload, false)
    }

    const cwd = this.registry.resolve(
      projectId,
      ![
        'thread.resume',
        'thread.read',
        'thread.usage',
        'thread.context',
        'thread.archiveRead',
        'thread.unarchive',
        'thread.export',
        'attachment.read',
        'file.preview',
      ].includes(action),
    )

    if (action === 'soul.progress') {
      return soulProgress(
        cwd,
        userSettings(payload.settings).agentId,
        projectId === 'general-chat',
      )
    }

    if (action === 'thread.start') {
      const scope = this.knowledge?.conversationScope(
        payload.knowledgeScope === undefined
          ? defaultConversationKnowledgeScope
          : payload.knowledgeScope,
      )
      const record = this.history.create(
        projectId,
        { provider },
        undefined,
        scope,
      )

      client.threads.clear()

      client.threads.add(record.id)

      return this.history.public(record)
    }

    if (action === 'file.open') {
      const [threadId] = client.threads
      const thread = this.history.conversations.get(threadId)

      return openChatFile(
        this.attachments,
        projectId,
        cwd,
        payload.path,
        payload.reveal === true,
        undefined,
        thread?.projectId === projectId ? thread.turns : [],
      )
    }

    if (action === 'file.prepare') {
      return this.attachments.snapshot(
        projectId,
        cwd,
        required(payload.path, '文件'),
      )
    }

    if (action === 'attachment.read' || action === 'file.preview') {
      const source = this.history.resourceSource(
        projectId,
        required(payload.id, '附件'),
      )

      if (source) {
        if (source.cachedId) {
          return action === 'attachment.read'
            ? {
                ...this.attachments.read(projectId, {
                  ...payload,
                  id: source.cachedId,
                }),
                id: payload.id,
              }
            : this.attachments.previewText(projectId, source.cachedId)
        }
        const key = 'resource-' + source.provider

        return this.execute(
          source.provider,
          key,
          action,
          {
            ...payload,
            projectId: source.nativeProjectId,
            id: source.nativeId,
          },
          this.client(key),
        )
      }

      return action === 'attachment.read'
        ? this.attachments.read(projectId, payload)
        : this.attachments.previewText(projectId, required(payload.id, '附件'))
    }

    if (action === 'skill.list') {
      const project = this.registry
        .list(true)
        .find((entry) => entry.id === projectId)!

      if (provider === 'codex' || !this.fallbackSkills) {
        return this.listRuntimeSkills(
          provider,
          project,
          payload.forceReload === true,
        )
      }

      const [own, codex] = await Promise.all([
        this.listRuntimeSkills(
          provider,
          project,
          payload.forceReload === true,
        ).catch(() => ({
          skills: [],
          errors: ['当前 CLI 的原生技能目录暂时无法读取'],
        })),
        this.sharedSkills(project, payload.forceReload === true),
      ])

      return mergeSkillCatalogs(own, codex)
    }
    const record = this.record(payload)

    if (action === 'thread.usage') {
      const { provider, model } = record.execution
      const revision = record.executionRevision
      const key = 'catalog-' + provider
      const usage = (await this.execute(
        provider,
        key,
        'usage.read',
        {},
        this.client(key),
      )) as RemoteUsage
      const current = this.record(payload)

      if (
        current.executionRevision !== revision ||
        current.execution.provider !== provider ||
        current.execution.model !== model
      ) {
        throw new Error('会话执行模型已变化，请重新查询额度')
      }

      return {
        projectId,
        threadId: current.id,
        execution: { provider, model },
        usage,
      } satisfies RemoteThreadUsage
    }

    if (action === 'thread.context') {
      if (record.archived) {
        throw new Error('归档会话只能查看')
      }

      return { threadId: record.id, context: record.context || null }
    }

    if (this.failures.has(record.id)) {
      try {
        this.save(record)
      } catch (cause) {
        throw new Error(
          '统一历史保存失败：' +
            (cause instanceof Error
              ? cause.message
              : this.failures.get(record.id)),
        )
      }
    }

    if (action === 'thread.export') {
      const turns: RemoteTurn[] = []

      for (const binding of record.bindings) {
        const revision = this.eventRevisions.get(binding.key) || 0
        const result = object(await this.call(binding, 'thread.export', {}))
        const source = result.thread as RemoteConversation | undefined

        if (!source || !Array.isArray(source.turns)) {
          throw new Error('无法读取完整会话历史，请更新电脑代理')
        }
        const exported = this.translate(
          record,
          binding,
          source.turns,
          'turns',
        ) as RemoteTurn[]
        const latest = new Map(record.turns.map((turn) => [turn.id, turn]))
        const changed = revision !== (this.eventRevisions.get(binding.key) || 0)
        const ids = new Set(exported.map((turn) => turn.id))

        turns.push(
          ...exported.map((turn) =>
            changed
              ? latest.get(turn.id) || turn
              : {
                  ...turn,
                  knowledgeCitations: latest.get(turn.id)?.knowledgeCitations,
                },
          ),
        )

        turns.push(
          ...record.turns.filter(
            (turn) =>
              turn.id.startsWith(binding.key + '_') && !ids.has(turn.id),
          ),
        )
      }

      turns.push(
        ...record.turns.filter(
          (turn) =>
            !record.bindings.some((binding) =>
              turn.id.startsWith(binding.key + '_'),
            ),
        ),
      )

      return {
        thread: this.history.public(
          { ...record, turns },
          true,
          Number.MAX_SAFE_INTEGER,
        ),
      }
    }

    if (action === 'thread.execution') {
      if (!client.threads.has(record.id)) {
        throw new Error('请先打开当前会话')
      }

      return this.select(
        record,
        object(payload.execution) as unknown as RemoteExecution,
        payload.executionRevision,
      )
    }

    if (action === 'thread.knowledgeScope') {
      const knowledge = this.knowledge

      if (!knowledge) {
        throw new Error('当前电脑代理不支持会话知识库范围')
      }

      return this.locked(record, action, async (current) => {
        if (!client.threads.has(current.id) || current.archived) {
          throw new Error('请先打开当前未归档会话')
        }

        const knowledgeScope = knowledge.conversationScope(payload.scope)

        this.save({ ...current, knowledgeScope })

        this.emit(action, { threadId: current.id, knowledgeScope }, current.id)

        return { knowledgeScope }
      })
    }

    if (action === 'thread.agent') {
      return this.locked(record, action, async (current) => {
        if (
          !client.threads.has(current.id) ||
          current.archived ||
          current.readOnly
        ) {
          throw new Error('请先打开可编辑的会话')
        }
        const agentId = payload.agentId

        if (
          typeof agentId !== 'string' ||
          (agentId &&
            !this.agentLibrary?.().categories.some(({ id }) => id === agentId))
        ) {
          throw new Error('智能体已不可用，请重新选择')
        }

        this.save({ ...current, agentId })

        this.emit(action, { threadId: current.id, agentId }, current.id)

        return { agentId }
      })
    }

    if (
      ['thread.resume', 'thread.read', 'thread.archiveRead'].includes(action)
    ) {
      const historyLimit = conversationSnapshotLimit(payload.historyLimit)

      if (
        action === 'thread.read' &&
        typeof payload.historyCursor === 'string'
      ) {
        const binding = record.bindings[0]

        if (
          !client.threads.has(record.id) ||
          record.bindings.length !== 1 ||
          !binding
        ) {
          throw new Error('请先打开当前会话，再加载更早内容')
        }

        return this.locked(record, action, async () => {
          const page = object(
            await this.call(binding, action, {
              historyLimit: payload.historyLimit,
              historyCursor: payload.historyCursor,
            }),
          )

          const translated = object(this.translate(record, binding, page))
          const thread = translated.thread as RemoteConversation
          const savedTurns = new Map(
            record.turns.map((turn) => [turn.id, turn]),
          )

          return {
            ...translated,
            thread: {
              ...thread,
              id: record.id,
              turns: thread.turns.map((turn) => ({
                ...turn,
                execution: { provider: binding.provider },
                knowledgeCitations: savedTurns.get(turn.id)?.knowledgeCitations,
              })),
            },
          }
        })
      }

      return this.locked(record, action, async () => {
        if (Boolean(record.archived) !== (action === 'thread.archiveRead')) {
          throw new Error('会话归档状态已变化，请刷新列表')
        }
        let restored: Payload = {
          activeTurnId: '',
          approvals: [],
          questions: [],
        }

        if (
          payload.forceReload === true &&
          (record.bindings.length !== 1 || !record.desktopAvailable)
        ) {
          throw new Error('只有尚未跨 CLI 接力的桌面会话可以获取桌面历史')
        }

        for (const binding of record.bindings) {
          if (
            binding !== record.bindings.at(-1) &&
            !this.queues.has(binding.key)
          ) {
            try {
              this.queues.set(
                binding.key,
                (await this.call(
                  binding,
                  'promptQueue.read',
                )) as RemotePromptQueue,
              )
            } catch (cause) {
              this.warnings.set(
                binding.provider,
                '旧接入队列暂不可用：' +
                  (cause instanceof Error ? cause.message : '无法读取队列'),
              )
            }
          }

          if (
            !binding.hydrated ||
            binding === record.bindings.at(-1) ||
            payload.forceReload === true
          ) {
            try {
              restored = await this.restore(
                record,
                binding,
                payload,
                payload.forceReload === true,
              )

              delete record.executionError
            } catch (cause) {
              if (!binding.hydrated || payload.forceReload === true) {
                throw cause
              }

              await this.unavailable(record, binding, cause)
            }
          }
        }

        client.threads.clear()

        client.threads.add(record.id)

        const activeSource = record.bindings.find((binding) =>
          record.turns.some(
            (turn) =>
              turn.id.startsWith(binding.key + '_') &&
              ['starting', 'inProgress'].includes(turn.status),
          ),
        )

        if (activeSource && activeSource !== record.bindings.at(-1)) {
          restored = await this.restore(record, activeSource, payload)
        }

        const queueSource = this.queueBinding(record)

        if (queueSource && queueSource !== record.bindings.at(-1)) {
          this.rememberQueue(
            queueSource,
            await this.call(queueSource, 'promptQueue.read'),
          )
        }

        if (record.bindings.some((binding) => this.queues.has(binding.key))) {
          restored.promptQueue = this.queueSnapshot(record)
        }

        const snapshot = this.history.public(record, true, historyLimit)

        if (restored.historyCursor !== undefined) {
          const savedTurns = new Map(
            record.turns.map((turn) => [turn.id, turn]),
          )
          const page = (restored.thread as RemoteConversation).turns
          const pageIds = new Set(page.map(({ id }) => id))

          // 历史分页保留原游标和历史范围，并回填原生引擎尚未写盘的活动轮次。
          snapshot.turns = page.map((turn) => {
            const saved = savedTurns.get(turn.id)

            if (saved && runningTurn(turn)) {
              return structuredClone(saved)
            }

            return {
              ...turn,
              execution: saved?.execution,
              knowledgeCitations: saved?.knowledgeCitations,
            }
          })

          if (!record.archived) {
            snapshot.turns.push(
              ...record.turns
                .filter((turn) => runningTurn(turn) && !pageIds.has(turn.id))
                .map((turn) => structuredClone(turn)),
            )
          }
        }

        return {
          ...restored,
          thread: {
            ...snapshot,
            sourceProvider:
              activeSource?.provider || record.bindings.at(-1)?.provider,
          },
        }
      })
    }

    if (action === 'thread.unarchive') {
      return this.locked(record, action, async (current) => {
        const next = structuredClone(current)

        if (next.archived) {
          const binding = next.bindings.at(-1)

          if (binding?.archived) {
            await this.call(binding, action)

            binding.archived = false
          }

          next.archived = false

          next.readOnly = false

          next.updatedAt = Math.max(
            next.updatedAt,
            Math.floor(Date.now() / 1000),
          )

          this.registry.reveal(projectId)

          this.save(next)
        }
        const result = {
          thread: this.history.public(next, false),
          project:
            this.registry.list().find((entry) => entry.id === projectId) ??
            null,
        }

        if (current.archived) {
          this.emit('thread.unarchived', result)
        }

        return result
      })
    }

    if (
      !client.threads.has(record.id) &&
      !['thread.rename', 'thread.archive'].includes(action)
    ) {
      throw new Error('请先打开当前会话')
    }

    if (record.archived) {
      throw new Error('归档会话只能查看')
    }

    if (action === 'promptQueue.executionTransfer') {
      throw new Error('不支持此队列操作')
    }

    if (action === 'promptQueue.sendInNewThread') {
      if (!client.authenticated || record.readOnly) {
        throw new Error('当前会话不可修改')
      }

      const id = required(payload.id, '待发送内容')
      const key = JSON.stringify([record.id, id])

      if (this.sendingQueuedToNewThread.has(key)) {
        throw new Error('这条引导正在发送到新会话')
      }

      this.sendingQueuedToNewThread.set(key, record.id)

      try {
        return await this.sendQueuedInNewThread(record, payload, client, id)
      } finally {
        this.sendingQueuedToNewThread.delete(key)
      }
    }

    if (
      action === 'promptQueue.remove' &&
      this.sendingQueuedToNewThread.has(JSON.stringify([record.id, payload.id]))
    ) {
      throw new Error('这条引导正在发送到新会话')
    }

    if (
      ['thread.rename', 'thread.archive', 'thread.permission'].includes(action)
    ) {
      return this.locked(record, action, async () => {
        if (action !== 'thread.rename') {
          this.idle(record)
        }

        const next = structuredClone(record)

        if (action === 'thread.rename') {
          next.name = required(payload.name, '会话名称')

          if (next.name.length > 100) {
            throw new Error('会话名称不能超过 100 字符')
          }
        } else if (action === 'thread.archive') {
          next.archived = true

          next.readOnly = true
        } else {
          if (next.readOnly) {
            throw new Error('当前会话只读')
          }
          const mode = permissionMode(payload.permissionMode ?? null)
          const binding = next.bindings.at(-1)

          if (binding && binding.provider === next.execution.provider) {
            await this.call(binding, action, { permissionMode: mode })
          } else if (mode === 'ask') {
            const key = 'selection-' + next.execution.provider
            const status = object(
              await this.execute(
                next.execution.provider,
                key,
                'device.status',
                {},
                this.client(key),
              ),
            )

            if (
              !(status.capabilities as string[] | undefined)?.includes(
                'thread.permission.ask',
              )
            ) {
              throw new Error('目标 CLI 不支持操作前询问')
            }
          }

          next.permissionMode = mode
        }

        this.save(next)

        if (action === 'thread.archive') {
          checkpointSoulHistory(
            cwd,
            projectId,
            next.id,
            next.turns,
            'archived',
            (event) => this.emit('soul.activity', event, next.id),
          )
        }

        const result = {
          threadId: next.id,
          projectId,
          name: next.name,
          permissionMode: next.permissionMode,
        }

        this.emit(
          action === 'thread.rename'
            ? 'thread.renamed'
            : action === 'thread.archive'
              ? 'thread.archived'
              : 'thread.permission',
          result,
        )

        return result
      })
    }

    if (action === 'thread.capabilities') {
      const binding = record.bindings.at(-1)

      return binding
        ? this.call(binding, 'device.status')
        : { capabilities: [] }
    }

    if (action === 'image.prepare') {
      const itemId = required(payload.itemId, '图片记录')
      const binding = record.bindings.find((entry) =>
        itemId.startsWith(entry.key + '_'),
      )

      if (!binding) {
        throw new Error('图片记录不存在')
      }
      const attachment = (await this.call(binding, action, {
        ...payload,
        itemId: itemId.slice(binding.key.length + 1),
      })) as RemoteAttachment

      return this.history.resource(projectId, binding, attachment)
    }

    return this.locked(record, action, async (record) => {
      if (!client.threads.has(record.id) || record.archived) {
        throw new Error('会话已变化，请重新打开未归档会话后发送')
      }

      if (action === 'image.generate') {
        return this.generateImageTurn(record, payload)
      }

      if (action === 'thread.compact') {
        if (
          record.bindings.some((binding) =>
            this.queues
              .get(binding.key)
              ?.entries.some((entry) => entry.kind === 'compact'),
          )
        ) {
          throw new Error('压缩上下文已在队列中')
        }

        const binding = record.bindings.at(-1)

        if (
          binding?.provider !== record.execution.provider ||
          !record.turns.some((turn) => turn.id.startsWith(binding.key + '_'))
        ) {
          throw new Error('请先使用当前 CLI 发送一轮任务，再压缩上下文')
        }
      }

      if (action === 'turn.start') {
        this.idle(record, true)
      }

      if (action === 'turn.start' || action === 'turn.steer') {
        // 小R可能在选择会话、压缩或换模型时遇到其他客户端写入，持锁后再核对一次。
        if (payload.assistantExpected !== undefined) {
          const expected = object(payload.assistantExpected)

          if (
            expected.count !== record.turns.length ||
            expected.revision !== record.executionRevision ||
            expected.provider !== record.execution.provider ||
            (expected.permissionMode !== undefined &&
              expected.permissionMode !== (record.permissionMode ?? 'full')) ||
            record.readOnly
          ) {
            throw new Error('目标会话已变化，已取消派发')
          }
        }
      }
      const activeSource = record.bindings.find((binding) =>
        record.turns.some(
          (turn) => turn.id.startsWith(binding.key + '_') && runningTurn(turn),
        ),
      )
      const source = activeSource || record.bindings.at(-1)

      if (action === 'promptQueue.compact') {
        if (!client.authenticated || record.readOnly) {
          throw new Error('当前会话不可修改')
        }

        const id = required(payload.id, '引导标识')
        const queue = this.queueSnapshot(record)

        if (queue.acceptedIds.includes(id)) {
          return { ...queue, acceptedId: id }
        }

        if (queue.entries.some((entry) => entry.kind === 'compact')) {
          throw new Error('压缩上下文已在队列中')
        }

        if (
          !source ||
          !record.turns.some((turn) => turn.id.startsWith(source.key + '_'))
        ) {
          throw new Error('请先发送一轮任务，再压缩上下文')
        }

        const result = await this.call(source, action, { id })

        this.rememberQueue(source, result)

        return this.queueSnapshot(record, id)
      }

      const queueProvider =
        payload.provider === undefined
          ? record.execution.provider
          : (payload.provider as CliProvider)

      if (action === 'promptQueue.enqueue') {
        if (!this.providers().includes(queueProvider)) {
          throw new Error('队列接入不可用，请重新选择模型后发送')
        }

        const id = payload.id

        if (
          typeof id === 'string' &&
          record.bindings.some((binding) =>
            this.queues.get(binding.key)?.acceptedIds?.includes(id),
          )
        ) {
          return this.queueSnapshot(record, id)
        }

        // 新接入已经运行时可接收本轮队列，旧接入的暂停项继续留在原处。
        if (
          (source && source.provider !== queueProvider) ||
          (this.queueBinding(record) !== source &&
            (!activeSource || activeSource !== record.bindings.at(-1)))
        ) {
          this.idle(record)
        }
      }

      const queueSource =
        action.startsWith('promptQueue.') && action !== 'promptQueue.enqueue'
          ? this.queueBinding(record, payload.id)
          : undefined

      const queued =
        queueSource &&
        this.queues
          .get(queueSource.key)
          ?.entries.find((entry) => entry.id === payload.id)

      if (queued?.kind === 'compact' && action === 'promptQueue.steer') {
        throw new Error('压缩上下文将在当前任务结束后执行')
      }

      if (
        queued &&
        queueSource &&
        action === 'promptQueue.steer' &&
        (source !== queueSource || queued.executionTarget)
      ) {
        if (!client.authenticated || record.readOnly) {
          throw new Error('当前会话不可修改')
        }

        const active = record.turns.find(
          (turn) => turn.id === payload.expectedTurnId && runningTurn(turn),
        )

        if (!source || !active || !active.id.startsWith(source.key + '_')) {
          throw new Error('当前任务已变化，请刷新后重新引导')
        }

        if (queued.text !== payload.expectedText) {
          throw new Error('该内容已被其他客户端修改，请刷新后重新引导')
        }

        const id = await this.transferQueuedExecution(
          record,
          queueSource,
          source,
          queued,
          active.execution ||
            record.selections?.[source.provider] || {
              provider: source.provider,
            },
          true,
        )
        const result = await this.call(
          source,
          action,
          toNativeTaskPayload(source.key, action, { ...payload, id }),
        )

        this.rememberQueue(source, result)

        const snapshot = this.queueSnapshot(record)
        const failed = snapshot.entries.find((entry) => entry.id === id)

        if (failed) {
          throw new Error(failed.error || '引导未确认，请检查当前任务后重试')
        }

        return snapshot
      }

      if (
        queued &&
        queued.kind !== 'compact' &&
        queueSource &&
        action === 'promptQueue.retry' &&
        (queueSource.provider !== record.execution.provider ||
          queued.executionTarget)
      ) {
        if (!client.authenticated || record.readOnly) {
          throw new Error('当前会话不可修改')
        }

        if (record.running || record.turns.some(runningTurn)) {
          throw new Error('请等待当前任务结束后继续引导')
        }

        const target = await this.binding(record, payload)
        const pending =
          this.queues
            .get(queueSource.key)
            ?.entries.filter((entry) => !entry.movingToNewThread) || []

        if (
          pending[0]?.id === queued.id &&
          (queued.executionTarget || isModelLimit(queued.error))
        ) {
          await this.transferExecutionQueue(
            record,
            queueSource,
            target,
            pending,
            record.execution,
          )
        } else {
          await this.transferQueuedExecution(
            record,
            queueSource,
            target,
            queued,
            record.execution,
          )
        }

        return this.queueSnapshot(record)
      }

      if (action === 'promptQueue.retry' && queueSource !== source) {
        this.idle(record, true)
      }

      const binding =
        action === 'turn.start' || action === 'promptQueue.enqueue' || !source
          ? await this.binding(
              record,
              payload,
              action === 'promptQueue.enqueue'
                ? queueProvider
                : record.execution.provider,
            )
          : queueSource || source

      if (
        !binding.hydrated ||
        (action === 'promptQueue.enqueue' &&
          !this.loadedBindings.has(binding.key))
      ) {
        await this.restore(record, binding, payload)
      }

      if (
        action === 'promptQueue.enqueue' &&
        !this.loadedBindings.has(binding.key)
      ) {
        throw new Error('目标会话当前只读，暂时无法发送')
      }

      if (action === 'turn.start') {
        await this.call(binding, 'thread.permission', {
          permissionMode: record.permissionMode || 'full',
        })
      }
      const queueExecution =
        record.selections?.[binding.provider] ||
        (binding.provider === record.execution.provider
          ? record.execution
          : undefined)
      const nativePayload = toNativeTaskPayload(binding.key, action, {
        ...payload,
        ...(action === 'promptQueue.enqueue' && queueExecution?.model
          ? queueExecution
          : {}),
        settings: this.settings(
          payload,
          binding,
          record.id,
          assistantAgent === undefined &&
            (action === 'turn.start' || action === 'promptQueue.enqueue'),
        ),
      })

      delete nativePayload.knowledgeContext

      delete nativePayload.knowledgeScope

      delete nativePayload.soulCitationOffset

      delete nativePayload.ragHistory

      delete nativePayload.presentationVersion

      delete nativePayload.conciseAnswer

      delete nativePayload.holdForSteer

      if (action === 'promptQueue.take') {
        delete nativePayload.mode
      }

      if (
        ['turn.start', 'turn.steer', 'promptQueue.enqueue'].includes(action)
      ) {
        let citations: KnowledgeCitation[] = []
        const requestedScope =
          payload.knowledgeScope === undefined
            ? undefined
            : this.knowledge?.conversationScope(payload.knowledgeScope)
        const transfer = await this.transfer(record, binding, payload, client)

        delete nativePayload.assistantExpected

        nativePayload.attachmentIds = transfer.ids

        const scope =
          requestedScope ??
          record.knowledgeScope ??
          (record.automation ? [] : defaultConversationKnowledgeScope)
        const steeredTurn =
          action === 'turn.steer' && scope.length
            ? record.turns.find(
                (entry) =>
                  entry.id === (payload.expectedTurnId ?? payload.turnId),
              )
            : undefined

        const ragHistory =
          action !== 'turn.steer' || scope.length
            ? readRagHistory(
                record.turns.slice(-2).flatMap(({ items }) => {
                  const input = [...items]
                    .reverse()
                    .find(
                      ({ type, text }) => type === 'userMessage' && text.trim(),
                    )

                  return input
                    ? [splitCodexDesktopMessage(input.text).text]
                    : []
                }),
              )
            : []

        if (action !== 'turn.steer' && ragHistory.length) {
          nativePayload.ragHistory = ragHistory
        }

        if (
          scope.length &&
          typeof payload.text === 'string' &&
          !payload.text.trimStart().startsWith('/')
        ) {
          nativePayload.knowledgeContext =
            await this.knowledge?.conversationContext(
              payload.text,
              scope,
              (activity) => {
                citations = structuredClone(activity.citations ?? [])

                this.emit(
                  'thread.knowledgeRetrieval',
                  { threadId: record.id, ...activity },
                  record.id,
                )
              },
              Math.max(
                0,
                ...(steeredTurn?.knowledgeCitations ?? []).map(
                  ({ number }) => number,
                ),
              ),
              ragHistory,
            )
        }

        if (action !== 'turn.steer' && citations.length) {
          nativePayload.soulCitationOffset = Math.max(
            ...citations.map(({ number }) => number),
          )
        }

        if (
          this.fallbackSkills &&
          binding.provider !== 'codex' &&
          typeof payload.text === 'string' &&
          !payload.text.trimStart().startsWith('/')
        ) {
          const project = this.registry
            .list(true)
            .find(({ id }) => id === projectId)!
          const catalog = await skillCatalogForTurn(
            this.sharedSkills(project),
            () => this.availableSharedSkills(),
          )
          const context = sharedSkillContext(catalog.skills, payload.text)

          if (context) {
            nativePayload.knowledgeContext = [
              nativePayload.knowledgeContext,
              context,
            ]
              .filter(Boolean)
              .join('\n\n')
          }
        }

        nativePayload.knowledgeContext = turnKnowledgeContext(
          {
            knowledgeContext: nativePayload.knowledgeContext,
            presentationVersion: payload.presentationVersion,
            conciseAnswer: payload.conciseAnswer,
          },
          transfer.files,
        )

        if (action === 'turn.start') {
          const previous = record.execution
          const model =
            typeof payload.model === 'string' ? payload.model : previous.model

          record.execution = {
            provider: binding.provider,
            model,
            effort:
              typeof payload.effort === 'string'
                ? payload.effort
                : model === previous.model
                  ? previous.effort
                  : undefined,
            fast:
              typeof payload.fast === 'boolean'
                ? payload.fast
                : record.execution.fast,
          }

          nativePayload.model = record.execution.model

          nativePayload.effort = record.execution.effort || undefined

          nativePayload.fast = record.execution.fast

          this.save(record)
        }

        if (action === 'turn.start') {
          this.idle(record, true)
        }

        // 先登记引用，原生运行时可能在请求返回前同步推送 turn.started。
        if (action === 'turn.start') {
          this.startingCitations.set(binding.key, citations)
        } else if (
          action === 'promptQueue.enqueue' &&
          typeof payload.id === 'string'
        ) {
          record.queuedKnowledgeCitations ??= {}

          record.queuedKnowledgeCitations[
            JSON.stringify([binding.key, payload.id])
          ] ??= citations

          this.save(record)
        }
        let result: unknown

        try {
          result = await this.call(binding, action, nativePayload)
        } finally {
          if (action === 'turn.start') {
            this.startingCitations.delete(binding.key)
          }
        }

        this.attachments.retain(transfer.files)

        if (action === 'promptQueue.enqueue' && object(result).entries) {
          this.rememberQueue(binding, result)

          return this.queueSnapshot(
            record,
            (result as RemotePromptQueue).acceptedId,
          )
        }

        if (action === 'turn.start') {
          const turn = this.translate(
            record,
            binding,
            result,
            'turn',
          ) as RemoteTurn

          turn.knowledgeCitations = [
            ...citations,
            ...(turn.knowledgeCitations ?? []),
          ]

          mergeTurn(record, turn)

          const savedTurn = record.turns.find((entry) => entry.id === turn.id)!
          const reportAssistantThread =
            assistantAgent !== undefined ||
            (record.projectId === assistantWorkProject.id &&
              runningTurn(savedTurn))

          if (reportAssistantThread) {
            record.running = record.turns.some(runningTurn)
          }

          record.updatedAt = Math.max(record.updatedAt, Date.now() / 1000)

          const agentId = assistantAgent?.pin
          const agentChanged =
            agentId !== undefined && record.agentId !== agentId

          if (agentChanged) {
            record.agentId = agentId
          }

          this.save(
            record,
            conversationTitle(
              {
                preview: typeof payload.text === 'string' ? payload.text : '',
              },
              '',
            ) ||
              conversationTitle({ preview: transfer.files[0]?.name }, '') ||
              '附件任务',
          )

          if (reportAssistantThread) {
            this.emit('thread.status', {
              threadId: record.id,
              projectId: record.projectId,
              running: record.running,
              turnId: savedTurn.id,
              status: savedTurn.status,
              newMessage: true,
              thread: this.history.public(record, false),
            })
          }

          if (agentChanged) {
            this.emit(
              'thread.agent',
              { threadId: record.id, agentId },
              record.id,
            )
          }

          return structuredClone(savedTurn)
        }

        if (steeredTurn && citations.length) {
          steeredTurn.knowledgeCitations = [
            ...(steeredTurn.knowledgeCitations ?? []),
            ...citations,
          ]

          this.save(record)

          this.emit(
            'turn.knowledgeCitations',
            {
              threadId: record.id,
              turnId: steeredTurn.id,
              citations: steeredTurn.knowledgeCitations,
            },
            record.id,
          )
        }

        return this.translate(
          record,
          binding,
          result,
          action === 'turn.start' ? 'turn' : '',
        )
      }
      const result = await this.call(binding, action, nativePayload)

      if (action === 'thread.compact') {
        checkpointSoulHistory(
          cwd,
          projectId,
          record.id,
          record.turns,
          'manualCompaction',
          (event) => this.emit('soul.activity', event, record.id),
        )
      }

      if (action.startsWith('promptQueue.') && object(result).entries) {
        this.rememberQueue(binding, result)

        return this.queueSnapshot(
          record,
          (result as RemotePromptQueue).acceptedId,
        )
      }

      if (action === 'promptQueue.take' && object(result).queue) {
        this.rememberQueue(binding, object(result).queue)

        return {
          ...object(this.translate(record, binding, result)),
          queue: this.queueSnapshot(record),
        }
      }

      return this.translate(record, binding, result)
    })
  }

  /** 将已登记附件复制为目标项目的上传，供小R派发、引导和队列转交使用。
   * @param sourceProjectId 原附件所属项目。
   * @param projectId 接收附件的项目。
   * @param files 统一附件标识及元数据。
   * @param client 目标上传的内部连接。
   * @param uploads 本次生成的上传标识，失败时也供调用方清理。
   */
  private async copyAttachments(
    sourceProjectId: string,
    projectId: string,
    files: RemoteAttachment[],
    client: AgentClient,
    uploads: string[],
  ) {
    const sources = new Map<string, string>()

    for (const file of files) {
      const upload = this.attachments.begin(client, projectId, { ...file })

      uploads.push(upload.id)

      let offset = 0

      while (offset < file.size) {
        const chunk = object(
          sourceProjectId === taskScheduleAttachmentScope
            ? this.attachments.read(sourceProjectId, { id: file.id, offset })
            : await this.handle(
                'codex',
                'attachment.read',
                { projectId: sourceProjectId, id: file.id, offset },
                client,
              ),
        )

        offset = this.attachments.chunk(client, projectId, {
          id: upload.id,
          offset,
          data: chunk.data,
        }).offset
      }

      this.attachments.finish(client, projectId, upload.id)

      sources.set(upload.id, file.sourceId ?? file.id)
    }

    return sources
  }

  /** 将小R聊天里已保存的附件随项目任务或引导发送。
   * @param provider 目标会话的接入。
   * @param action 启动轮次或引导运行中轮次。
   * @param payload 目标项目、会话和本轮消息。
   * @param client 小R发送消息使用的内部连接。
   * @param files 本轮小R消息已保存的附件。
   * @param signal 任务取消时中止发送。
   * @param assistantAgent 发送成功后固定到会话的智能体。
   */
  async sendWithAssistantAttachments(
    provider: CliProvider,
    action: 'turn.start' | 'turn.steer',
    payload: Payload & { projectId: string },
    client: AgentClient,
    files: RemoteAttachment[],
    signal: AbortSignal,
    assistantAgent?: { pin?: string },
  ) {
    const { projectId } = payload
    const uploads: string[] = []

    try {
      signal.throwIfAborted()

      await this.copyAttachments(
        assistantAttachmentScope,
        projectId,
        files,
        client,
        uploads,
      )

      signal.throwIfAborted()

      return await this.handle(
        provider,
        action,
        {
          ...payload,
          attachmentIds: uploads,
        },
        client,
        assistantAgent,
      )
    } finally {
      for (const id of uploads) {
        try {
          this.attachments.cancel(client, projectId, id)
        } catch {
          // 目标已接收的附件随会话保留。
        }
      }
    }
  }

  /** 转交已排队内容，目标确认前原条目仍保留，重试使用同一提交标识。
   * @param record 原会话及所选接入。
   * @param origin 保存原条目的接入。
   * @param target 需要接管条目的接入。
   * @param queued 点击或选择模型时读取的队列条目。
   * @param execution 目标模型、推理档位和 Fast 配置。
   * @param holdForSteer 等待立即引导当前任务，避免在轮次结束时自动另起任务。
   */
  private async transferQueuedExecution(
    record: WorkspaceConversation,
    origin: WorkspaceBinding,
    target: WorkspaceBinding,
    queued: RemoteQueuedPrompt,
    execution: RemoteExecution,
    holdForSteer = false,
  ) {
    const id = workspaceId(
      'queue-execution',
      JSON.stringify([origin.key, queued.id, target.key]),
    )
    const reserve = {
      id: queued.id,
      expectedText: queued.text,
      target: target.key,
    }
    const uploads: string[] = []
    const client = this.client(target.key)

    if (queued.executionTarget && queued.executionTarget !== target.key) {
      const previous = record.bindings.find(
        (binding) => binding.key === queued.executionTarget,
      )

      if (!previous) {
        throw new Error('上次切换的目标会话不可用，引导仍保留')
      }

      if (!this.loadedBindings.has(previous.key)) {
        await this.restore(record, previous, {})
      }

      const previousId = workspaceId(
        'queue-execution',
        JSON.stringify([origin.key, queued.id, previous.key]),
      )
      const received = (await this.call(previous, 'promptQueue.read', {
        id: previousId,
      })) as RemotePromptQueue

      this.rememberQueue(previous, received)

      if (
        received.acceptedId === previousId ||
        received.acceptedIds.includes(previousId)
      ) {
        const queue = await this.call(origin, 'promptQueue.executionTransfer', {
          ...reserve,
          target: previous.key,
          finish: true,
        })

        this.rememberQueue(origin, queue)

        throw new Error('上次切换已确认，请从当前队列继续操作')
      }
    }

    const entry = (await this.call(
      origin,
      'promptQueue.executionTransfer',
      reserve,
    )) as AgentQueuedPrompt

    if (!target.hydrated || !this.loadedBindings.has(target.key)) {
      await this.restore(record, target, {})
    }

    if (!this.loadedBindings.has(target.key)) {
      throw new Error('目标会话当前只读，待发送内容已保留')
    }

    const current = (await this.call(target, 'promptQueue.read', {
      id,
    })) as RemotePromptQueue

    this.rememberQueue(target, current)

    try {
      if (current.acceptedId !== id && !current.acceptedIds.includes(id)) {
        const attachments = this.translate(record, origin, {
          attachments: entry.attachments,
        }) as { attachments: RemoteAttachment[] }

        const attachmentSources = await this.copyAttachments(
          record.projectId,
          record.projectId,
          attachments.attachments,
          client,
          uploads,
        )

        const copied = await this.transfer(
          record,
          target,
          { attachmentIds: uploads },
          client,
          attachmentSources,
        )
        const citations =
          record.queuedKnowledgeCitations?.[
            JSON.stringify([origin.key, queued.id])
          ]

        this.attachments.retain(copied.files)

        if (citations) {
          record.queuedKnowledgeCitations![JSON.stringify([target.key, id])] =
            citations

          this.save(record)
        }

        const queue = (await this.call(target, 'promptQueue.enqueue', {
          ...entry,
          model: execution.model,
          effort: execution.effort,
          fast: execution.fast,
          id,
          settings: this.settings(
            { settings: entry.settings },
            target,
            record.id,
            false,
          ),
          attachmentIds: copied.ids,
          holdForSteer,
        })) as RemotePromptQueue

        if (queue.acceptedId !== id && !queue.acceptedIds.includes(id)) {
          throw new Error('新模型尚未确认接收，待发送内容已保留')
        }

        this.rememberQueue(target, queue)
      }

      const queue = await this.call(origin, 'promptQueue.executionTransfer', {
        ...reserve,
        finish: true,
      })

      this.rememberQueue(origin, queue)

      return id
    } finally {
      for (const upload of uploads) {
        try {
          this.attachments.cancel(client, record.projectId, upload)
        } catch {
          // 目标队列已接管的附件随历史保留。
        }
      }
    }
  }

  /** 依次转交额度不足的队列，其他需要人工确认的失败留在原会话。
   * @param record 引导所属会话。
   * @param origin 保存原引导的接入。
   * @param target 当前选择的接入。
   * @param pending 已确认可尝试的队首及其后续引导。
   * @param execution 已验证的新执行配置。
   */
  private async transferExecutionQueue(
    record: WorkspaceConversation,
    origin: WorkspaceBinding,
    target: WorkspaceBinding,
    pending: RemoteQueuedPrompt[],
    execution: RemoteExecution,
  ) {
    for (const [index, entry] of pending.entries()) {
      if (
        entry.kind === 'compact' ||
        (index &&
          entry.status !== 'pending' &&
          !entry.executionTarget &&
          !isModelLimit(entry.error))
      ) {
        return
      }

      await this.transferQueuedExecution(
        record,
        origin,
        target,
        entry,
        execution,
      )
    }
  }

  /** 将一条待发送消息转给同项目的新会话，重复请求复用同一个目标。
   * @param source 原会话。
   * @param payload 待发送条目、上传附件及模型设置。
   * @param client 当前已认证的客户端。
   * @param id 已验证的待发送条目标识。
   */
  private async sendQueuedInNewThread(
    source: WorkspaceConversation,
    payload: Payload,
    client: AgentClient,
    id: string,
  ) {
    if (
      id.length > 128 ||
      typeof payload.text !== 'string' ||
      payload.text.length > 50000
    ) {
      throw new Error('待发送内容无效')
    }

    const projectId = source.projectId
    const threadId = workspaceId(
      'queued-prompt',
      JSON.stringify([projectId, source.id, id]),
    )
    const binding = this.queueBinding(source, id)
    const nativeQueue = binding && this.queues.get(binding.key)

    if (
      nativeQueue?.entries.some(
        (entry) => entry.id === id && entry.kind === 'compact',
      )
    ) {
      throw new Error('压缩上下文只能在原会话执行')
    }

    const remote =
      payload.remote === true || nativeQueue?.acceptedIds.includes(id)
    const existing = this.history.conversations.get(threadId)
    const execution = existing?.execution ?? source.execution
    const provider = execution.provider

    if (!this.providers().includes(provider)) {
      throw new Error('原消息使用的模型接入已不可用')
    }

    const targetClient: AgentClient = {
      ...client,
      threads: new Set([threadId]),
    }
    const request = (action: string, data: Payload) =>
      this.handle(
        provider,
        action,
        { ...data, projectId, threadId },
        targetClient,
      )
    const submissionId = workspaceId('queued-prompt-submission', threadId)
    const targetQueue = existing?.bindings.length
      ? object(await request('promptQueue.read', { id: submissionId }))
      : {}
    const accepted =
      targetQueue.acceptedId === submissionId ||
      (targetQueue.acceptedIds as string[] | undefined)?.includes(submissionId)
    const knowledgeScope =
      accepted || payload.knowledgeScope === undefined
        ? source.knowledgeScope
        : this.knowledge?.conversationScope(payload.knowledgeScope)
    let entry = payload

    if (remote && binding) {
      if (!accepted) {
        const result = object(
          await this.call(binding, 'promptQueue.take', {
            id,
            expectedText: payload.text,
            mode: 'reserve',
          }),
        )

        this.rememberQueue(binding, result.queue)

        entry = object(this.translate(source, binding, result.entry))
      }
    } else if (remote && !accepted) {
      throw new Error('电脑队列暂时不可用，请刷新原会话后重试')
    }

    const files =
      !accepted && remote && Array.isArray(entry.attachments)
        ? (entry.attachments as RemoteAttachment[])
        : []
    const uploads: string[] = []

    try {
      await this.copyAttachments(
        projectId,
        projectId,
        files,
        targetClient,
        uploads,
      )

      if (!accepted) {
        const localFiles = this.attachments.resolve(
          remote ? targetClient : client,
          projectId,
          remote ? uploads : payload.attachmentIds,
        )

        if (!payload.text.trim() && !localFiles.length) {
          throw new Error('请填写消息或添加附件')
        }

        if (!remote) {
          this.holdRetainedAttachments(targetClient)
        }

        try {
          if (!existing) {
            this.history.create(
              projectId,
              execution,
              {
                id: threadId,
                name: '新会话',
                permissionMode: source.permissionMode,
              },
              knowledgeScope,
            )
          }

          const queue = object(
            await request('promptQueue.enqueue', {
              id: submissionId,
              text: entry.text,
              model: execution.model,
              effort: execution.effort,
              fast: execution.fast,
              settings: payload.settings,
              ...(payload.knowledgeScope !== undefined && { knowledgeScope }),
              ...(payload.presentationVersion === mixedAnswerVersion && {
                presentationVersion: mixedAnswerVersion,
              }),
              ...(payload.conciseAnswer === true && { conciseAnswer: true }),
              attachmentIds: localFiles.map(({ id }) => id),
            }),
          )

          if (
            queue.acceptedId !== submissionId &&
            !(queue.acceptedIds as string[] | undefined)?.includes(submissionId)
          ) {
            throw new Error('新会话未确认接收，请用同一入口重试')
          }
        } finally {
          this.heldAttachmentClients.delete(targetClient)
        }
      }

      let queue: RemotePromptQueue | undefined

      if (remote && binding) {
        const result = object(
          await this.call(binding, 'promptQueue.take', {
            id,
            expectedText: payload.text,
            mode: 'finish',
          }),
        )

        this.rememberQueue(binding, result.queue)

        queue = this.queueSnapshot(source)
      }

      this.emit('projects.changed', {})

      return { threadId, ...(queue && { queue }) }
    } finally {
      for (const id of uploads) {
        try {
          this.attachments.cancel(targetClient, projectId, id)
        } catch {
          // 已被新会话接管的附件随历史保留。
        }
      }
    }
  }

  /** 生成图片并将附件随助手答复写入同一会话。
   * @param record 已验证的当前会话。
   * @param payload 图片命令及附件标识。
   */
  private async generateImageTurn(
    record: WorkspaceConversation,
    payload: Payload,
  ) {
    this.idle(record)

    if (!this.generateImages) {
      throw new Error('当前电脑代理无法使用图片生成')
    }
    const text = typeof payload.text === 'string' ? payload.text.trim() : ''
    const input = text.replace(imagePromptCommand, '').trim()
    const countPrefix = new RegExp('^(\\d+)(?:\\s+|$)').exec(input)
    const count = countPrefix ? Number(countPrefix[1]) : 1
    const prompt = countPrefix
      ? input.slice(countPrefix[0].length).trim()
      : input

    if (
      !imagePromptCommand.test(text) ||
      !prompt ||
      prompt.length > 8000 ||
      count < 1 ||
      count > attachmentLimits.count
    ) {
      throw new Error('请输入 /生图 图片描述，或 /生图 2 图片描述，张数为 1–8')
    }

    if (Array.isArray(payload.attachmentIds) && payload.attachmentIds.length) {
      throw new Error('文生图仅接收文字描述，请移除本次附件')
    }
    const startedAt = Date.now()
    const images = await this.generateImages(prompt, count)
    const files: RemoteAttachment[] = []
    const id = 'image-' + randomUUID()
    const previousUpdatedAt = record.updatedAt
    const turn: RemoteTurn = {
      id,
      status: 'completed',
      startedAt,
      completedAt: Date.now(),
      items: [
        { id: id + '-user', type: 'userMessage', text },
        {
          id: id + '-reply',
          type: 'agentMessage',
          text: '已生成 ' + images.length + ' 张图片',
        },
      ],
    }

    try {
      images.forEach((bytes, index) =>
        files.push(
          this.attachments.generatedImage(record.projectId, bytes, index + 1),
        ),
      )

      turn.items[1] = presentGeneratedImages(turn.items[1], files)

      record.turns.push(turn)

      record.updatedAt = Math.floor(Date.now() / 1000)

      this.save(record)
    } catch (error) {
      record.turns = record.turns.filter((entry) => entry.id !== id)

      record.updatedAt = previousUpdatedAt

      this.attachments.discard(
        record.projectId,
        files.map((file) => file.id),
      )

      throw error
    }

    this.emit('turn.completed', { threadId: record.id, turn }, record.id)

    return turn
  }

  /** 接收原生事件，持久化统一历史并仅按逻辑会话广播。
   * @param provider 事件来源接入。
   * @param action 规范化事件名。
   * @param value 原生事件数据。
   */
  event(provider: CliProvider, action: string, value: unknown) {
    if (action === 'device.offline') {
      for (const record of this.history.conversations.values()) {
        for (const binding of record.bindings) {
          if (binding.provider === provider) {
            this.loadedBindings.delete(binding.key)
          }
        }

        if (record.running && record.bindings.at(-1)?.provider === provider) {
          this.emit('thread.runtimeOffline', { threadId: record.id }, record.id)
        }
      }
    }

    const native = object(value)
    const record =
      typeof native.threadId === 'string'
        ? this.history.find(provider, native.threadId)
        : undefined

    if (!record) {
      return false
    }

    if (action === 'soul.activity') {
      this.emit(action, { ...native, threadId: record.id }, record.id)

      return true
    }
    const binding = record.bindings.find(
      (entry) =>
        entry.provider === provider && entry.threadId === native.threadId,
    )!

    if (binding !== record.bindings.at(-1) && action === 'thread.status') {
      return true
    }

    const previousQueueSource = this.queueBinding(record)
    const hadEntries = Boolean(this.queues.get(binding.key)?.entries.length)

    if (action === 'promptQueue.updated') {
      this.rememberQueue(binding, native)
    }

    if (
      ['promptQueue.updated', 'promptQueue.changed'].includes(action) &&
      binding !== this.queueBinding(record) &&
      binding !== previousQueueSource &&
      !hadEntries &&
      !this.queues.get(binding.key)?.entries.length
    ) {
      return true
    }

    if (
      action === 'turn.started' ||
      (action === 'thread.status' && native.running === true)
    ) {
      this.liveBindings.add(binding.key)
    } else if (
      action === 'turn.completed' ||
      (action === 'thread.status' && native.running === false)
    ) {
      this.liveBindings.delete(binding.key)
    }

    let payload: Payload

    try {
      payload = this.translate(
        record,
        binding,
        native,
        '',
        action === 'turn.completed',
      ) as Payload
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : '统一历史保存失败'

      this.failures.set(record.id, message)

      this.emit('workspace.error', { threadId: record.id, message }, record.id)

      return true
    }

    if (action.startsWith('turn.')) {
      this.eventRevisions.set(
        binding.key,
        (this.eventRevisions.get(binding.key) || 0) + 1,
      )
    }
    const turn = record.turns.find((entry) => entry.id === payload.turnId)

    if (
      (action === 'turn.started' || action === 'turn.completed') &&
      payload.turn
    ) {
      const incomingTurn = payload.turn as RemoteTurn

      if (action === 'turn.started') {
        incomingTurn.execution = this.queuedExecutions.get(binding.key) || {
          ...record.execution,
          provider,
        }

        this.queuedExecutions.delete(binding.key)

        const knowledge =
          this.startingCitations.get(binding.key) ??
          this.queuedCitations.get(binding.key)

        if (knowledge) {
          incomingTurn.knowledgeCitations = [
            ...knowledge,
            ...(incomingTurn.knowledgeCitations ?? []),
          ]
        }

        this.startingCitations.delete(binding.key)

        this.queuedCitations.delete(binding.key)
      }

      mergeTurn(record, incomingTurn)
      const changed = record.turns.find(
        (entry) => entry.id === incomingTurn.id,
      )!

      if (action === 'turn.completed') {
        changed.items = presentConversationTurn(changed).items
      }

      payload.turn = changed

      record.running = record.turns.some((entry) =>
        ['starting', 'inProgress'].includes(entry.status),
      )

      if (!record.running && binding.provider !== record.execution.provider) {
        record.readOnly = Boolean(record.archived)
      }
    } else if (action === 'turn.knowledgeCitations') {
      if (!turn || !Array.isArray(payload.citations)) {
        return true
      }
      const knowledge =
        this.startingCitations.get(binding.key) ??
        this.queuedCitations.get(binding.key) ??
        []

      this.startingCitations.delete(binding.key)

      this.queuedCitations.delete(binding.key)

      mergeTurn(record, {
        ...turn,
        knowledgeCitations: [...knowledge, ...payload.citations],
      })

      payload.citations = turn.knowledgeCitations
    } else if (action === 'turn.item' && payload.item && turn) {
      const item = payload.item as RemoteItem
      const index = turn.items.findIndex((entry) => entry.id === item.id)

      if (index >= 0) {
        turn.items[index] = item
      } else {
        turn.items.push(item)
      }
    } else if (
      action === 'turn.delta' &&
      turn &&
      typeof payload.itemId === 'string'
    ) {
      let item = turn.items.find((entry) => entry.id === payload.itemId)

      if (!item) {
        item = {
          id: payload.itemId,
          type:
            typeof payload.type === 'string' ? payload.type : 'agentMessage',
          text: '',
        }

        turn.items.push(item)
      }

      item.text += typeof payload.delta === 'string' ? payload.delta : ''
    } else if (
      action === 'thread.context' &&
      binding === record.bindings.at(-1)
    ) {
      record.context = payload.context as RemoteConversation['context']
    } else if (action === 'promptQueue.updated') {
      const sending = this.queues
        .get(binding.key)
        ?.entries.find(
          (entry) => entry.kind !== 'compact' && entry.status === 'sending',
        )

      if (sending) {
        this.queuedExecutions.set(binding.key, {
          provider,
          model: typeof sending.model === 'string' ? sending.model : undefined,
          effort:
            typeof sending.effort === 'string' ? sending.effort : undefined,
          fast: sending.fast === true,
        })

        this.queuedCitations.set(
          binding.key,
          record.queuedKnowledgeCitations?.[
            JSON.stringify([binding.key, sending.id])
          ] ?? [],
        )
      }

      if (record.queuedKnowledgeCitations) {
        const pending = new Set(
          this.queues
            .get(binding.key)!
            .entries.map(({ id }) => JSON.stringify([binding.key, id])),
        )
        const prefix = JSON.stringify([binding.key]).slice(0, -1) + ','

        for (const id of Object.keys(record.queuedKnowledgeCitations)) {
          if (id.startsWith(prefix) && !pending.has(id)) {
            delete record.queuedKnowledgeCitations[id]
          }
        }
      }

      payload = this.queueSnapshot(record) as unknown as Payload
    } else if (action === 'promptQueue.changed') {
      payload.ids = record.bindings.flatMap(
        (source) =>
          this.queues.get(source.key)?.entries.map((entry) => entry.id) || [],
      )
    } else if (
      action === 'thread.status' &&
      binding === record.bindings.at(-1)
    ) {
      record.running = payload.running === true

      payload.projectId = record.projectId

      if (payload.status === 'completed') {
        payload.title = this.history.displayName(record).slice(0, 220)
      }

      if (record.projectId === assistantWorkProject.id) {
        payload.thread = this.history.public(record, false)
      }
    } else if (action === 'thread.renamed' && record.name === '新会话') {
      record.name = String(payload.name)
    } else if (
      action === 'thread.renamed' ||
      action === 'thread.archived' ||
      action === 'thread.permission'
    ) {
      return true
    }

    record.updatedAt = Math.max(record.updatedAt, Date.now() / 1000)

    if (action === 'turn.completed' || action === 'turn.knowledgeCitations') {
      try {
        this.save(record)
      } catch (cause) {
        const message =
          cause instanceof Error ? cause.message : '统一历史保存失败'

        this.failures.set(record.id, message)

        this.emit(
          'workspace.error',
          { threadId: record.id, message },
          record.id,
        )
      }
    } else {
      this.scheduleSave(record)
    }

    if (!record.running) {
      this.progressUpdates.delete(record.id)

      clearTimeout(this.progressTimers.get(record.id))

      this.progressTimers.delete(record.id)
    } else if (
      action === 'turn.item' ||
      action === 'turn.delta' ||
      action === 'turn.started'
    ) {
      const elapsed =
        Date.now() - (this.progressUpdates.get(record.id)?.updatedAt ?? 0)

      if (action !== 'turn.delta' || elapsed >= 500) {
        this.emitConversationProgress(record)
      } else if (!this.progressTimers.has(record.id)) {
        this.progressTimers.set(
          record.id,
          setTimeout(
            () => this.emitConversationProgress(record),
            500 - elapsed,
          ),
        )
      }
    }

    this.emit(
      action,
      payload,
      ['thread.renamed', 'thread.status', 'promptQueue.changed'].includes(
        action,
      )
        ? undefined
        : record.id,
    )

    return true
  }

  /** 生成会话列表需要的短进展，不传输整轮记录。
   * @param record 正在运行的统一会话。
   * @param updatedAt 进展的毫秒时间戳。
   */
  private conversationProgress(
    record: WorkspaceConversation,
    updatedAt: number,
  ): RemoteConversationProgress {
    return {
      threadId: record.id,
      projectId: record.projectId,
      title: this.history.displayName(record).slice(0, 220),
      text: conversationProgress(record),
      updatedAt,
    }
  }

  /** 合并连续片段，并在停更时送达最后一条进展。
   * @param record 正在运行的统一会话。
   */
  private emitConversationProgress(record: WorkspaceConversation) {
    clearTimeout(this.progressTimers.get(record.id))

    this.progressTimers.delete(record.id)

    if (!record.running || record.archived) {
      return
    }
    const previous = this.progressUpdates.get(record.id)
    const progress = this.conversationProgress(record, Date.now())

    if (
      !previous ||
      progress.text !== previous.text ||
      progress.title !== previous.title
    ) {
      this.progressUpdates.set(record.id, progress)

      this.emit('thread.progress', progress)
    }
  }

  /** 保存未写入的流式状态并释放内部上传资源。 */
  close() {
    for (const timer of this.progressTimers.values()) {
      clearTimeout(timer)
    }

    this.progressTimers.clear()

    for (const id of [...this.dirty.keys()]) {
      try {
        this.save(this.history.conversations.get(id)!)
      } catch (cause) {
        clearTimeout(this.dirty.get(id))

        console.error(
          '统一会话保存失败：',
          cause instanceof Error ? cause.message : '无法写入历史',
        )
      }
    }

    for (const client of this.clients.values()) {
      client.socket.emit('close')
    }

    this.attachments.close()
  }

  /** 修改或删除 API 配置前确保统一历史已经完整保存且没有调度中的操作。
   * @param provider 即将修改的接入。
   * @param operation 保存配置不销毁历史，删除前必须完成历史与附件快照。
   */
  async prepareProviderChange(
    provider: CliProvider,
    operation: 'save' | 'remove' = 'remove',
  ) {
    for (const record of this.history.conversations.values()) {
      const bindings = record.bindings.filter(
        (binding) => binding.provider === provider,
      )

      if (!bindings.length && record.execution.provider !== provider) {
        continue
      }

      if (this.locks.has(record.id)) {
        throw new Error('该接入的会话正在处理，请稍后重试')
      }

      this.idle(record)

      if (operation === 'remove') {
        for (const binding of bindings) {
          if (!binding.hydrated) {
            await this.restore(record, binding, {})
          }
        }
      }
    }

    if (operation === 'save') {
      return
    }

    for (const [id, source] of this.history.resourcesFor(provider)) {
      const key = 'resource-' + provider
      const client = this.client(key)
      const read = (offset: number) =>
        this.execute(
          provider,
          key,
          'attachment.read',
          { projectId: source.nativeProjectId, id: source.nativeId, offset },
          client,
        )
      let chunk = object(await read(0))
      const size = Number(chunk.size)
      const uploaded = this.attachments.begin(client, source.projectId, chunk)
      let offset = 0

      try {
        while (offset < size) {
          const data = String(chunk.data)
          const bytes = Buffer.from(data, 'base64').length

          if (
            !bytes ||
            chunk.offset !== offset + bytes ||
            offset + bytes > size
          ) {
            throw new Error('历史附件读取不完整，接入配置已保留')
          }

          this.attachments.chunk(client, source.projectId, {
            id: uploaded.id,
            offset,
            data,
          })

          offset += bytes

          if (offset < size) {
            chunk = object(await read(offset))
          }
        }

        this.attachments.finish(client, source.projectId, uploaded.id)

        this.history.cacheResource(id, uploaded.id)

        this.attachments.retain(
          this.attachments.resolve(client, source.projectId, [uploaded.id]),
        )
      } catch (cause) {
        this.attachments.cancel(client, source.projectId, uploaded.id)

        throw cause
      }
    }
  }

  /** 删除接入后保留历史与来源，下一轮恢复内置执行入口。
   * @param provider 已移除接入。
   * @param fallback 仍可选择的内置入口。
   */
  removedProvider(provider: CliProvider, fallback: CliProvider) {
    for (const record of this.history.conversations.values()) {
      if (record.execution.provider === provider) {
        record.execution = { provider: fallback }

        record.executionRevision++

        record.readOnly = Boolean(record.archived)

        delete record.executionError

        record.context = null

        this.save(record)

        this.emit(
          'thread.execution',
          {
            threadId: record.id,
            execution: record.execution,
            executionRevision: record.executionRevision,
            readOnly: record.readOnly,
          },
          record.id,
        )
      }
    }
  }
}
