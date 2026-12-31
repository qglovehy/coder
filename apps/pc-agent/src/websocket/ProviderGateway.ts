import {
  assistantAttachmentScope,
  knowledgeNoteAttachmentScope,
} from '@coder/protocol/attachments'
import { prepareKnowledgeNoteImages } from '../services/KnowledgeNoteImages'
import { knowledgeStorageFullMessage } from '../services/KnowledgeOriginals'
import { knowledgeFileWriteBlocked } from '../services/KnowledgeStorage'
import { DeviceAdministration } from '../services/DeviceAdministration'
import type {
  RemoteBattery,
  RemoteMessage,
  RemoteCliAuthentication,
  RemoteModel,
  RemoteExecution,
  RemoteModelCatalogEntry,
} from '@coder/protocol/remote'
import { AgentGateway, type AgentClient } from './AgentGateway'
import { RemoteCliConnection } from './RemoteCliConnection'
import { CliUpdates } from '../services/CliUpdates'
import type { CliUpdateStatus } from '@coder/protocol/cliUpdates'
import type { CliStartup } from '../services/CliStartup'
import type { CliRunningStatus } from '@coder/protocol/cliStartup'
import { ResourceMonitor } from '../services/ResourceMonitor'
import { DesktopPet } from '../desktopPet/DesktopPet'
import { hasDesktopPetArtwork } from '../desktopPet/launcher'
import { saveDesktopPetSample } from '../desktopPet/sample'
import {
  defaultDesktopPet,
  type DesktopPetPendingConversation,
} from '@coder/protocol/desktopPet'
import { SpeechConfiguration } from '../services/SpeechConfiguration'
import type { RelayConfiguration } from '../services/RelayConfiguration'
import { MailConfiguration } from '../services/MailConfiguration'
import { ApiConnections } from '../api/ApiConnections'
import { createHash } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import { AssistantTeam } from '../services/AssistantTeam'
import { PersonalAssistant } from '../services/PersonalAssistant'
import {
  assistantHistoryCapability,
  assistantKnowledgeCaptureEditCapability,
  assistantKnowledgeThreadPrefix,
  assistantKnowledgeTurnCapability,
  type AssistantRequest,
} from '@coder/protocol/assistant'
import {
  workspaceModelCapability,
  automaticWorkspaceCapability,
  projectWorkspaceCapability,
  newProjectTaskCapability,
  threadUsageCapability,
  workspaceQueriesCapability,
  workspacePermissionsCapability,
  workspaceDirectoriesCapability,
  workspaceProjectRenameCapability,
  workspaceKnowledgeCaptureCapability,
  workspaceProjectRemoveCapability,
  workspaceManagementCapability,
} from '../../../../packages/feature-catalog/src/workspace'
import { KnowledgeModels } from '../services/KnowledgeModels'
import { formatRichText } from '../services/RichTextFormat'
import { startRichTextImageTask } from '../services/RichTextImageTasks'
import {
  isRichTextImageTarget,
  richTextFormatAction,
  richTextImageCountLimit,
  richTextImageEditAction,
  richTextImagePromptLimit,
  richTextModelsAction,
} from '@coder/protocol/richText'
import { PersonalKnowledge } from '../services/PersonalKnowledge'
import { turnKnowledgeScopeCapability } from '@coder/protocol/personalKnowledge'
import { localEmbedding } from '../services/LocalEmbedding'
import { PromptLibrary } from '../services/PromptLibrary'
import { SkillManagement } from '../services/SkillManagement'
import { AssistantSkills } from '../services/AssistantSkills'
import {
  discardStorageStage,
  prepareStorageBackupDeletion,
  prepareStorageMigration,
  recordStorageMigrationCancelled,
  recordStorageMigrationFailure,
  stageStorageMigration,
  storageStatus,
  type StorageBackupDeletionPlan,
  type StorageMigrationPlan,
  type StorageMigrationProgress,
} from '../services/storageMigration.mjs'
import {
  isApiProvider,
  isCodexProvider,
  isDownloadableCli,
  isImageModel,
  type BuiltinCliProvider,
} from '@coder/protocol/apiConnections'
import { automaticProvider } from '../../../../packages/feature-catalog/src/automation'
import { isDirectWorkspaceTask } from '../../../../packages/feature-catalog/src/workspace'
import type { CliProvider } from '@coder/protocol/apiConnections'
import type { ProjectRegistry } from '../project/ProjectRegistry'
import { UnifiedWorkspace } from '../services/UnifiedWorkspace'
import { TaskSchedules } from '../services/TaskSchedules'
import { taskSchedulesCapability } from '@coder/protocol/taskSchedule'
import { dirname, join } from 'node:path'
import { EventEmitter } from 'node:events'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import { WebSocket } from 'ws'
import { WorkspacePlugins } from '../../../../packages/plugin-harness/src/WorkspacePlugins'

export type { CliProvider } from '@coder/protocol/apiConnections'
type Handler = (message: RemoteMessage, client: AgentClient) => Promise<unknown>
const localDeviceActions = new Set([
  'settings.status',
  'settings.openConfiguration',
  'device.battery',
  'device.temperature',
  'directory.list',
  'directory.create',
  'webpage.read',
])

interface ClientState {
  provider: CliProvider
  revision: number
  switching: boolean
  switchingFinished?: Promise<void>
  closed: boolean
  remotes: Map<CliProvider, RemoteCliConnection>
  modelCatalog?: Promise<RemoteModelCatalogEntry[]>
  events?: (event: RemoteMessage) => void
}

/** 清理 CLI 返回的状态、事件和错误中的密钥，不影响原协议结构。
 * @param value CLI 返回的 JSON 数据。
 * @param apiKey 当前接入的私有密钥；内置 CLI 使用空串。
 */
function safeCliPayload<T>(value: T, apiKey: string): T {
  if (!apiKey || value === undefined) {
    return value
  }

  return JSON.parse(
    JSON.stringify(value, (_key, field) =>
      typeof field === 'string'
        ? field.replaceAll(apiKey, '[密钥已隐藏]')
        : field,
    ),
  )
}

/** 一个认证过的手机连接内分流三个 CLI，并隔离订阅与事件。 */
export class ProviderGateway extends AgentGateway {
  private promptLibrary = new PromptLibrary()
  private skills = new SkillManagement()
  private assistant?: PersonalAssistant
  private assistantTeam?: AssistantTeam
  private knowledge?: PersonalKnowledge
  private knowledgeModels?: KnowledgeModels
  private sessions = new Map<AgentClient, ClientState>()
  private stopped = false
  private configuredProviders: CliProvider[]
  private cliUpdates = new CliUpdates()
  private restarting = false
  private storageMove?: StorageMigrationProgress
  private storageMoveAbort?: AbortController
  private checkingStorageMove = false
  private deletingStorageBackup: true | string | undefined
  private resources = new ResourceMonitor()
  private desktopPet?: DesktopPet
  private administration = new DeviceAdministration()
  private speechRequests = new WeakMap<AgentClient, number>()
  private workspace?: UnifiedWorkspace
  private taskSchedules?: TaskSchedules
  private plugins?: WorkspacePlugins
  private workspaceStates = new Map<string, ClientState>()
  private cliChange?: { provider: BuiltinCliProvider; stopping: boolean }
  private cliRequests = new Map<CliProvider, number>()
  private codexLoginOwner?: 'codex' | 'codex2' | 'codex3'

  private codexLoginRequest?: {
    provider: CliProvider
    pending: Promise<unknown>
  }

  /** 在支持原生窗口的主代理上恢复桌宠配置。 */
  startDesktopPet() {
    this.desktopPet?.start(() => this.resources.read())
  }

  /** 将电脑电量采样交给原生桌宠。
   * @param snapshot 当前主机电量。
   */
  updateDesktopPetBattery(snapshot: RemoteBattery) {
    this.desktopPet?.observeBattery(snapshot)
  }

  /** 完成代理启动后，按保存的开关启动资源诊断。 */
  startResourceMonitor() {
    try {
      this.resources.start()
    } catch (error) {
      console.warn('资源监控未启动：', error)
    }
  }

  /** Map waiting native sessions to unique, active workspace conversations. */
  private *pendingDesktopPetRecords() {
    if (!this.desktopPet || !this.workspace) {
      return
    }

    const history = this.workspace.history
    const seen = new Set<string>()

    for (const {
      provider,
      threadId,
    } of this.desktopPet.activity.pendingThreads()) {
      const record = history.find(provider, threadId)

      if (record && !record.archived && !seen.has(record.id)) {
        seen.add(record.id)

        yield record
      }
    }
  }

  /** 在主入口启用统一工作区；内部 CLI 代理继续使用原生会话协议。
   * @param registry 主入口的项目白名单。
   * @param directory 统一历史的私有存储位置。
   * @param local 原生本地运行时处理器。
   * @param openWorkbench 在电脑桌面打开桌宠菜单对应的工作台入口。
   */
  enableWorkspace(
    registry: ProjectRegistry,
    directory: string,
    local: Handler,
    openWorkbench?: ConstructorParameters<typeof DesktopPet>[2],
  ) {
    if (
      (process.platform === 'win32' || process.platform === 'darwin') &&
      hasDesktopPetArtwork()
    ) {
      try {
        this.desktopPet = new DesktopPet(
          dirname(directory),
          undefined,
          openWorkbench,
          () => [...this.pendingDesktopPetRecords()].length,
          (settings) => super.broadcast('device.desktopPetChanged', settings),
        )
      } catch (cause) {
        console.warn('桌面宠物初始化失败', cause)
      }
    }

    this.workspace = new UnifiedWorkspace(
      registry,
      directory,
      () => this.providers,
      async (provider, key, action, payload, client) => {
        if (action === 'thread.resourceProcess') {
          return provider === this.localProvider
            ? local({ version: 1, type: 'request', action, payload }, client)
            : (this.workspaceStates
                .get(key)
                ?.remotes.get(provider)
                ?.request(action, payload, 2000) ?? null)
        }

        if (
          key.startsWith('catalog-') &&
          provider !== this.localProvider &&
          !isApiProvider(provider)
        ) {
          const reason = await this.unavailable(provider, false)

          if (reason) {
            throw new Error(reason)
          }
        }

        let state = this.workspaceStates.get(key)

        if (!state) {
          state = {
            provider,
            revision: 0,
            switching: false,
            closed: false,
            remotes: new Map(),
            events: (event) => {
              this.desktopPet?.activity.observe(
                provider,
                event.action,
                event.payload,
              )

              if (
                !this.workspace?.event(provider, event.action, event.payload) &&
                event.action === 'device.offline'
              ) {
                super.broadcast('workspace.sourceOffline', {
                  provider,
                  ...(event.payload as object),
                })
              }
            },
          }

          this.workspaceStates.set(key, state)
        }

        return this.dispatch(
          provider,
          { version: 1, type: 'request', action, payload },
          client,
          state,
          local,
          !key.startsWith('catalog-'),
        )
      },
      (action, payload, threadId) => {
        this.assistantTeam?.event(action, payload, threadId)

        if (action === 'thread.execution' && threadId) {
          const provider = (payload as { execution: { provider: CliProvider } })
            .execution.provider

          for (const [client, state] of this.sessions) {
            if (client.threads.has(threadId) && state.provider !== provider) {
              state.provider = provider

              state.revision++
            }
          }
        }

        super.broadcast(action, payload, threadId)
      },
      this.cliStartup && ((provider) => !this.dormant(provider)),
      this.knowledge,
      this.api && ((prompt, count) => this.api!.generateImages(prompt, count)),
      () => this.skills.sharedCatalog(),
      () => this.promptLibrary.agents().library,
    )

    try {
      const workspace = this.workspace

      this.taskSchedules = new TaskSchedules(
        join(directory, 'task-schedules.json'),
        {
          start: (task, run) =>
            workspace.startScheduledTask(task.execution, {
              id: run.id,
              name: task.name,
              text: task.text,
              attachments: task.attachments,
            }),
          ready: (execution) => workspace.requireScheduledTaskAccess(execution),
          status: (threadId) => workspace.scheduledTaskStatus(threadId),
          changed: () => super.broadcast('taskSchedules.changed', {}),
        },
        workspace.attachments,
      )
    } catch {
      console.warn('定时任务模块未启动，请检查 task-schedules.json')
    }

    this.enablePlugins(join(dirname(directory), 'plugins'))

    if (this.knowledgeModels) {
      try {
        this.assistant?.close()

        // 连接口令可能在启动时随机生成，不能用作持久化身份。
        const { username, homedir } = userInfo()
        const owner = createHash('sha256')
          .update(JSON.stringify([hostname(), username, homedir]))
          .digest('hex')

        const writable = () =>
          !this.storageMove &&
          !this.checkingStorageMove &&
          !this.deletingStorageBackup

        this.assistantTeam = new AssistantTeam(
          this.workspace,
          this.promptLibrary,
          (value) => super.broadcast('settings.agentsChanged', value),
          writable,
          () => this.knowledgeModels?.alternatives() ?? [],
          this.knowledge,
          (model, input, signal) =>
            this.knowledgeModels!.reviewAssistant(model, input, signal),
          new AssistantSkills(this.skills, writable, () =>
            this.publishSkillsChanged(),
          ),
          (model, input, signal) =>
            this.knowledgeModels!.checkAssistantDirection(model, input, signal),
          (projectPath, taskId, run, signal) => {
            if (!this.plugins) {
              throw new Error('工具服务暂不可用')
            }

            signal.throwIfAborted()

            return this.plugins.acceptTestedTool(
              projectPath,
              taskId,
              run,
              signal,
            )
          },
          (taskId, signal) => {
            if (!this.plugins) {
              throw new Error('工具服务暂不可用')
            }

            return this.plugins.useTestedTool(taskId, signal)
          },
        )

        this.assistant = new PersonalAssistant(
          join(dirname(directory), 'assistant', owner + '.json'),
          this.knowledgeModels,
          () => super.broadcast('assistant.changed', {}),
          this.plugins?.harness,
          (id) => this.promptLibrary.taskInstructions(id),
          this.knowledge,
          this.assistantTeam,
          this.workspace?.attachments,
        )
      } catch {
        this.assistant = undefined

        console.warn('无法读取小R同学本机数据，请检查存储目录')
      }
    }
  }

  /** 刷新 CLI 技能缓存并通知已连接客户端。 */
  private publishSkillsChanged() {
    this.workspace?.invalidateSkills()

    super.broadcast('settings.skillsChanged', {})
  }

  /** 在独立进程中启用插件，核心只提供会话读取和排队能力。
   * @param directory 插件私有目录。
   */
  private enablePlugins(directory: string) {
    try {
      this.plugins = new WorkspacePlugins(directory, {
        conversation: (id) => this.workspace?.history.conversations.get(id),
        projects: () => this.workspace!.registry.list(true),
        startConversation: (grant, input) =>
          this.workspace!.startAutomation(grant, input),
        enqueue: (grant, input) => {
          const record = this.workspace!.history.conversations.get(
            grant.threadId,
          )!
          const client: AgentClient = {
            socket: new EventEmitter() as unknown as WebSocket,
            authenticated: true,
            alive: true,
            threads: new Set([grant.threadId]),
          }

          this.workspace!.holdRetainedAttachments(client)

          return this.workspace!.handle(
            record.execution.provider,
            'promptQueue.enqueue',
            {
              ...input,
              projectId: grant.projectId,
              threadId: grant.threadId,
              settings: grant.settings,
              attachmentIds: input.attachmentIds || [],
            },
            client,
          )
        },
        claimAttachments: (client, projectId, ids, held) =>
          this.workspace!.attachments.claim(
            client as AgentClient,
            projectId,
            ids,
            held,
          ).map(({ id, name, size, mime, kind }) => ({
            id,
            name,
            size,
            mime,
            kind,
          })),
        releaseAttachments: (projectId, ids) => {
          this.workspace!.attachments.discard(projectId, ids)
        },
        restoreAttachments: (client, projectId, ids) => {
          this.workspace!.attachments.restoreClaims(
            client as AgentClient,
            projectId,
            ids,
          )
        },
        changed: () => super.broadcast('plugins.changed', {}),
      })

      void this.plugins.harness.start().catch((error: unknown) => {
        if (!this.stopped) {
          console.error(
            '插件服务未启动：',
            error instanceof Error ? error.message : String(error),
          )
        }
      })
    } catch (error) {
      console.error(
        '插件模块不可用：',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /** 读取当前安装选择，隐藏未启用的可选入口。 */
  get providers() {
    return [
      ...this.configuredProviders,
      ...(this.api?.providers() || []),
    ].filter((provider) => {
      return (
        provider === this.localProvider ||
        !isDownloadableCli(provider) ||
        this.cliUpdates.hasProgram(provider)
      )
    })
  }

  /** 标明此连接有代理入口的工具，让下载菜单只提供可接入的工具。
   * @param states CLI 安装状态。
   */
  private cliUpdateAccess(states: CliUpdateStatus[]) {
    return states.map((state) => ({
      ...state,
      accessSupported: this.configuredProviders.includes(state.provider),
    }))
  }

  /** 创建统一入口，本地运行时与远端 CLI 使用相同业务协议。
   * @param port 手机连接的公开端口。
   * @param tokenValue 手机及内部代理共用的连接口令。
   * @param localProvider 本进程运行的 CLI。
   * @param upstreams 其他 CLI 的独立内部代理地址。
   * @param unavailable 返回尚未准备好的内部服务原因，准备好时返回空串。
   * @param restart 当前入口的代理重启操作；未提供时不声明重启能力。
   * @param speech 电脑语音配置及短时签名服务，所有 CLI 共用。
   * @param mail 所有 CLI 共用的电脑 SMTP 可视化配置。
   * @param api 自定义 Key 的配置和按需启动服务。
   * @param relay 主入口的中转自动配置服务。
   * @param cliStartup Linux 主入口的预启动设置和当前进程状态。
   */
  constructor(
    port: number,
    private tokenValue: string,
    private localProvider: CliProvider,
    private upstreams: Partial<Record<CliProvider, string>>,
    private unavailable: (
      provider: CliProvider,
      start?: boolean,
    ) => string | Promise<string> = () => '',
    private restart?: (
      migration?: StorageMigrationPlan,
      deletion?: StorageBackupDeletionPlan,
    ) => Promise<{ restarting: true }>,
    private speech = new SpeechConfiguration(),
    private mail = new MailConfiguration(),
    private api?: ApiConnections,
    private relay?: Pick<RelayConfiguration, 'save'> &
      Partial<Pick<RelayConfiguration, 'inspect'>>,
    private cliStartup?: {
      settings: CliStartup
      isDormant: (provider: CliProvider) => boolean
      isRunning: (provider: BuiltinCliProvider) => boolean
      startLocal: () => Promise<void>
      stop: (provider: BuiltinCliProvider) => Promise<void>
    },
  ) {
    super(port, tokenValue)

    if (api) {
      this.knowledgeModels = new KnowledgeModels(api.store)

      this.knowledge = new PersonalKnowledge(
        this.knowledgeModels,
        undefined,
        undefined,
        undefined,
        undefined,
        localEmbedding(),
        (id) =>
          this.promptLibrary.taskInstructions(id, { fallbackToDefault: true }),
      )

      this.knowledge.start()
    }

    this.configuredProviders = (
      [
        'codex',
        'codex2',
        'codex3',
        'grok',
        'deepseek',
        'claude',
        'gemini',
      ] as CliProvider[]
    ).filter(
      (provider) => provider === localProvider || Boolean(upstreams[provider]),
    )
  }

  /** 判断 Linux 上的接入是否还未启动，后台查询保持其休眠。
   * @param provider 当前安装或配置的接入。
   */
  private dormant(provider: CliProvider) {
    return Boolean(
      this.cliStartup &&
      (isApiProvider(provider)
        ? this.api && !this.api.isStarted(provider)
        : (this.cliChange?.stopping && this.cliChange.provider === provider) ||
          this.cliStartup.isDormant(provider)),
    )
  }

  /** 为手机保留选择和各个上游连接，断开时统一释放。
   * @param client 已认证的手机连接。
   */
  private state(client: AgentClient) {
    let state = this.sessions.get(client)

    if (!state) {
      state = {
        provider: this.localProvider,
        revision: 0,
        switching: false,
        closed: false,
        remotes: new Map(),
      }

      this.sessions.set(client, state)

      client.socket.once('close', () => {
        state!.closed = true

        this.desktopPet?.uploads.disconnect(client)

        void this.knowledge?.disconnectBackupDownload(client)

        for (const remote of state!.remotes.values()) {
          remote.close()
        }

        this.sessions.delete(client)
      })
    }

    return state
  }

  /** 从本地运行时或指定上游执行动作，内部认证不改变手机连接。
   * @param provider 目标 CLI。
   * @param message 原有请求。
   * @param client 手机订阅状态。
   * @param state 此手机的 CLI 状态。
   * @param local 本地运行时处理器。
   * @param activate 后台查询传入 false，防止并发关闭后重新拉起接入。
   */
  private async dispatch(
    provider: CliProvider,
    message: RemoteMessage,
    client: AgentClient,
    state: ClientState,
    local: Handler,
    activate = true,
  ) {
    if (this.cliChange?.stopping && this.cliChange.provider === provider) {
      throw new Error('此 CLI 正在关闭，请稍后再试')
    }

    if (!activate && this.dormant(provider) && !isApiProvider(provider)) {
      throw new Error('此 CLI 尚未启动')
    }

    const action = () =>
      message.action === 'auth.login' &&
      isCodexProvider(provider) &&
      this.localProvider === 'codex' &&
      this.providers.some(isCodexProvider)
        ? this.loginCodex(provider, message, client, state, local)
        : this.forward(provider, message, client, state, local)

    const waking = this.dormant(provider)

    const track = activate && this.cliStartup && !isApiProvider(provider)

    if (track) {
      this.cliRequests.set(provider, (this.cliRequests.get(provider) || 0) + 1)
    }

    try {
      const result = await (isApiProvider(provider) && this.api
        ? this.api.run(provider, action)
        : action())

      if (waking && !this.dormant(provider)) {
        super.broadcast('cli.catalogChanged', { providers: this.providers })

        void this.workspace?.discoverStartedProvider().catch((cause) => {
          console.warn('无法刷新已启动 CLI 的历史：', cause)
        })
      }

      return result
    } finally {
      if (track) {
        const pending = this.cliRequests.get(provider)!

        if (pending === 1) {
          this.cliRequests.delete(provider)
        } else {
          this.cliRequests.set(provider, pending - 1)
        }
      }
    }
  }

  /** 串行使用 Codex 的本机登录回调，保留另一个账号尚未完成的授权。
   * @param provider 发起登录的独立账号。
   * @param message 当前登录请求。
   * @param client 已认证的手机连接。
   * @param state 手机的接入和上游连接状态。
   * @param local 本地 Codex 运行时。
   */
  private async loginCodex(
    provider: 'codex' | 'codex2' | 'codex3',
    message: RemoteMessage,
    client: AgentClient,
    state: ClientState,
    local: Handler,
  ) {
    if (this.codexLoginRequest) {
      if (this.codexLoginRequest.provider !== provider) {
        throw new Error('另一个 Codex 账号正在打开登录，请稍后重试')
      }

      return this.codexLoginRequest.pending
    }

    const pending = (async () => {
      if (
        this.codexLoginOwner &&
        this.codexLoginOwner !== provider &&
        !this.dormant(this.codexLoginOwner)
      ) {
        const previous = (await this.forward(
          this.codexLoginOwner,
          { ...message, action: 'auth.status', payload: {} },
          client,
          state,
          local,
        )) as RemoteCliAuthentication

        if (previous.state === 'pending') {
          throw new Error('请先完成另一个 Codex 账号的登录，再登录当前账号')
        }

        if (!['authenticated', 'required'].includes(previous.state)) {
          throw new Error('无法确认另一个 Codex 账号的登录状态，请先重新检查')
        }
      }

      const result = (await this.forward(
        provider,
        message,
        client,
        state,
        local,
      )) as RemoteCliAuthentication

      this.codexLoginOwner = result.state === 'pending' ? provider : undefined

      return result
    })()

    this.codexLoginRequest = { provider, pending }

    try {
      return await pending
    } finally {
      this.codexLoginRequest = undefined
    }
  }

  /** 复用原协议处理器转发请求，各 Key 保持独立的内部连接。
   * @param provider 目标 CLI 或 Key 接入。
   * @param message 原有请求。
   * @param client 手机订阅状态。
   * @param state 此手机的 CLI 状态。
   * @param local 本地运行时处理器。
   */
  private async forward(
    provider: CliProvider,
    message: RemoteMessage,
    client: AgentClient,
    state: ClientState,
    local: Handler,
  ) {
    if (isApiProvider(provider) && this.api) {
      if (message.action === 'usage.read') {
        return this.api.usage(provider)
      }

      if (message.action === 'usage.reset') {
        throw new Error('API 接入不支持重置订阅额度')
      }
    }

    if (provider === this.localProvider) {
      if (!localDeviceActions.has(message.action)) {
        await this.cliStartup?.startLocal()
      }

      return local(message, client)
    }

    const reason = isApiProvider(provider)
      ? ''
      : await this.unavailable(provider)

    if (reason) {
      throw new Error(reason)
    }

    const url =
      isApiProvider(provider) && this.api
        ? await this.api.ensure(provider)
        : this.upstreams[provider]

    if (!url) {
      throw new Error('当前入口未配置该 CLI')
    }

    let remote = state.remotes.get(provider)
    const apiKey =
      isApiProvider(provider) && this.api
        ? this.api.store.get(provider).apiKey
        : ''

    if (!remote) {
      remote = new RemoteCliConnection(
        url,
        this.tokenValue,
        isApiProvider(provider) && this.api
          ? this.api.store.get(provider).type
          : provider,
      )

      state.remotes.set(provider, remote)

      remote.on('event', (event: RemoteMessage) => {
        if (isApiProvider(provider) && event.action === 'usage.updated') {
          return
        }

        if (state.events) {
          state.events(safeCliPayload(event, apiKey))
        } else if (
          // 统一工作区通过绑定连接广播状态，手机连接不能再转发原生会话 ID。
          !(this.workspace && event.action === 'thread.status') &&
          !state.closed &&
          !state.switching &&
          state.provider === provider
        ) {
          this.send(client, safeCliPayload(event, apiKey))
        }
      })

      remote.on('offline', (message: string) => {
        if (state.events) {
          state.events({
            version: 1,
            type: 'event',
            action: 'device.offline',
            payload: { message },
          })

          return
        }

        if (!state.closed && !state.switching && state.provider === provider) {
          this.send(client, {
            version: 1,
            type: 'event',
            action: 'device.offline',
            payload: { message },
          })
        }
      })
    }

    try {
      await remote.open()

      return safeCliPayload(
        await remote.request(message.action, message.payload),
        apiKey,
      )
    } catch (cause) {
      if (isApiProvider(provider) && this.api) {
        throw new Error(
          this.api.redact(
            provider,
            cause instanceof Error ? cause.message : '接入请求失败',
          ),
        )
      }

      throw cause
    }
  }

  /** 汇总各 CLI 是否仍有执行中的会话，不改变当前选择和订阅。
   * @param client 当前手机连接。
   * @param state 此手机的 CLI 选择状态。
   * @param local 本地运行时处理器。
   */
  private async activity(
    client: AgentClient,
    state: ClientState,
    local: Handler,
  ) {
    const authentication: Partial<
      Record<CliProvider, RemoteCliAuthentication['state']>
    > = {}
    const logoutProviders: CliProvider[] = []
    const running = await Promise.all(
      this.providers.map(async (provider) => {
        if (
          this.dormant(provider) ||
          (isApiProvider(provider) && this.api && !this.api.isStarted(provider))
        ) {
          return ''
        }

        try {
          if (
            provider !== this.localProvider &&
            !isApiProvider(provider) &&
            (await this.unavailable(provider, false))
          ) {
            return ''
          }

          const value = await this.dispatch(
            provider,
            {
              version: 1,
              type: 'request',
              action: 'device.status',
              payload: {},
            },
            client,
            state,
            local,
            false,
          )
          const status =
            value && typeof value === 'object'
              ? (value as {
                  apiBusy?: unknown
                  pendingPromptIds?: unknown
                  capabilities?: string[]
                })
              : {}

          if (status.capabilities?.includes('auth.status')) {
            if (
              !isApiProvider(provider) &&
              status.capabilities.includes('auth.logout')
            ) {
              logoutProviders.push(provider)
            }

            try {
              const auth = (await this.dispatch(
                provider,
                {
                  version: 1,
                  type: 'request',
                  action: 'auth.status',
                  payload: {},
                },
                client,
                state,
                local,
                false,
              )) as RemoteCliAuthentication

              if (
                auth &&
                [
                  'authenticated',
                  'required',
                  'pending',
                  'preparing',
                  'unavailable',
                ].includes(auth.state)
              ) {
                authentication[provider] = auth.state
              }
            } catch {
              // 登录状态查询失败时不推断为未登录，也不影响运行状态。
            }
          }

          return status.apiBusy === true ||
            (Array.isArray(status.pendingPromptIds) &&
              status.pendingPromptIds.length > 0)
            ? provider
            : ''
        } catch {
          // 未安装、未就绪或正在切换的 CLI 不显示运行标识。
          return ''
        }
      }),
    )

    return {
      authentication,
      logoutProviders,
      running: running.filter(
        (provider): provider is CliProvider => provider !== '',
      ),
    }
  }

  /** 读取可用接入的全部模型，不切换手机当前入口，也不发起登录。
   * @param client 当前已认证的手机连接。
   * @param state 此手机的入口选择与订阅。
   * @param local 本地运行时处理器。
   * @param providers 需要查询的接入，默认使用会话区完整目录。
   */
  private async modelCatalog(
    client: AgentClient,
    state: ClientState,
    local: Handler,
    providers?: CliProvider[],
  ): Promise<RemoteModelCatalogEntry[]> {
    if (providers) {
      return this.readModelCatalog(client, state, local, providers)
    }

    state.modelCatalog ??= this.readModelCatalog(
      client,
      state,
      local,
      this.providers,
    ).finally(() => {
      state.modelCatalog = undefined
    })

    return state.modelCatalog
  }

  /** 读取指定接入的模型，保留各接入独立的连接状态和错误。
   * @param client 当前已认证的连接。
   * @param state 当前连接的订阅与切换状态。
   * @param local 本地运行时处理器。
   * @param providers 需要读取的模型接入。
   */
  private async readModelCatalog(
    client: AgentClient,
    state: ClientState,
    local: Handler,
    providers: CliProvider[],
  ): Promise<RemoteModelCatalogEntry[]> {
    return Promise.all(
      providers.map(async (provider) => {
        const entry: RemoteModelCatalogEntry = { provider, models: [] }

        if (this.dormant(provider)) {
          return { ...entry, dormant: true }
        }

        try {
          if (
            isApiProvider(provider) &&
            this.api?.store.get(provider).kind === 'local'
          ) {
            entry.models = await this.api.models(provider)

            return entry
          }

          if (provider !== this.localProvider && !isApiProvider(provider)) {
            const reason = await this.unavailable(provider, false)

            if (reason) {
              entry.error = reason

              return entry
            }
          }

          const status = (await this.dispatch(
            provider,
            {
              version: 1,
              type: 'request',
              action: 'device.status',
              payload: {},
            },
            client,
            state,
            local,
            false,
          )) as { capabilities?: string[] }

          if (status.capabilities?.includes('auth.status')) {
            const auth = (await this.dispatch(
              provider,
              {
                version: 1,
                type: 'request',
                action: 'auth.status',
                payload: {},
              },
              client,
              state,
              local,
              false,
            )) as RemoteCliAuthentication

            entry.authentication = auth.state

            if (auth.state !== 'authenticated') {
              return entry
            }
          }

          const models = (await this.dispatch(
            provider,
            {
              version: 1,
              type: 'request',
              action: 'model.list',
              payload: {},
            },
            client,
            state,
            local,
            false,
          )) as RemoteModel[]

          if (!Array.isArray(models)) {
            throw new Error('未获取到有效模型目录')
          }

          entry.models = models
        } catch (cause) {
          entry.error = cause instanceof Error ? cause.message : '模型读取失败'
        }

        return entry
      }),
    )
  }

  /** 增加可切换 CLI 元数据，不改变原设备状态。
   * @param value 当前运行时返回的设备状态。
   * @param provider 当前选中的 CLI。
   */
  private status(value: unknown, provider: CliProvider) {
    const status =
      value && typeof value === 'object'
        ? (value as Record<string, unknown>)
        : {}

    return {
      ...status,
      cliProvider: provider,
      cliProviders: this.providers,
      apiConnections:
        this.api?.store
          .list()
          .connections.filter(({ model }) => !isImageModel(model)) || [],
      capabilities: [
        ...new Set([
          ...(Array.isArray(status.capabilities)
            ? status.capabilities.filter(
                (capability) =>
                  !isApiProvider(provider) || capability !== 'usage.reset',
              )
            : []),
          ...(isApiProvider(provider) ? ['usage.read'] : []),
          'usage.readProvider',
          ...(this.providers.length > 1 ? ['device.switchCli'] : []),
          ...(this.restart ? ['device.restart'] : []),
          ...(this.api ? ['api.connections'] : []),
          ...(this.workspace && this.knowledge
            ? ['thread.knowledgeScope', turnKnowledgeScopeCapability]
            : []),
          ...(this.plugins ? ['plugins'] : []),
          ...(this.taskSchedules ? [taskSchedulesCapability] : []),
          ...(this.assistant &&
          this.plugins &&
          this.taskSchedules &&
          this.knowledge
            ? [workspaceManagementCapability]
            : []),
          ...(this.assistant
            ? [
                'assistant',
                assistantHistoryCapability,
                assistantKnowledgeTurnCapability,
              ]
            : []),
          ...(this.assistant && this.workspace
            ? [
                workspaceModelCapability,
                automaticWorkspaceCapability,
                projectWorkspaceCapability,
                newProjectTaskCapability,
                threadUsageCapability,
                workspaceQueriesCapability,
                workspacePermissionsCapability,
                workspaceDirectoriesCapability,
                workspaceProjectRenameCapability,
                ...(this.knowledge
                  ? [
                      workspaceKnowledgeCaptureCapability,
                      workspaceProjectRemoveCapability,
                      assistantKnowledgeCaptureEditCapability,
                    ]
                  : []),
              ]
            : []),
          ...(this.relay ? ['device.configureRelay'] : []),
          ...(this.relay?.inspect ? ['device.relaySecret'] : []),
          ...(this.workspace
            ? [
                'workspace.unified',
                'settings.agents',
                'thread.agent',
                'thread.execution',
                'thread.archiveList',
                'thread.archivePage',
                'thread.archiveRead',
                'thread.unarchive',
                'thread.read',
                'attachment.upload',
                'promptQueue.sendInNewThread',
                'project.remove',
              ]
            : []),
          'device.cliActivity',
          'device.logoutCli',
          'device.modelCatalog',
          ...(['win32', 'darwin'].includes(process.platform)
            ? ['device.desktopMode']
            : []),
          'device.startupStatus',
          'device.memory',
          'device.processMemory',
          ...(this.desktopPet ? ['device.desktopPetStatus'] : []),
          'speech.configuration',
          'mail.configuration',
          ...(process.env.CODER_DOCKER !== '1'
            ? ['device.openUninstaller']
            : []),
        ]),
      ],
      ...(this.workspace
        ? { workspaceWarnings: Object.fromEntries(this.workspace.warnings) }
        : {}),
    }
  }

  /** 返回休眠接入可用的设备能力，保留客户端当前选择。
   * @param client 已认证的手机客户端。
   * @param provider 当前选择但尚未启动的接入。
   * @param message 原始客户端请求。
   * @param local 主代理处理设备状态的入口。
   */
  private async dormantStatus(
    client: AgentClient,
    provider: CliProvider,
    message: RemoteMessage,
    local: Handler,
  ) {
    const device = (await local(message, client)) as { capabilities?: string[] }

    return this.status(
      {
        online: false,
        dormant: true,
        capabilities: device.capabilities?.filter((action) =>
          localDeviceActions.has(action),
        ),
      },
      provider,
    )
  }

  /** 汇总真实进程状态和连接保护状态。
   * @param current 调用方正在使用的接入。
   * @param available 当前安装的内置接入。
   */
  private cliRunningStatus(
    current: CliProvider,
    available: BuiltinCliProvider[],
  ): CliRunningStatus {
    const control = this.cliStartup!
    const active = new Set(
      [...this.sessions.values()]
        .filter((state) => !state.closed)
        .map((state) => state.provider),
    )

    active.add(current)

    return {
      supported: true,
      available,
      providers: control.settings.selected(),
      running: available.filter(control.isRunning),
      protected: available.filter((provider) => active.has(provider)),
      current,
    }
  }

  /** 串行执行单个 CLI 的启停并保存预启动偏好。
   * @param provider 要启动或关闭的内置接入。
   * @param enabled 用户请求的生命周期状态。
   * @param available 可操作的内置接入。
   * @param client 已认证的手机客户端。
   * @param state 发起操作的连接状态。
   * @param local 主代理处理运行时命令的入口。
   */
  private async setCliRunning(
    provider: BuiltinCliProvider,
    enabled: boolean,
    available: BuiltinCliProvider[],
    client: AgentClient,
    state: ClientState,
    local: Handler,
  ) {
    if (this.cliChange) {
      throw new Error('正在启停 CLI，请稍后再试')
    }
    const control = this.cliStartup!
    const before = this.cliRunningStatus(state.provider, available)
    const selected = before.providers.filter((entry) =>
      available.includes(entry),
    )
    const probe: RemoteMessage = {
      version: 1,
      type: 'request',
      action: 'device.status',
      payload: {},
    }
    const running = control.isRunning(provider)

    if (!enabled && before.protected.includes(provider)) {
      throw new Error('此 CLI 正在使用，请先切换到其他 CLI')
    }

    if (!enabled && !before.running.some((entry) => entry !== provider)) {
      throw new Error('至少保留一个正在运行的 CLI')
    }

    if (!enabled && this.cliRequests.has(provider)) {
      throw new Error('此 CLI 正在处理请求，请稍后再试')
    }

    this.cliChange = { provider, stopping: !enabled }

    try {
      if (enabled) {
        await this.dispatch(provider, probe, client, state, local)

        if (!control.isRunning(provider)) {
          throw new Error('CLI 未能启动，请检查服务器日志')
        }

        control.settings.save(available, [...selected, provider])
      } else {
        if (running) {
          await this.workspace?.prepareProviderChange(provider, 'save')
          const status = (await this.forward(
            provider,
            probe,
            client,
            state,
            local,
          )) as {
            apiBusy?: boolean
            pendingPromptIds?: string[]
            initializing?: boolean
            capabilities?: string[]
          }

          if (
            status.apiBusy ||
            status.pendingPromptIds?.length ||
            status.initializing
          ) {
            throw new Error('请先结束此 CLI 的任务并处理队列')
          }

          if (status.capabilities?.includes('auth.status')) {
            const auth = (await this.forward(
              provider,
              { ...probe, action: 'auth.status' },
              client,
              state,
              local,
            )) as RemoteCliAuthentication

            if (auth.state === 'pending' || auth.state === 'preparing') {
              throw new Error('请先完成此 CLI 的登录流程')
            }
          }
        }
        const latest = this.cliRunningStatus(state.provider, available)
        const remaining = latest.running.filter((entry) => entry !== provider)

        if (latest.protected.includes(provider) || !remaining.length) {
          throw new Error('请切换到其他正在运行的 CLI，再关闭此 CLI')
        }
        const next = selected.filter((entry) => entry !== provider)

        control.settings.save(
          available,
          next.some((entry) => remaining.includes(entry))
            ? next
            : [...next, remaining[0]],
        )

        for (const connection of [
          ...this.sessions.values(),
          ...this.workspaceStates.values(),
        ]) {
          connection.remotes.get(provider)?.close()

          connection.remotes.delete(provider)
        }

        try {
          await control.stop(provider)
        } catch (cause) {
          control.settings.save(
            available,
            selected.length ? selected : remaining.slice(0, 1),
          )

          throw cause
        }

        if (this.codexLoginOwner === provider) {
          this.codexLoginOwner = undefined
        }

        this.workspace?.event(provider, 'device.offline', {})
      }
    } finally {
      this.cliChange = undefined

      super.broadcast('cli.catalogChanged', { providers: this.providers })
    }

    return this.cliRunningStatus(state.provider, available)
  }

  /** 保持连接完成文件复制，随后交由独立进程复核并切换数据目录。
   * @param plan 已校验的迁移计划。
   * @param signal 只在扫描和复制时接受的取消信号。
   */
  private async runStorageMove(
    plan: StorageMigrationPlan,
    signal: AbortSignal,
  ) {
    let staged: StorageMigrationPlan | undefined

    try {
      staged = await stageStorageMigration(
        plan,
        (counts) => {
          this.storageMove = {
            id: plan.id,
            target: plan.target,
            phase: 'copying',
            ...counts,
          }
        },
        signal,
      )

      signal.throwIfAborted()

      if (
        this.knowledge?.busy ||
        this.cliChange ||
        this.cliUpdates.status().some((state) => state.updating) ||
        this.administration.busy
      ) {
        throw new Error('电脑仍有资料或配置操作正在处理，请等待完成后重试')
      }

      this.storageMove = {
        id: plan.id,
        target: plan.target,
        phase: 'switching',
      }

      this.restarting = true

      await this.restart!(staged)
    } catch (cause) {
      if (signal.aborted && cause === signal.reason) {
        try {
          if (staged) {
            await discardStorageStage(staged)
          }

          await recordStorageMigrationCancelled(plan)
        } catch (cleanup) {
          await recordStorageMigrationFailure(plan, '清理迁移临时目录', cleanup)
        }
      } else if (staged) {
        await discardStorageStage(staged).catch(() => {})

        await recordStorageMigrationFailure(plan, '准备切换数据目录', cause)
      }

      this.storageMove = undefined

      this.restarting = false
    } finally {
      this.storageMoveAbort = undefined
    }
  }

  /** Route authenticated business requests for the current client.
   * @param message 已认证的手机业务请求。
   * @param client 当前手机连接。
   * @param local 本进程运行时的处理器。
   */
  async handle(
    message: RemoteMessage,
    client: AgentClient,
    local: Handler,
  ): Promise<unknown> {
    const movingStorage =
      message.action === 'knowledge.storageStartMigration' ||
      message.action === 'knowledge.storageMigrate'

    if (
      this.stopped ||
      (this.restarting &&
        message.action !== 'knowledge.storageStatus' &&
        message.action !== 'knowledge.storageCancelMigration')
    ) {
      throw new Error('电脑代理正在重启或已关闭，请等待自动重连')
    }

    if (
      message.action === 'knowledge.storageStatus' ||
      message.action === 'knowledge.storageTarget' ||
      message.action === 'knowledge.storageCancelMigration' ||
      message.action === 'knowledge.storageDeleteBackup'
    ) {
      if (
        !client.authenticated ||
        !this.knowledge ||
        !this.restart ||
        process.platform !== 'win32' ||
        process.env.CODER_DOCKER === '1'
      ) {
        return { supported: false }
      }

      if (message.action === 'knowledge.storageStatus') {
        const migration = this.storageMove
        const status = await storageStatus()

        if (
          migration?.phase === 'switching' &&
          status.last?.id === migration.id &&
          status.last.status === 'failed'
        ) {
          this.storageMove = undefined

          this.restarting = false
        }

        if (
          typeof this.deletingStorageBackup === 'string' &&
          status.last?.deletion?.id === this.deletingStorageBackup
        ) {
          this.deletingStorageBackup = undefined

          this.restarting = false
        }

        return {
          supported: true,
          retainsBackup: true,
          canCancelMigration: true,
          ...status,
          migration:
            this.storageMove ??
            (status.last?.id !== migration?.id ? migration : undefined),
        }
      }

      if (message.action === 'knowledge.storageCancelMigration') {
        const { id } = (message.payload || {}) as { id?: unknown }
        const migration = this.storageMove

        if (!migration || migration.id !== id) {
          throw new Error('当前没有可以取消的迁移')
        }

        if (migration.phase === 'switching') {
          throw new Error('已进入目录切换，无法取消本次迁移')
        }

        if (migration.phase !== 'cancelling') {
          this.storageMove = { ...migration, phase: 'cancelling' }

          this.storageMoveAbort!.abort()
        }

        return { cancelling: true }
      }

      if (message.action === 'knowledge.storageDeleteBackup') {
        if (
          this.storageMove ||
          this.checkingStorageMove ||
          this.deletingStorageBackup
        ) {
          throw new Error('存储操作正在进行，请稍后再试')
        }

        if (
          this.knowledge.busy ||
          this.cliUpdates.status().some((state) => state.updating) ||
          this.cliChange ||
          this.administration.busy
        ) {
          throw new Error('电脑代理正在处理其他操作，请完成后再删除原资料')
        }

        const { id } = (message.payload || {}) as { id?: unknown }

        this.deletingStorageBackup = true

        try {
          const deletion = await prepareStorageBackupDeletion(id)

          this.deletingStorageBackup = deletion.operationId

          this.restarting = true

          await this.restart(undefined, deletion)

          return { restarting: true, deletionId: deletion.operationId }
        } catch (cause) {
          this.deletingStorageBackup = undefined

          this.restarting = false

          throw cause
        }
      }

      const { parent, quick } = (message.payload || {}) as {
        parent?: unknown
        quick?: unknown
      }
      const { target, required, free } = await prepareStorageMigration(
        parent,
        undefined,
        quick !== true,
      )

      return { supported: true, target, required, free }
    }

    if (
      message.action === 'settings.skills' ||
      message.action === 'settings.skillRead' ||
      message.action === 'settings.skillSave' ||
      message.action === 'settings.skillDelete'
    ) {
      if (!client.authenticated || !this.workspace) {
        throw new Error('当前电脑不可用或连接未认证')
      }

      const payload = (message.payload ?? {}) as Record<string, unknown>

      if (message.action === 'settings.skills') {
        return this.skills.list()
      }

      if (message.action === 'settings.skillRead') {
        return this.skills.read(payload.id)
      }

      if (
        this.storageMove ||
        this.checkingStorageMove ||
        this.deletingStorageBackup
      ) {
        throw new Error('存储操作正在进行，请稍后修改技能')
      }

      const result =
        message.action === 'settings.skillSave'
          ? this.skills.save(payload)
          : this.skills.delete(payload)

      this.publishSkillsChanged()

      return result
    }

    if (
      message.action === 'settings.agents' ||
      message.action === 'settings.agentsSave'
    ) {
      if (!client.authenticated || !this.workspace) {
        throw new Error('当前电脑不可用或连接未认证')
      }

      if (message.action === 'settings.agents') {
        return this.promptLibrary.read()
      }

      if (
        this.storageMove ||
        this.checkingStorageMove ||
        this.deletingStorageBackup
      ) {
        throw new Error('存储操作正在进行，请稍后保存智能体')
      }
      const result = this.promptLibrary.save(message.payload)

      if (!result.conflict) {
        super.broadcast('settings.agentsChanged', result)
      }

      return result
    }

    if (message.action === richTextImageEditAction) {
      if (
        !client.authenticated ||
        !this.api ||
        !this.workspace ||
        !this.knowledgeModels
      ) {
        throw new Error('当前电脑代理无法处理正文图片')
      }
      const { modelId, referenceId, prompt, count } = (message.payload ??
        {}) as Record<string, unknown>

      if (
        (referenceId !== undefined && typeof referenceId !== 'string') ||
        typeof prompt !== 'string' ||
        !prompt.trim() ||
        prompt.length > richTextImagePromptLimit ||
        typeof count !== 'number' ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > richTextImageCountLimit
      ) {
        throw new Error('图片编辑要求无效')
      }

      if (
        typeof modelId !== 'string' ||
        !this.knowledgeModels.list(true).some(({ id }) => id === modelId)
      ) {
        throw new Error('所选生图模型不可用，请重新选择模型或更新应用')
      }

      const store = this.workspace.attachments
      const scope = knowledgeNoteAttachmentScope
      let reference: { bytes: Buffer; mime: string } | undefined

      if (referenceId !== undefined) {
        const files = await prepareKnowledgeNoteImages(
          store.resolve(client, scope, [referenceId]),
        )

        store.cancel(client, scope, referenceId)

        reference = files.images[0]

        if (
          !['image/png', 'image/jpeg', 'image/webp'].includes(reference.mime)
        ) {
          throw new Error('参考图需为 PNG、JPEG 或 WebP')
        }
      }
      const controller = new AbortController()
      const disconnect = () =>
        controller.abort(new Error('连接已关闭，请重新发起图片编辑'))

      client.socket.once('close', disconnect)

      if (client.socket.readyState !== WebSocket.OPEN) {
        disconnect()
      }
      const images = await this.api
        .generateEditorImages(
          modelId,
          prompt.trim(),
          count,
          reference,
          controller.signal,
        )
        .finally(() => client.socket.off('close', disconnect))

      if (images.length !== count) {
        throw new Error('图片服务未返回要求的张数')
      }

      if (client.socket.readyState !== WebSocket.OPEN) {
        throw new Error('连接已关闭，请重新发起图片编辑')
      }
      const output = []

      try {
        for (const bytes of images) {
          output.push(
            store.stageGeneratedImage(client, scope, bytes, output.length + 1),
          )
        }

        return output
      } catch (error) {
        for (const { id } of output) {
          store.cancel(client, scope, id)
        }

        throw error
      }
    }

    if (
      message.action === richTextModelsAction ||
      message.action === richTextFormatAction ||
      (message.action === 'knowledge.models' && !movingStorage)
    ) {
      if (!client.authenticated || !this.knowledgeModels) {
        throw new Error('当前电脑代理的文本模型不可用')
      }

      if (message.action === richTextFormatAction) {
        const { modelId, imageEditing } = (message.payload ?? {}) as Record<
          string,
          unknown
        >
        const connection =
          imageEditing === true && isApiProvider(modelId)
            ? this.api?.store
                .list()
                .connections.find(({ id }) => id === modelId)
            : undefined
        const result = await formatRichText(
          this.knowledgeModels,
          message.payload,
          (id) => this.promptLibrary.taskInstructions(id),
        )

        return imageEditing === true
          ? {
              ...result,
              imageModelId: connection
                ? `${connection.id}:${connection.model}`
                : modelId,
            }
          : result
      }

      return this.knowledgeModels.refresh(() =>
        this.modelCatalog(client, this.state(client), local),
      )
    }

    if (message.action.startsWith('knowledge.') && !movingStorage) {
      if (!client.authenticated || !this.knowledge) {
        throw new Error('当前电脑代理未启用个人知识库')
      }

      if (
        (message.action === 'knowledge.export' ||
          message.action === 'knowledge.backupBegin' ||
          message.action === 'knowledge.backupRestore') &&
        (this.storageMove ||
          this.checkingStorageMove ||
          this.deletingStorageBackup)
      ) {
        throw new Error('存储操作正在进行，请稍后再试')
      }

      try {
        if (message.action === 'knowledge.setAssistantTurn') {
          if (!this.assistant) {
            throw new Error('当前电脑代理未启用小R同学')
          }
          const input = message.payload as
            { session?: unknown; turnId?: unknown; saved?: unknown } | undefined
          const material = this.assistant.knowledgeTurn(
            input?.session,
            input?.turnId,
          )

          return this.knowledge.handle(message.action, {
            ...material,
            saved: input?.saved,
          })
        }

        if (message.action === 'knowledge.setChatTurn') {
          const { threadId } = (message.payload || {}) as { threadId?: unknown }

          if (
            typeof threadId === 'string' &&
            threadId.trim().startsWith(assistantKnowledgeThreadPrefix)
          ) {
            throw new Error('请使用小R会话的资料库入口')
          }
        }

        if (message.action === 'knowledge.export') {
          const state = this.state(client)
          const result = await this.knowledge.handle(
            message.action,
            message.payload,
            undefined,
            client,
          )

          if (state.closed) {
            await this.knowledge.disconnectBackupDownload(client)
          }

          return result
        }

        if (
          [
            'knowledge.createNote',
            'knowledge.editNote',
            'knowledge.import',
            'knowledge.fileFinish',
            'knowledge.editSource',
          ].includes(message.action)
        ) {
          const { attachmentIds, originalAttachmentIds } =
            (message.payload as {
              attachmentIds?: unknown
              originalAttachmentIds?: unknown
            }) ?? {}

          if (
            attachmentIds !== undefined ||
            originalAttachmentIds !== undefined
          ) {
            if (
              originalAttachmentIds !== undefined &&
              ![
                'knowledge.editSource',
                'knowledge.createNote',
                'knowledge.editNote',
              ].includes(message.action)
            ) {
              throw new Error('当前操作不支持添加条目附件')
            }

            if (!this.workspace) {
              throw new Error('当前工作区无法接收附件')
            }

            const store = this.workspace.attachments
            const attachments = store.resolve(
              client,
              knowledgeNoteAttachmentScope,
              attachmentIds,
            )

            if (attachments.some((item) => item.kind !== 'image')) {
              throw new Error('请选择图片文件')
            }
            const files =
              attachmentIds === undefined
                ? undefined
                : await prepareKnowledgeNoteImages(attachments)
            const originals = store.resolve(
              client,
              knowledgeNoteAttachmentScope,
              originalAttachmentIds,
            )

            return await this.knowledge.handle(
              message.action,
              message.payload,
              files,
              client,
              originals,
            )
          }
        }

        return await this.knowledge.handle(
          message.action,
          message.payload,
          undefined,
          client,
        )
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOSPC') {
          throw new Error(knowledgeStorageFullMessage())
        }

        if (
          [
            'knowledge.createNote',
            'knowledge.editNote',
            'knowledge.editSource',
          ].includes(message.action) &&
          knowledgeFileWriteBlocked(cause)
        ) {
          throw new Error(
            '条目未保存，电脑端文件可能被占用或无法写入。请稍后重试，若反复出现，请检查文件占用和写入权限。',
            { cause },
          )
        }

        throw cause
      }
    }

    if (message.action.startsWith('assistant.')) {
      if (!client.authenticated || !this.assistant || !this.knowledgeModels) {
        throw new Error('请连接支持小R同学的电脑代理')
      }

      if (message.action === 'assistant.models') {
        await this.knowledgeModels.refresh(() =>
          this.modelCatalog(client, this.state(client), local),
        )

        return this.knowledgeModels.assistantModels()
      }

      if (message.action === 'assistant.state') {
        const session = (message.payload as { session?: unknown } | null)
          ?.session

        if (session !== undefined && typeof session !== 'string') {
          throw new Error('小R会话标识无效')
        }

        return this.assistant.state(session)
      }

      if (message.action === 'assistant.history') {
        return this.assistant.sessionSummaries()
      }

      if (message.action === 'assistant.task.read') {
        const input = message.payload as { id?: unknown; target?: unknown } | null

        if (input?.target !== undefined) {
          if (!isRichTextImageTarget(input.target)) {
            throw new Error('生图任务目标无效')
          }

          return this.assistant.runningImageTask(input.target)
        }

        return this.assistant.programTask(input?.id)
      }

      if (message.action === 'assistant.task.create') {
        const input = message.payload as Record<string, unknown> | undefined

        if (
          !input ||
          input.kind !== 'richText.images' ||
          !this.knowledge ||
          !this.workspace
        ) {
          throw new Error('小R不支持此任务')
        }

        if (
          movingStorage ||
          this.storageMove ||
          this.checkingStorageMove ||
          this.deletingStorageBackup
        ) {
          throw new Error('存储操作正在进行，请稍后提交生图任务')
        }
        const store = this.workspace.attachments

        const requested = input.model as { id?: unknown } | undefined
        const model =
          requested && isApiProvider(requested.id) && this.api
            ? {
                ...requested,
                id: requested.id + ':' + this.api.store.get(requested.id).model,
              }
            : input.model

        return startRichTextImageTask(
          this.assistant,
          this.knowledge,
          { ...input, model },
          async (ids) =>
            (
              await prepareKnowledgeNoteImages(
                store.resolve(client, knowledgeNoteAttachmentScope, ids),
              )
            ).images,
          async ({ model, instructions, signal, job, reference }) => {
            const cli = new RegExp('^cli:([^:]+):(.+)$').exec(model.id)

            if (cli && isCodexProvider(cli[1]) && this.assistantTeam) {
              const files = reference
                ? [
                    store.generatedImage(
                      assistantAttachmentScope,
                      reference.bytes,
                    ),
                  ]
                : []

              try {
                return await this.assistantTeam.generateImages(
                  { provider: cli[1], model: cli[2], effort: model.effort },
                  '请调用生图工具生成 ' +
                    job.count +
                    ' 张图片。\n\n' +
                    job.prompt,
                  model.agentId,
                  files,
                  signal,
                )
              } finally {
                store.discard(
                  assistantAttachmentScope,
                  files.map(({ id }) => id),
                )
              }
            }

            if (!this.api) {
              throw new Error('当前模型没有可用的生图接入')
            }
            const fixedModel = isApiProvider(model.id)
              ? model.id + ':' + this.api.store.get(model.id).model
              : model.id
            const prompt = [instructions, job.prompt.trim()]
              .filter(Boolean)
              .join('\n\n')

            return this.api.generateEditorImages(
              fixedModel,
              prompt,
              job.count,
              reference,
              signal,
            )
          },
        )
      }

      if (message.action !== 'assistant.apply') {
        throw new Error('助手操作无效')
      }
      const input = message.payload as AssistantRequest
      const state = this.state(client)
      let selection: RemoteExecution | undefined

      if (input?.kind === 'feature' && input.automatic) {
        const turn = this.assistant
          .state()
          .turns.find((item) => item.id === input.target)
        const feature = turn?.feature

        if (
          turn &&
          feature &&
          ['project.task', 'thread.send', 'model.switch'].includes(
            feature.call.id,
          ) &&
          !isDirectWorkspaceTask(
            feature.sequence ?? [feature.call],
            turn.text,
          ) &&
          (!input.modelProvider ||
            !automaticProvider(
              input.modelProvider,
              this.api?.store.list().connections ?? [],
            ))
        ) {
          throw new Error('该模型可能按量收费，请先确认。')
        }
      }

      if (
        input?.kind === 'feature' &&
        input.status === 'running' &&
        input.modelProvider
      ) {
        const { modelProvider, model, effort } = input

        if (
          !this.providers.includes(modelProvider) ||
          (model !== undefined &&
            (typeof model !== 'string' || !model.trim())) ||
          (effort !== undefined && typeof effort !== 'string')
        ) {
          throw new Error('模型选择无效，请重新选择')
        }
        const [entry] = await this.modelCatalog(client, state, local, [
          modelProvider,
        ])
        const selected = model
          ? entry.models.find(({ id }) => id === model)
          : (entry.models.find(({ isDefault }) => isDefault) ?? entry.models[0])

        if (!selected || (effort && !selected.efforts.includes(effort))) {
          throw new Error('所选模型或思考强度已不可用，请重新选择')
        }

        selection = {
          provider: modelProvider,
          model: selected.id,
          effort:
            effort ||
            (selected.efforts.includes(selected.defaultEffort)
              ? selected.defaultEffort
              : selected.efforts[0]) ||
            undefined,
        }
      }

      // 选择器已读取过目录。只在本机目录缺少选项或实际发送时查询各服务。
      if (
        input?.kind === 'send' ||
        (input?.kind === 'model' &&
          input.model?.id &&
          this.assistant.changesModel(input.model) &&
          !this.knowledgeModels
            .list(true)
            .some(
              ({ id, efforts }) =>
                id === input.model.id &&
                (!input.model.effort || efforts?.includes(input.model.effort)),
            ))
      ) {
        await this.knowledgeModels.refresh(() =>
          this.modelCatalog(client, this.state(client), local),
        )
      }

      const capture =
        input?.kind === 'feature' ? input.knowledgeCapture : undefined
      let captureImages

      if (capture !== undefined) {
        if (
          !this.workspace ||
          !capture ||
          !Array.isArray(capture.attachmentIds)
        ) {
          throw new Error('正文图片列表无效')
        }
        const attachments = this.workspace.attachments.resolve(
          client,
          knowledgeNoteAttachmentScope,
          capture.attachmentIds,
        )

        if (attachments.some((item) => item.kind !== 'image')) {
          throw new Error('请选择图片文件')
        }

        captureImages = await prepareKnowledgeNoteImages(attachments)

        if (state.closed) {
          throw new Error('连接已断开，请重新确认')
        }
      }

      return this.assistant.apply(
        input,
        state.provider,
        async (target) => {
          if (
            !this.workspace ||
            !client.threads.has(target.threadId) ||
            state.closed
          ) {
            throw new Error('请先打开要设置模型的会话')
          }

          await this.workspace.handle(
            state.provider,
            'thread.execution',
            target,
            client,
          )
        },
        selection,
        input?.kind === 'send' && input.attachmentIds !== undefined
          ? this.workspace?.attachments.resolve(
              client,
              assistantAttachmentScope,
              input.attachmentIds,
            )
          : input?.kind === 'model' && input.avatarAttachmentId
            ? this.workspace?.attachments.resolve(
                client,
                assistantAttachmentScope,
                [input.avatarAttachmentId],
              )
            : undefined,
        typeof (message.payload as { viewSession?: unknown } | null)
          ?.viewSession === 'string'
          ? (message.payload as { viewSession: string }).viewSession
          : undefined,
        captureImages,
      )
    }

    if (message.action.startsWith('taskSchedules.')) {
      if (!client.authenticated || !this.taskSchedules) {
        throw new Error('定时任务模块不可用或连接未认证')
      }

      const action = message.action.slice('taskSchedules.'.length)
      const execution = { provider: this.state(client).provider }

      return action === 'run'
        ? this.taskSchedules.runNow(message.payload, execution)
        : this.taskSchedules.handle(action, message.payload, execution, client)
    }

    if (message.action.startsWith('plugins.')) {
      if (!client.authenticated || !this.plugins) {
        throw new Error('插件模块不可用或连接未认证')
      }

      return this.plugins.handle(
        message.action,
        message.payload,
        client.threads,
        client,
      )
    }

    if (
      message.action === 'device.configureRelay' ||
      message.action === 'device.relayStatus'
    ) {
      if (!client.authenticated) {
        throw new Error('请先输入连接口令')
      }

      if (!this.relay) {
        throw new Error('当前电脑代理不支持自动配置中转，请更新电脑端')
      }

      if (message.action === 'device.relayStatus') {
        if (!this.relay.inspect) {
          throw new Error('当前电脑代理不支持查询中转密钥状态，请更新电脑端')
        }

        return this.relay.inspect()
      }

      return this.relay.save(message.payload)
    }

    if (message.action.startsWith('api.')) {
      if (!this.api) {
        throw new Error('当前代理入口不支持 API 接入配置')
      }

      if (message.action === 'api.connections') {
        return this.api.store.list()
      }
      const value =
        message.payload && typeof message.payload === 'object'
          ? (message.payload as Record<string, unknown>)
          : {}

      if (message.action === 'api.localModels') {
        return this.api.localModels(value)
      }

      if (message.action !== 'api.save' && message.action !== 'api.remove') {
        throw new Error('不支持的 API 接入操作')
      }
      const affected = [...this.sessions.values()].filter(
        (state) => !state.closed && state.provider === value.id,
      )

      if (affected.some((state) => state.switching)) {
        throw new Error('接入正在切换，请稍后重试')
      }

      for (const state of affected) {
        state.switching = true
      }
      let result

      try {
        if (isApiProvider(value.id)) {
          await this.workspace?.prepareProviderChange(
            value.id,
            message.action === 'api.save' ? 'save' : 'remove',
          )
        }

        result =
          message.action === 'api.save'
            ? await this.api.save(value)
            : await this.api.remove(value)
      } catch (error) {
        for (const state of affected) {
          state.switching = false
        }

        throw error
      }

      const refreshed: AgentClient[] = []

      if (isApiProvider(value.id)) {
        for (const state of this.workspaceStates.values()) {
          state.remotes.get(value.id)?.close()

          state.remotes.delete(value.id)
        }

        for (const [connected, state] of this.sessions) {
          if (!state.closed && state.provider === value.id) {
            state.revision++

            if (message.action === 'api.remove') {
              state.provider = this.localProvider
            }

            state.switching = false

            if (!this.workspace) {
              connected.threads.clear()
            }

            refreshed.push(connected)
          }

          state.remotes.get(value.id)?.close()

          state.remotes.delete(value.id)
        }
      }

      if (message.action === 'api.remove' && isApiProvider(value.id)) {
        this.workspace?.removedProvider(value.id, this.localProvider)
      }

      super.broadcast('api.connections.changed', result)

      for (const connected of refreshed) {
        this.send(connected, {
          version: 1,
          type: 'event',
          action: 'device.online',
          payload: {
            cliProvider:
              message.action === 'api.remove' ? this.localProvider : value.id,
            ...(message.action === 'api.remove'
              ? { removedProvider: value.id }
              : { updatedProvider: value.id }),
          },
        })
      }

      return result
    }

    if (message.action === 'device.restart' || movingStorage) {
      const moving = movingStorage

      if (
        moving &&
        (!client.authenticated ||
          !this.knowledge ||
          process.platform !== 'win32' ||
          process.env.CODER_DOCKER === '1')
      ) {
        throw new Error('当前电脑入口不支持本机存储迁移')
      }

      if (!this.restart) {
        throw new Error('当前代理入口不支持远程重启，请在电脑端重启')
      }

      if (
        this.storageMove ||
        this.checkingStorageMove ||
        this.deletingStorageBackup
      ) {
        throw new Error('存储操作正在进行，请稍后再试')
      }

      if (this.cliUpdates.status().some((state) => state.updating)) {
        throw new Error('CLI 正在更新，请等待更新完成后再重启代理')
      }

      if (this.cliChange) {
        throw new Error('正在启停 CLI，请完成后再重启代理')
      }

      if (this.administration.busy) {
        throw new Error('自启动设置正在处理，请完成后再重启代理')
      }

      if (moving) {
        this.checkingStorageMove = true
      } else {
        this.restarting = true
      }

      try {
        const { parent, target } = (message.payload || {}) as {
          parent?: unknown
          target?: unknown
        }
        const migration = moving
          ? await prepareStorageMigration(parent)
          : undefined

        if (migration && target !== undefined && target !== migration.target) {
          throw new Error('目标路径已变化，请重新选择迁移位置')
        }

        if (
          moving &&
          (this.knowledge?.busy || this.assistant?.programTasksRunning)
        ) {
          throw new Error('知识库正在处理其他操作，请等待完成后再迁移')
        }

        if (migration) {
          this.storageMoveAbort = new AbortController()

          this.storageMove = {
            id: migration.id,
            target: migration.target,
            phase: 'scanning',
          }

          void this.runStorageMove(migration, this.storageMoveAbort.signal)

          return { id: migration.id, restarting: true }
        }

        return await this.restart()
      } catch (cause) {
        this.restarting = false

        throw cause
      } finally {
        this.checkingStorageMove = false
      }
    }

    if (this.administration.supports(message.action)) {
      return this.administration.execute(message.action, message.payload)
    }

    if (
      message.action === 'device.cliStartupStatus' ||
      message.action === 'device.setCliStartup' ||
      message.action === 'device.setCliRunning'
    ) {
      if (!client.authenticated) {
        throw new Error('请先输入连接口令')
      }

      if (!this.cliStartup) {
        if (message.action !== 'device.cliStartupStatus') {
          throw new Error('当前代理不支持设置 CLI 启停')
        }

        return { supported: false, available: [], providers: [] }
      }
      const { settings } = this.cliStartup
      const available = this.providers.filter(
        (provider) => !isApiProvider(provider),
      )

      if (message.action === 'device.setCliStartup') {
        if (this.cliChange) {
          throw new Error('正在启停 CLI，请稍后再试')
        }

        return settings.save(
          available,
          (message.payload as { providers?: unknown } | null)?.providers,
        )
      }
      const state = this.state(client)

      if (message.action === 'device.setCliRunning') {
        const payload = message.payload as {
          provider?: BuiltinCliProvider
          enabled?: unknown
        } | null

        if (
          !payload?.provider ||
          !available.includes(payload.provider) ||
          typeof payload.enabled !== 'boolean'
        ) {
          throw new Error('请选择当前服务器可用的内置 CLI')
        }

        if (state.switching) {
          throw new Error('当前连接正在切换 CLI，请稍后再试')
        }

        return this.setCliRunning(
          payload.provider,
          payload.enabled,
          available,
          client,
          state,
          local,
        )
      }

      return this.cliRunningStatus(state.provider, available)
    }

    if (message.action === 'settings.status' && this.desktopPet) {
      return {
        ...((await local(message, client)) as object),
        desktopPetAvailable: Boolean(this.desktopPet),
      }
    }

    if (this.cliStartup && localDeviceActions.has(message.action)) {
      return local(message, client)
    }

    if (
      [
        'device.memory',
        'device.processMemory',
        'device.resourceMonitorStatus',
        'device.setResourceMonitor',
      ].includes(message.action)
    ) {
      if (!client.authenticated) {
        throw new Error('请先输入连接口令')
      }

      if (message.action === 'device.setResourceMonitor') {
        const status = this.resources.configure(message.payload)

        super.broadcast('device.resourceMonitor.changed', status)

        return status
      }

      if (message.action === 'device.processMemory') {
        return this.resources.readProcesses(
          () => this.workspace?.activeSessionProcesses() ?? Promise.resolve([]),
        )
      }

      return message.action === 'device.memory'
        ? this.resources.read()
        : this.resources.status()
    }

    if (message.action === 'device.desktopPetStatus') {
      return (
        this.desktopPet?.status() ?? {
          ...defaultDesktopPet,
          available: false,
          visible: false,
          customSkin: false,
          sampleAvailable: false,
          activeSkinId: '',
          skins: [],
        }
      )
    }

    if (message.action === 'device.desktopPetPending') {
      if (!client.authenticated || !this.desktopPet) {
        throw new Error('当前电脑不支持桌面宠物')
      }

      return Array.from(
        this.pendingDesktopPetRecords(),
        (record): DesktopPetPendingConversation => ({
          id: record.id,
          projectId: record.projectId,
          name:
            record.name === '新会话'
              ? conversationTitle({ turns: record.turns })
              : record.name,
        }),
      )
    }

    if (message.action === 'device.configureDesktopPet') {
      if (!client.authenticated || !this.desktopPet) {
        throw new Error('当前电脑不支持桌面宠物')
      }

      return this.desktopPet.configure(message.payload)
    }

    if (message.action === 'device.desktopPetSkin') {
      if (!client.authenticated || !this.desktopPet) {
        throw new Error('当前电脑不支持桌面宠物')
      }

      this.state(client)

      const payload = message.payload as {
        stage?: string
        skinId?: unknown
      } | null

      if (payload?.stage === 'reset') {
        return this.desktopPet.changeSkin()
      }

      if (payload?.stage === 'select') {
        return this.desktopPet.changeSkin({ select: payload.skinId })
      }

      if (payload?.stage === 'delete') {
        return this.desktopPet.changeSkin({ remove: payload.skinId })
      }

      if (payload?.stage === 'sample') {
        return saveDesktopPetSample()
      }
      const transfer = this.desktopPet.uploads.transfer(client, message.payload)

      if ('bytes' in transfer) {
        return this.desktopPet.changeSkin(transfer)
      }

      return transfer
    }

    if (message.action === 'speech.configuration') {
      return this.speech.status()
    }

    if (message.action === 'mail.configuration') {
      return this.mail.status()
    }

    if (message.action === 'mail.configure') {
      return this.mail.save(message.payload)
    }

    if (message.action === 'speech.configure') {
      return this.speech.save(message.payload)
    }

    if (message.action === 'speech.session') {
      const previous = this.speechRequests.get(client) || 0

      if (Date.now() - previous < 1000) {
        throw new Error('语音请求过于频繁，请稍后重试')
      }

      this.speechRequests.set(client, Date.now())

      return this.speech.session()
    }

    if (message.action === 'cli.checkUpdates') {
      return this.cliUpdateAccess(
        await this.cliUpdates.check(
          (message.payload as { provider?: unknown } | null)?.provider,
        ),
      )
    }

    if (message.action === 'cli.updateStatus') {
      return this.cliUpdateAccess(this.cliUpdates.status())
    }

    if (message.action === 'cli.update') {
      return this.cliUpdateAccess(
        this.cliUpdates.update(
          (message.payload as { provider?: unknown } | null)?.provider,
          () =>
            super.broadcast('cli.catalogChanged', {
              providers: this.providers,
            }),
        ),
      )
    }

    const state = this.state(client)

    // 重连时恢复 CLI 与更新能力查询可能并发；只读状态等待选择稳定后再返回。
    if (message.action === 'device.status') {
      while (state.switchingFinished && !this.stopped && !state.closed) {
        await state.switchingFinished
      }
    }

    if (this.stopped || state.closed || state.switching) {
      throw new Error('电脑代理已关闭或正在切换 CLI，请稍后重试')
    }

    if (
      message.action === 'usage.readProvider' ||
      message.action === 'usage.resetProvider'
    ) {
      const { provider, ...payload } =
        (message.payload as { provider?: CliProvider } | null) ?? {}

      if (
        !client.authenticated ||
        !provider ||
        !this.providers.includes(provider)
      ) {
        throw new Error('请选择当前入口支持的接入')
      }

      const reset = message.action === 'usage.resetProvider'

      if (reset && !isCodexProvider(provider)) {
        throw new Error('当前接入不支持重置订阅额度')
      }

      return this.dispatch(
        provider,
        { ...message, action: reset ? 'usage.reset' : 'usage.read', payload },
        client,
        state,
        local,
        reset,
      )
    }

    if (message.action === 'device.cliActivity') {
      return this.activity(client, state, local)
    }

    if (message.action === 'device.logoutCli') {
      const provider = (message.payload as { provider?: CliProvider } | null)
        ?.provider

      if (
        !provider ||
        isApiProvider(provider) ||
        !this.providers.includes(provider)
      ) {
        throw new Error('请选择内置 CLI 账号')
      }

      const status = (await this.dispatch(
        provider,
        { ...message, action: 'device.status', payload: {} },
        client,
        state,
        local,
      )) as { capabilities?: string[] }

      if (!status.capabilities?.includes('auth.logout')) {
        throw new Error('当前 CLI 代理不支持退出登录，请更新电脑代理')
      }

      const result = (await this.dispatch(
        provider,
        { ...message, action: 'auth.logout', payload: {} },
        client,
        state,
        local,
      )) as RemoteCliAuthentication

      if (result?.state !== 'required') {
        throw new Error('退出未完成，请重新检查登录状态')
      }

      super.broadcast('auth.changed', { provider, authentication: result })

      return result
    }

    if (message.action === 'device.modelCatalog') {
      return this.modelCatalog(client, state, local)
    }

    if (message.action === 'device.switchCli') {
      const payload = message.payload as {
        cliProvider?: unknown
        activate?: boolean
        threadId?: unknown
      } | null
      const provider = payload?.cliProvider as CliProvider

      if (!this.providers.includes(provider)) {
        throw new Error('请选择当前入口支持的 CLI')
      }

      if (this.cliChange?.stopping && this.cliChange.provider === provider) {
        throw new Error('此 CLI 正在关闭，请稍后再试')
      }

      state.switching = true
      let finishSwitch!: () => void

      state.switchingFinished = new Promise<void>((ready) => {
        finishSwitch = ready
      })

      try {
        const statusRequest = {
          ...message,
          action: 'device.status',
          payload: {},
        }
        const passive =
          payload?.activate === false &&
          !payload.threadId &&
          this.dormant(provider)
        let result = passive
          ? await this.dormantStatus(client, provider, statusRequest, local)
          : await this.dispatch(provider, statusRequest, client, state, local)

        if (this.cliStartup && !passive) {
          const deadline = Date.now() + 20000

          while (
            (result as { initializing?: boolean } | null)?.initializing ===
              true &&
            !state.closed &&
            !this.stopped &&
            Date.now() < deadline
          ) {
            await new Promise<void>((done) => setTimeout(done, 150))

            result = await this.dispatch(
              provider,
              statusRequest,
              client,
              state,
              local,
            )
          }
        }

        if (state.closed || this.stopped) {
          throw new Error('手机连接已断开')
        }

        if (this.cliChange?.stopping && this.cliChange.provider === provider) {
          throw new Error('此 CLI 正在关闭，请稍后再试')
        }

        if (this.workspace && payload?.threadId) {
          await this.workspace.handle(
            state.provider,
            'thread.execution',
            {
              ...(message.payload as Record<string, unknown>),
              execution: { provider },
            },
            client,
          )
        }

        if (state.provider !== provider) {
          state.revision++

          state.provider = provider

          if (!this.workspace) {
            client.threads.clear()
          }
        }

        return passive ? result : this.status(result, state.provider)
      } finally {
        state.switching = false

        state.switchingFinished = undefined

        finishSwitch()
      }
    }

    if (message.action === 'device.status' && this.dormant(state.provider)) {
      return this.dormantStatus(client, state.provider, message, local)
    }

    const revision = state.revision
    let result: unknown

    if (this.workspace?.handles(message.action)) {
      result = await this.workspace.handle(
        state.provider,
        message.action,
        (message.payload || {}) as Record<string, unknown>,
        client,
      )
      const thread =
        result && typeof result === 'object'
          ? (
              result as {
                thread?: { execution?: { provider?: CliProvider } }
                execution?: { provider?: CliProvider }
              }
            ).thread || (result as { execution?: { provider?: CliProvider } })
          : undefined
      const selected = thread?.execution?.provider

      if (
        selected &&
        selected !== state.provider &&
        [
          'thread.resume',
          'thread.read',
          'thread.archiveRead',
          'thread.execution',
        ].includes(message.action)
      ) {
        state.provider = selected

        state.revision++
      }

      return result
    }

    try {
      result = await this.dispatch(
        state.provider,
        message,
        client,
        state,
        local,
      )
    } catch (cause) {
      if (
        message.action !== 'device.status' ||
        revision !== state.revision ||
        state.closed
      ) {
        throw cause
      }

      result = {
        online: false,
        message: cause instanceof Error ? cause.message : 'CLI 暂不可用',
      }
    }

    if (revision !== state.revision || state.closed) {
      throw new Error('CLI 已切换，请切回原 CLI 确认操作结果')
    }

    return message.action === 'device.status'
      ? this.status(result, state.provider)
      : result
  }

  /** 本地运行时事件只发送给选中本地 CLI 的手机。
   * @param action 原有事件名。
   * @param payload 原有事件数据。
   * @param threadId 可选的会话订阅范围。
   */
  override broadcast(action: string, payload: unknown, threadId?: string) {
    this.desktopPet?.activity.observe(this.localProvider, action, payload)

    if (this.workspace?.event(this.localProvider, action, payload)) {
      return
    }

    // 统一会话的客户端只能收到已映射的会话状态，即使原生状态没有订阅范围。
    if (this.workspace && (threadId || action === 'thread.status')) {
      return
    }

    for (const [client, state] of this.sessions) {
      if (
        client.authenticated &&
        !state.closed &&
        !state.switching &&
        state.provider === this.localProvider &&
        (!threadId || client.threads.has(threadId))
      ) {
        this.send(client, { version: 1, type: 'event', action, payload })
      }
    }
  }

  /** 等待本代理启动的 API 服务释放数据文件。 */
  async waitForAuxiliaryExit() {
    await this.api?.waitForExit()
  }

  /** 关闭转发和手机连接，不请求中断其他 CLI 的任务。 */
  override close() {
    this.assistant?.close()

    this.knowledge?.close()

    this.resources.stop()

    this.desktopPet?.close()

    this.plugins?.close()

    this.taskSchedules?.close()

    this.workspace?.close()

    for (const state of this.workspaceStates.values()) {
      state.closed = true

      for (const remote of state.remotes.values()) {
        remote.close()
      }
    }

    this.workspaceStates.clear()

    this.api?.close()

    this.stopped = true

    for (const state of this.sessions.values()) {
      state.closed = true

      for (const remote of state.remotes.values()) {
        remote.close()
      }
    }

    this.sessions.clear()

    super.close()
  }
}
