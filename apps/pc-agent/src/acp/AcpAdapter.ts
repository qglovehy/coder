import { EventEmitter } from 'node:events'
import { pluginAcpServers } from '../../../../packages/plugin-harness/src/cli'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  RemoteApproval,
  RemoteModel,
  RemoteTurn,
} from '@coder/protocol/remote'
import type { StoredAttachment } from '../services/AttachmentStore'
import type { AcpConfiguration, AcpDriver } from './types'
import { AcpProcess, acpObject, type AcpFrame, type RpcId } from './AcpProcess'
import { AcpEvents } from './AcpEvents'
import { AcpSessions, type AcpSession } from './AcpSessions'
import { acpQuestion } from './AcpQuestions'
import { inputRequest, inputAnswers } from '../services/UserInput'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import type { ComputerUseRecords } from '../services/ComputerUseRecords'
import {
  computerUseAcpServers,
  computerUseInstructions,
} from '../config/computerUse'

interface Connection {
  process: AcpProcess
  sessionId: string
  capabilities: AcpFrame
  metadata: AcpFrame
  ready?: Promise<void>
  permissionMode?: string
}
interface Task {
  session: AcpSession
  turn: RemoteTurn
  events: AcpEvents
  stopping: boolean
  streaming: boolean
  memory?: string
  steering?: {
    text: string
    files: StoredAttachment[]
    knowledgeContext?: string
  }
  stopTimer?: ReturnType<typeof setTimeout>
}
interface Permission {
  approval: RemoteApproval
  connection: Connection
  rpcId: RpcId
  options: AcpFrame[]
}

/** ACP 的会话、执行、模型和审批适配器，不依赖其他 CLI 模块。 */
export class AcpAdapter extends EventEmitter {
  computerUse?: ComputerUseRecords
  private connections = new Map<string, Connection>()
  private tasks = new Map<string, Task>()
  private permissions = new Map<string, Permission>()
  private questions = new Map<
    string,
    ReturnType<typeof acpQuestion> & {
      connection: Connection
      rpcId: RpcId
      cancel?: () => AcpFrame
    }
  >()
  private models: RemoteModel[] = []
  private modelsExpireAt = 0
  private modelLoading?: Promise<void>
  private modelSettings = new Map<
    string,
    { efforts: string[]; defaultEffort: string }
  >()
  private closed = false
  private initializing?: AcpProcess
  private processes = new Set<AcpProcess>()

  /** 连接 ACP 独立配置和会话仓库。
   * @param configuration 程序、环境变量与独立目录。
   * @param sessions ACP 专用历史存储。
   * @param driver 当前 CLI 的启动和认证设置。
   */
  constructor(
    private configuration: AcpConfiguration,
    readonly sessions: AcpSessions,
    readonly driver: AcpDriver,
  ) {
    super()
  }

  /** 仅核对 ACP 授权，不为登录轮询创建原生会话或切换模型。 */
  async authenticate() {
    const connection = this.connection(this.configuration.cliDirectory)

    try {
      await this.handshake(connection)
    } finally {
      connection.process.close()
    }
  }

  /** 在独立授权连接上读取账号扩展，不创建会话或发送模型任务。
   * @param method 官方账号查询扩展的完整 RPC 名称。
   */
  async readAccountExtension(method: string) {
    const connection = this.connection(this.configuration.cliDirectory)

    try {
      await this.handshake(connection)

      return await connection.process.request(method, {})
    } finally {
      connection.process.close()
    }
  }

  /** 初始化 ACP、验证授权，并读取 CLI 实际提供的模型目录。 */
  initialize(): Promise<void> {
    if (this.modelLoading) {
      return this.modelLoading
    }
    const pending = this.loadModels()

    this.modelLoading = pending
    const clear = () => {
      this.modelLoading = undefined
    }

    void pending.then(clear, clear)

    return pending
  }

  /** 使用独立连接读取完整模型及档位，全部成功后再替换目录。 */
  private async loadModels() {
    if (this.closed) {
      throw new Error(`${this.driver.label} 代理已关闭`)
    }

    const connection = this.connection(this.configuration.cliDirectory)

    this.initializing = connection.process

    try {
      await this.handshake(connection)
      const metadata = await connection.process.request('session/new', {
        cwd: this.configuration.cliDirectory,
        mcpServers: [...computerUseAcpServers(), ...pluginAcpServers()],
        ...(this.driver.sessionMeta ? { _meta: this.driver.sessionMeta } : {}),
      })

      const original = this.modelOption(metadata)?.currentValue
      const settings: AcpFrame[] = []

      // Config options describe the selected model only; query each model's real settings.
      if (this.thoughtOption(metadata) && typeof original === 'string') {
        const ids = this.optionValues(this.modelOption(metadata))
          .slice(0, 32)
          .map((entry) => String(entry.value))

        for (const id of ids.filter((id) => id !== original)) {
          settings.push(
            await connection.process.request('session/set_config_option', {
              sessionId: metadata.sessionId,
              configId: this.modelOption(metadata)!.id,
              value: id,
            }),
          )
        }

        settings.push(
          await connection.process.request('session/set_config_option', {
            sessionId: metadata.sessionId,
            configId: this.modelOption(metadata)!.id,
            value: original,
          }),
        )
      }

      if (this.closed) {
        throw new Error(`${this.driver.label} 代理已关闭`)
      }

      this.modelSettings.clear()

      this.metadata(metadata, true)

      for (const state of settings) {
        this.metadata(state)
      }

      this.modelsExpireAt = Date.now() + 30000
    } finally {
      connection.process.close()

      this.initializing = undefined
    }
  }

  /** 创建没有文件系统代理能力的 ACP 客户端，文件工具由 CLI 自行执行。
   * @param cwd 当前项目的绝对路径。
   */
  private connection(cwd: string): Connection {
    if (this.closed) {
      throw new Error(`${this.driver.label} 代理已关闭`)
    }

    const configuration = this.configuration.binary
      ? this.configuration
      : {
          ...this.configuration,
          ...this.driver.binary(this.configuration.environment),
        }
    const process = new AcpProcess(configuration, cwd, this.driver)

    this.processes.add(process)

    void process.exited.then(() => this.processes.delete(process))

    return {
      process,
      sessionId: '',
      capabilities: {},
      metadata: {},
    }
  }

  /** 完成协议版本协商及非交互登录；浏览器登录由专用入口完成。
   * @param connection 新启动的 ACP 连接。
   */
  private async handshake(connection: Connection) {
    connection.process.on('request', (id: RpcId, method: string) =>
      connection.process.respond(
        id,
        { outcome: { outcome: 'cancelled' } },
        method !== 'session/request_permission',
      ),
    )
    const initialized = await connection.process.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        elicitation: { form: {} },
        ...(this.driver.clientMeta ? { _meta: this.driver.clientMeta } : {}),
      },
      clientInfo: {
        name: this.driver.provider + '-remote-matexts',
        version: '0.1.0',
      },
    })

    if (initialized.protocolVersion !== 1) {
      throw new Error(
        `${this.driver.label} ACP 协议版本不兼容，请更新 ${this.driver.label} CLI`,
      )
    }

    connection.capabilities = acpObject(initialized.agentCapabilities)
    const methods = Array.isArray(initialized.authMethods)
      ? initialized.authMethods.map(acpObject)
      : []
    const method = this.driver.authMethod?.(
      this.configuration,
      methods.map((entry) => String(entry.id)),
    )

    if (
      this.driver.requireAuthentication &&
      !methods.some((entry) => entry.id === method)
    ) {
      throw new Error(`请登录 ${this.driver.label}，或检查电脑端 API Key 配置`)
    }

    if (method && methods.some((entry) => entry.id === method)) {
      await connection.process.request('authenticate', {
        methodId: method,
        ...(this.driver.authMeta ? { _meta: this.driver.authMeta } : {}),
      })
    }
  }

  /** 从会话响应读取模型名称，不猜测账号可用的模型。
   * @param metadata ACP 创建或恢复会话的响应。
   * @param replaceCatalog 是否以独立查询的结果替换完整目录。
   */
  private metadata(metadata: AcpFrame, replaceCatalog = false) {
    const option = this.modelOption(metadata)
    const state = acpObject(metadata.models)
    const currentId = option ? option.currentValue : state.currentModelId
    const thought = this.thoughtOption(metadata)

    if (
      typeof currentId === 'string' &&
      (thought || !this.modelSettings.has(currentId))
    ) {
      this.modelSettings.set(currentId, {
        efforts: this.optionValues(thought).map((entry) => String(entry.value)),
        defaultEffort:
          thought && typeof thought.currentValue === 'string'
            ? thought.currentValue
            : '',
      })
    }
    const entries: AcpFrame[] = option
      ? (Array.isArray(option.options) ? option.options : [])
          .map(acpObject)
          .flatMap((entry) =>
            Array.isArray(entry.options)
              ? entry.options.map(acpObject)
              : [entry],
          )
          .map((entry) => ({ ...entry, modelId: entry.value }))
      : Array.isArray(state.availableModels)
        ? state.availableModels.map(acpObject)
        : []

    if (
      (replaceCatalog || !this.models.length) &&
      (entries.length ||
        Array.isArray(option?.options) ||
        Array.isArray(state.availableModels))
    ) {
      this.models = entries
        .filter((entry) => typeof entry.modelId === 'string')
        .map((entry) => ({
          id: String(entry.modelId),
          name: String(entry.name || entry.modelId),
          isDefault:
            entry.modelId ===
            (option ? option.currentValue : state.currentModelId),
          defaultEffort:
            this.modelSettings.get(String(entry.modelId))?.defaultEffort || '',
          efforts: this.modelSettings.get(String(entry.modelId))?.efforts || [],
        }))
    } else if (!this.models.length) {
      this.models = [
        {
          id: 'default',
          name: `${this.driver.label} CLI 默认模型`,
          isDefault: true,
          defaultEffort: '',
          efforts: [],
        },
      ]
    } else {
      // 会话快照只更新已知模型的能力，不能覆盖独立查询的目录和默认值。
      this.models = this.models.map((model) => {
        const settings = this.modelSettings.get(model.id)

        return settings ? { ...model, ...settings } : model
      })
    }

    const configured = this.configuration.environment.CODER_API_MODEL

    if (configured) {
      const known = this.models.find((value) => value.id === configured)

      this.models = [
        known
          ? { ...known, isDefault: true }
          : {
              id: configured,
              name: configured,
              isDefault: true,
              defaultEffort: '',
              efforts: [],
            },
      ]
    }
  }

  /** Read the preferred model selector from current ACP configuration metadata.
   * @param metadata Session creation, loading or configuration response.
   */
  private modelOption(metadata: AcpFrame) {
    return (Array.isArray(metadata.configOptions) ? metadata.configOptions : [])
      .map(acpObject)
      .find(
        (option) =>
          option.type === 'select' &&
          (option.category === 'model' || option.id === 'model'),
      )
  }

  /** Find the CLI's actual reasoning selector; it can vary by model.
   * @param metadata Session configuration state.
   */
  private thoughtOption(metadata: AcpFrame) {
    return (Array.isArray(metadata.configOptions) ? metadata.configOptions : [])
      .map(acpObject)
      .find(
        (option) =>
          option.type === 'select' &&
          (option.category === 'thought_level' || option.id === 'thinking'),
      )
  }

  /** Flatten grouped select choices while rejecting malformed option values.
   * @param option Optional ACP select configuration.
   */
  private optionValues(option?: AcpFrame) {
    return (Array.isArray(option?.options) ? option.options : [])
      .map(acpObject)
      .flatMap((entry) =>
        Array.isArray(entry.options) ? entry.options.map(acpObject) : [entry],
      )
      .filter((entry) => typeof entry.value === 'string')
  }

  /** 返回模型副本，避免调用方修改 CLI 元数据。 */
  listModels() {
    return structuredClone(this.models)
  }

  /** 模型目录过期后向 CLI 重新查询，复用正在进行的初始化。 */
  async refreshModels() {
    if (this.closed) {
      throw new Error(`${this.driver.label} 代理已关闭`)
    }

    if (this.modelLoading || Date.now() >= this.modelsExpireAt) {
      await this.initialize()
    }

    return this.listModels()
  }

  /** Discover commands from a project-scoped ACP session without invoking the model.
   * @param cwd Verified project working directory.
   */
  async skills(cwd: string) {
    const connection = this.connection(cwd)
    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      await this.handshake(connection)
      const commands = new Promise<AcpFrame[]>((resolve) => {
        timer = setTimeout(() => resolve([]), 2000)

        connection.process.on(
          'notification',
          (method: string, params: AcpFrame) => {
            const update = acpObject(params.update)

            if (
              method === 'session/update' &&
              update.sessionUpdate === 'available_commands_update'
            ) {
              clearTimeout(timer)

              resolve(
                Array.isArray(update.availableCommands)
                  ? update.availableCommands.map(acpObject)
                  : [],
              )
            }
          },
        )
      })

      await connection.process.request('session/new', {
        cwd,
        mcpServers: [...computerUseAcpServers(), ...pluginAcpServers()],
        ...(this.driver.sessionMeta ? { _meta: this.driver.sessionMeta } : {}),
      })
      const entries = await commands

      return {
        skills: entries
          .filter(
            (entry) =>
              typeof entry.name === 'string' &&
              entry.name !== 'compact' &&
              new RegExp('^[\\w.:-]+$').test(entry.name),
          )
          .map((entry) => ({
            name: String(entry.name),
            displayName: String(entry.name),
            description: String(entry.description || ''),
            path: '',
            enabled: true,
            command: String(entry.name),
          })),
        errors: entries.length ? [] : ['当前 CLI 尚未提供命令与技能目录'],
      }
    } finally {
      clearTimeout(timer)

      connection.process.close()
    }
  }

  /** 读取当前轮次。
   * @param threadId ACP 会话标识。
   */
  active(threadId: string) {
    return this.tasks.get(threadId)
  }

  /** 返回正在执行任务的会话所使用的独立 CLI PID。
   * @param threadId 原生会话标识。
   */
  activeProcessId(threadId: string) {
    return this.tasks.has(threadId)
      ? this.connections.get(threadId)?.process.pid
      : undefined
  }

  /** 判断独立接入是否仍有后台任务。 */
  busy() {
    return this.tasks.size > 0
  }

  /** 返回供断线恢复展示的待审批列表。
   * @param threadId ACP 会话标识。
   */
  approvals(threadId: string) {
    return [...this.permissions.values()]
      .filter((entry) => entry.approval.threadId === threadId)
      .map((entry) => entry.approval)
  }

  /** Return pending questions when the phone reconnects.
   * @param threadId Owned conversation identifier.
   */
  inputs(threadId: string) {
    return [...this.questions.values()]
      .filter((entry) => entry.request.threadId === threadId)
      .map((entry) => entry.request)
  }

  /** Answer exactly the still-pending CLI question using the existing mobile action.
   * @param threadId Conversation owning the request.
   * @param id Public question request ID.
   * @param answers User-selected or typed answers.
   */
  respondInput(threadId: string, id: string, answers: unknown) {
    const pending = this.questions.get(id)

    if (
      !pending ||
      pending.request.threadId !== threadId ||
      pending.request.turnId !== this.tasks.get(threadId)?.turn.id
    ) {
      throw new Error('问题已失效或不属于当前会话')
    }

    pending.connection.process.respond(pending.rpcId, pending.answer(answers))

    this.questions.delete(id)

    this.emit('event', 'input.resolved', { threadId, id })

    return { resolved: true }
  }

  /** 验证模型和当前 ACP 没有开放的额外档位。
   * @param model 请求的实际模型 ID。
   * @param effort 请求的推理强度。
   * @param fast 是否要求 Fast 档位。
   */
  validateSettings(model: unknown, effort: unknown, fast: unknown) {
    if (
      (model !== undefined &&
        (typeof model !== 'string' ||
          !this.models.some((entry) => entry.id === model))) ||
      (effort !== undefined &&
        effort !== '' &&
        (typeof effort !== 'string' ||
          !this.models
            .find(
              (entry) =>
                entry.id === model || (model === undefined && entry.isDefault),
            )
            ?.efforts.includes(effort))) ||
      (fast !== undefined && fast !== false)
    ) {
      throw new Error(
        `${this.driver.label} 模型设置无效：推理档位或 Fast 未由当前 CLI 提供`,
      )
    }
  }

  /** 建立或恢复原始 ACP 会话，失败时保留 ID，不创建无上下文的新会话。
   * @param session 当前项目中已验证的会话。
   */
  private async ensure(session: AcpSession) {
    if (this.closed) {
      throw new Error(`${this.driver.label} 代理已关闭`)
    }

    const existing = this.connections.get(session.id)

    if (existing) {
      await existing.ready

      return existing
    }

    if (this.connections.size >= 8) {
      const idle = [...this.connections.keys()].find(
        (id) => !this.tasks.has(id),
      )

      if (!idle) {
        throw new Error(
          `${this.driver.label} 同时运行的会话过多，请先结束部分任务`,
        )
      }

      this.connections.get(idle)!.process.close()
    }

    const connection = this.connection(session.cwd)

    this.connections.set(session.id, connection)

    connection.process.on('closed', (reason: string) => {
      if (this.connections.get(session.id) === connection) {
        this.connections.delete(session.id)
        const task = this.tasks.get(session.id)

        if (task) {
          this.finish(task, task.stopping ? 'interrupted' : 'failed', reason)
        }
      }
    })

    connection.ready = (async () => {
      await this.handshake(connection)

      connection.process.removeAllListeners('request')

      connection.process.on(
        'request',
        (id: RpcId, method: string, params: AcpFrame) =>
          this.permission(
            this.sessions.get(session.id),
            connection,
            id,
            method,
            params,
          ),
      )

      connection.process.on(
        'notification',
        (method: string, params: AcpFrame) => {
          session = this.sessions.get(session.id)

          if (
            method !== 'session/update' &&
            method !== this.driver.sessionUpdateMethod
          ) {
            return
          }

          if (
            connection.sessionId &&
            params.sessionId !== connection.sessionId
          ) {
            connection.process.close(
              `${this.driver.label} 返回了不同的会话标识`,
            )

            return
          }

          const task = this.tasks.get(session.id)
          const update = acpObject(params.update)

          this.updateContext(session, params)

          if (method !== 'session/update') {
            return
          }

          if (update.sessionUpdate === 'config_option_update') {
            connection.metadata.configOptions = update.configOptions

            this.metadata(connection.metadata)
          }

          if (
            update.sessionUpdate === 'usage_update' &&
            typeof update.used === 'number' &&
            Number.isFinite(update.used) &&
            update.used >= 0 &&
            typeof update.size === 'number' &&
            Number.isFinite(update.size) &&
            update.size > 0
          ) {
            session.context = {
              usedTokens: update.used,
              contextWindow: update.size,
              updatedAt: Date.now(),
            }

            this.sessions.save(session)

            this.emit('event', 'thread.context', {
              threadId: session.id,
              context: session.context,
            })
          }

          // session/load 的回放不会重复写入本地历史。
          if (task?.streaming && connection.sessionId) {
            task.events.receive(update)
          }
        },
      )

      if (
        session.acpSessionId &&
        connection.capabilities.loadSession !== true
      ) {
        throw new Error(
          `当前 ${this.driver.label} CLI 不支持恢复原会话，请更新 CLI 或创建新会话`,
        )
      }

      connection.metadata = await connection.process.request(
        session.acpSessionId ? 'session/load' : 'session/new',
        {
          ...(session.acpSessionId ? { sessionId: session.acpSessionId } : {}),
          cwd: session.cwd,
          mcpServers: [
            ...computerUseAcpServers(process.platform, session.id),
            ...pluginAcpServers(),
          ],
          ...(this.driver.sessionMeta
            ? { _meta: this.driver.sessionMeta }
            : {}),
        },
      )

      const id = session.acpSessionId || connection.metadata.sessionId

      if (typeof id !== 'string' || !id) {
        throw new Error(`${this.driver.label} 未返回有效的 ACP 会话标识`)
      }

      connection.sessionId = id

      session.acpSessionId = id

      this.sessions.save(session)

      await this.configurePermissions(connection, session)

      this.metadata(connection.metadata)
    })()

    try {
      await connection.ready

      return connection
    } catch (cause) {
      connection.process.close(
        cause instanceof Error
          ? cause.message
          : `${this.driver.label} 会话初始化失败`,
      )

      throw cause
    }
  }

  /** 发送新一轮输入，立即返回轮次，后续结果通过事件通知。
   * @param session 已验证归属的会话。
   * @param text 用户输入文本。
   * @param files 由附件仓库验证的电脑文件。
   * @param model 账号实际提供的模型 ID。
   * @param effort 当前模型实际支持的推理档位。
   * @param compact 是否请求独立压缩操作。
   * @param memory 本轮提示词分类的记忆上下文。
   * @param knowledgeContext 首次输入的本地检索摘录。
   */
  start(
    session: AcpSession,
    text: string,
    files: StoredAttachment[],
    model?: string,
    effort?: string,
    compact = false,
    memory?: string,
    knowledgeContext?: string,
  ) {
    if (compact) {
      throw new Error(`当前 ${this.driver.label} CLI 不支持独立压缩`)
    }

    if (this.closed || this.tasks.has(session.id)) {
      throw new Error(`${this.driver.label} 代理已关闭或当前会话仍在执行`)
    }

    const turn: RemoteTurn = {
      id: randomUUID(),
      status: 'inProgress',
      startedAt: Date.now(),
      items: [
        {
          id: randomUUID(),
          type: 'userMessage',
          text,
          attachments: files.map(({ id, name, size, mime, kind }) => ({
            id,
            name,
            size,
            mime,
            kind,
          })),
        },
      ],
    }
    const task: Task = {
      session,
      turn,
      memory,
      stopping: false,
      streaming: false,
      events: new AcpEvents(
        session.id,
        turn,
        (action, payload) => this.emit('event', action, payload),
        (item, update, name, input) =>
          this.computerUse?.record({
            projectId: session.projectId,
            threadId: session.id,
            turnId: turn.id,
            item,
            content: update,
            name,
            arguments: input,
          }),
      ),
    }

    session.turns.push(turn)

    session.running = true

    session.updatedAt = Math.floor(Date.now() / 1000)

    const previousName = session.name

    if (session.name === '新会话') {
      session.name = conversationTitle({ turns: session.turns })
    }

    try {
      this.sessions.save(session)
    } catch (cause) {
      session.turns.pop()

      session.running = false

      session.name = previousName

      throw cause
    }

    this.tasks.set(session.id, task)

    if (session.name !== previousName) {
      this.emit('event', 'thread.renamed', {
        projectId: session.projectId,
        threadId: session.id,
        name: session.name,
      })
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

    void this.run(task, text, files, model, effort, knowledgeContext).catch(
      (cause) => {
        const message = cause instanceof Error ? cause.message : String(cause)

        this.finish(
          task,
          task.stopping ? 'interrupted' : 'failed',
          this.driver.taskError?.(message) || message,
        )
      },
    )

    return structuredClone(turn)
  }

  /** 新建、恢复和切换权限后的首轮都使用当前会话权限。
   * @param connection 当前会话的 CLI 连接。
   * @param session 已保存的会话权限。
   */
  private async configurePermissions(
    connection: Connection,
    session: AcpSession,
  ) {
    if (this.driver.clientPermissions) {
      return
    }

    const mode =
      session.permissionMode === 'ask' ? 'default' : this.driver.defaultMode

    if (mode && mode !== connection.permissionMode) {
      await connection.process.request('session/set_mode', {
        sessionId: connection.sessionId,
        modeId: mode,
      })

      connection.permissionMode = mode
    }
  }

  /** 完成会话初始化、模型设置和 ACP 长请求。
   * @param task 当前拥有执行权的任务。
   * @param text 用户输入。
   * @param files 校验过的电脑附件。
   * @param model 请求的模型 ID。
   * @param effort 请求的推理档位。
   * @param knowledgeContext 当前输入的本地检索摘录。
   */
  private async run(
    task: Task,
    text: string,
    files: StoredAttachment[],
    model?: string,
    effort?: string,
    knowledgeContext?: string,
  ): Promise<void> {
    const connection = await this.ensure(task.session)

    await this.configurePermissions(connection, task.session)

    if (task.stopping || this.tasks.get(task.session.id) !== task) {
      this.finish(task, 'interrupted')

      return
    }

    const option = this.modelOption(connection.metadata)

    if (
      model &&
      model !== 'default' &&
      (option
        ? option.currentValue
        : acpObject(connection.metadata.models).currentModelId) !== model
    ) {
      if (option) {
        const result = await connection.process.request(
          'session/set_config_option',
          {
            sessionId: connection.sessionId,
            configId: option.id,
            value: model,
          },
        )

        connection.metadata = { ...connection.metadata, ...result }

        this.metadata(connection.metadata)
      } else {
        await connection.process.request('session/set_model', {
          sessionId: connection.sessionId,
          modelId: model,
        })

        acpObject(connection.metadata.models).currentModelId = model
      }
    }

    const prompt: AcpFrame[] = []

    if (effort) {
      const thought = this.thoughtOption(connection.metadata)

      if (
        !thought ||
        !this.optionValues(thought).some((option) => option.value === effort)
      ) {
        throw new Error('当前模型未提供所选推理档位，请刷新模型设置')
      }

      if (thought.currentValue !== effort) {
        const result = await connection.process.request(
          'session/set_config_option',
          {
            sessionId: connection.sessionId,
            configId: thought.id,
            value: effort,
          },
        )

        connection.metadata = { ...connection.metadata, ...result }
      }
    }

    const instructions = computerUseInstructions(
      [task.session.instructions, task.memory, knowledgeContext]
        .filter(Boolean)
        .join('\n\n'),
    )

    if (instructions && !text.startsWith('/')) {
      prompt.push({
        type: 'text',
        text: '当前任务的偏好与可用能力：\n' + instructions,
      })
    }

    if (text) {
      prompt.push({ type: 'text', text })
    }

    for (const file of files) {
      if (file.kind === 'image') {
        if (
          acpObject(connection.capabilities.promptCapabilities).image !== true
        ) {
          throw new Error(`当前 ${this.driver.label} CLI 未声明支持图片输入`)
        }

        prompt.push({
          type: 'image',
          mimeType: file.mime,
          data: readFileSync(file.path).toString('base64'),
        })
      } else {
        prompt.push({
          type: 'text',
          text:
            '用户附件 ' +
            JSON.stringify(file.name) +
            '，电脑上的绝对路径：' +
            JSON.stringify(file.path),
        })
      }
    }

    if (task.stopping || this.tasks.get(task.session.id) !== task) {
      this.finish(task, 'interrupted')

      return
    }

    task.streaming = true

    const result = await connection.process.request(
      'session/prompt',
      { sessionId: connection.sessionId, prompt },
      0,
    )

    this.updateContext(task.session, result)
    const reason = String(result.stopReason || '')

    if (!task.stopping && task.steering) {
      const pending = task.steering

      task.steering = undefined

      clearTimeout(task.stopTimer)

      task.stopTimer = undefined

      const item = {
        id: randomUUID(),
        type: 'userMessage',
        text: pending.text,
        attachments: pending.files.map(({ id, name, size, mime, kind }) => ({
          id,
          name,
          size,
          mime,
          kind,
        })),
      }

      task.turn.items.push(item)

      this.sessions.save(task.session)

      this.emit('event', 'turn.item', {
        threadId: task.session.id,
        turnId: task.turn.id,
        item,
      })

      task.events = new AcpEvents(
        task.session.id,
        task.turn,
        (action, payload) => this.emit('event', action, payload),
        (item, update, name, input) =>
          this.computerUse?.record({
            projectId: task.session.projectId,
            threadId: task.session.id,
            turnId: task.turn.id,
            item,
            content: update,
            name,
            arguments: input,
          }),
      )

      return this.run(
        task,
        pending.text,
        pending.files,
        undefined,
        undefined,
        pending.knowledgeContext,
      )
    }

    if (task.stopping || reason === 'cancelled') {
      this.finish(task, 'interrupted')
    } else if (reason === 'end_turn') {
      this.finish(task, 'completed')
    } else {
      this.finish(
        task,
        'failed',
        `${this.driver.label} 提前结束任务：` + (reason || '缺少 stopReason'),
      )
    }
  }

  /** 使用提供商明确返回的上下文 Token 数，缺失窗口时保留未知状态。
   * @param session 当前响应归属的会话。
   * @param frame 提供商的会话通知或任务响应。
   */
  private updateContext(session: AcpSession, frame: AcpFrame) {
    const usage = this.driver.contextUsage?.(frame)
    const usedTokens = usage?.usedTokens ?? session.context?.usedTokens
    const contextWindow =
      usage?.contextWindow ?? session.context?.contextWindow ?? null

    if (
      usedTokens === undefined ||
      (usedTokens === session.context?.usedTokens &&
        contextWindow === session.context?.contextWindow)
    ) {
      return
    }

    session.context = {
      usedTokens,
      contextWindow,
      updatedAt: Date.now(),
    }

    this.sessions.save(session)

    this.emit('event', 'thread.context', {
      threadId: session.id,
      context: session.context,
    })
  }

  /** Cancel the current model step and continue the same remote turn with explicit new input.
   * @param threadId Conversation owning the running task.
   * @param expectedTurnId Exact turn observed by the phone.
   * @param text Steering instructions.
   * @param files Retained steering attachments.
   * @param knowledgeContext Excerpts for this steering input.
   */
  steer(
    threadId: string,
    expectedTurnId: string,
    text: string,
    files: StoredAttachment[],
    knowledgeContext?: string,
  ) {
    const task = this.tasks.get(threadId)
    const connection = this.connections.get(threadId)

    if (
      !task ||
      task.turn.id !== expectedTurnId ||
      task.stopping ||
      task.steering ||
      !task.streaming ||
      !connection?.sessionId
    ) {
      throw new Error('当前任务已变化或引导尚未准备好，请稍后重试')
    }

    task.steering = { text, files, knowledgeContext }

    task.stopTimer = setTimeout(
      () => connection.process.close('引导取消超时，请检查会话后重试'),
      5000,
    )

    this.clearPermissions(threadId)

    try {
      connection.process.notify('session/cancel', {
        sessionId: connection.sessionId,
      })
    } catch (cause) {
      clearTimeout(task.stopTimer)

      task.steering = undefined

      throw cause
    }

    return { turnId: task.turn.id }
  }

  /** 按当前会话权限自动允许或展示工具审批，业务问题仍由用户回答。
   * @param session 权限请求所属会话。
   * @param connection 请求来源连接。
   * @param rpcId 原始 ACP 请求标识。
   * @param method 代理端调用的方法。
   * @param params 原始请求参数。
   */
  private permission(
    session: AcpSession,
    connection: Connection,
    rpcId: RpcId,
    method: string,
    params: AcpFrame,
  ) {
    if (
      method === 'elicitation/create' ||
      method === this.driver.questionMethod
    ) {
      const task = this.tasks.get(session.id)

      if (!task || task.stopping || params.sessionId !== connection.sessionId) {
        connection.process.respond(
          rpcId,
          method === this.driver.questionMethod
            ? { outcome: 'cancelled' }
            : { action: 'cancel' },
        )

        return
      }

      try {
        const id = randomUUID()
        const question = (
          method === this.driver.questionMethod
            ? this.driver.question!
            : acpQuestion
        )(id, params, session.id, task.turn.id)

        this.questions.set(id, { ...question, connection, rpcId })

        this.emit('event', 'input.request', question.request)
      } catch {
        connection.process.respond(rpcId, {}, true)
      }

      return
    }

    if (method !== 'session/request_permission') {
      connection.process.respond(rpcId, {}, true)

      return
    }

    const task = this.tasks.get(session.id)

    if (!task || task.stopping || params.sessionId !== connection.sessionId) {
      connection.process.respond(rpcId, { outcome: { outcome: 'cancelled' } })

      return
    }

    const tool = acpObject(params.toolCall)
    const permissionOptions = Array.isArray(params.options)
      ? params.options.map(acpObject)
      : []

    if (
      tool.title === 'AskUserQuestion' ||
      permissionOptions.some((option) =>
        new RegExp('^q\\d+_opt_').test(String(option.optionId)),
      )
    ) {
      const id = randomUUID()
      const options = permissionOptions.filter(
        (option) =>
          option.kind === 'allow_once' &&
          typeof option.optionId === 'string' &&
          typeof option.name === 'string',
      )
      const text = (Array.isArray(tool.content) ? tool.content : [])
        .map(acpObject)
        .map((part) => acpObject(part.content))
        .filter((part) => part.type === 'text')
        .map((part) => String(part.text || ''))
        .join('\n')
      const request = inputRequest(id, {
        threadId: session.id,
        turnId: task.turn.id,
        itemId: String(tool.toolCallId || id),
        questions: [
          {
            id: 'question',
            header: '问题',
            question: text || '请选择',
            options: options.map((option) => ({
              label: String(option.name),
              description: '',
            })),
          },
        ],
      })

      this.questions.set(id, {
        request,
        connection,
        rpcId,
        cancel: () => ({ outcome: { outcome: 'cancelled' } }),
        answer: (input) => {
          const label = inputAnswers(request, input).question.answers[0]

          if (!label) {
            return { outcome: { outcome: 'cancelled' } }
          }

          const selected = options.find((option) => option.name === label)

          if (!selected) {
            throw new Error('请选择 CLI 提供的有效选项')
          }

          return {
            outcome: { outcome: 'selected', optionId: selected.optionId },
          }
        },
      })

      this.emit('event', 'input.request', request)

      return
    }

    if (task.session.permissionMode !== 'ask') {
      const allowed =
        permissionOptions.find(
          (option) =>
            option.kind === 'allow_once' && typeof option.optionId === 'string',
        ) ||
        permissionOptions.find(
          (option) =>
            option.kind === 'allow_always' &&
            typeof option.optionId === 'string',
        )

      if (!allowed) {
        connection.process.respond(rpcId, { outcome: { outcome: 'cancelled' } })

        this.finish(
          task,
          'failed',
          'CLI 未提供允许执行的权限选项，请检查电脑端策略配置',
        )

        return
      }

      connection.process.respond(rpcId, {
        outcome: { outcome: 'selected', optionId: allowed.optionId },
      })

      return
    }

    const approval: RemoteApproval = {
      id: randomUUID(),
      threadId: session.id,
      turnId: task.turn.id,
      kind: ['edit', 'delete', 'move'].includes(String(tool.kind))
        ? 'file'
        : 'command',
      description: [
        String(tool.title || `${this.driver.label} 请求执行工具`),
        tool.rawInput === undefined
          ? ''
          : JSON.stringify(tool.rawInput, null, 2).slice(0, 20000),
      ]
        .filter(Boolean)
        .join('\n'),
    }

    this.permissions.set(approval.id, {
      approval,
      connection,
      rpcId,
      options: permissionOptions,
    })

    this.emit('event', 'approval.request', approval)
  }

  /** 使用代理提供的一次性选项回应审批，拒绝不存在或过期的决定。
   * @param threadId 已验证归属的会话。
   * @param id 手机收到的审批 ID。
   * @param decision accept 或 decline。
   */
  respond(threadId: string, id: string, decision: unknown) {
    const pending = this.permissions.get(id)

    if (
      !pending ||
      pending.approval.threadId !== threadId ||
      pending.approval.turnId !== this.tasks.get(threadId)?.turn.id ||
      !['accept', 'decline'].includes(String(decision))
    ) {
      throw new Error(`${this.driver.label} 审批已失效或决定无效`)
    }

    const selected = pending.options.find(
      (option) =>
        option.kind === (decision === 'accept' ? 'allow_once' : 'reject_once'),
    )

    if (
      decision === 'accept' &&
      (!selected || typeof selected.optionId !== 'string')
    ) {
      throw new Error(
        `${this.driver.label} 没有提供一次性允许选项，不能授予持续权限`,
      )
    }

    pending.connection.process.respond(pending.rpcId, {
      outcome: selected
        ? { outcome: 'selected', optionId: selected.optionId }
        : { outcome: 'cancelled' },
    })

    this.permissions.delete(id)

    this.emit('event', 'approval.resolved', { threadId, id })

    return { resolved: true }
  }

  /** 发送 ACP 取消通知，CLI 不回应时结束本会话的进程。
   * @param threadId 会话标识。
   * @param turnId 手机确认正在中断的轮次。
   */
  interrupt(threadId: string, turnId: string) {
    const task = this.tasks.get(threadId)

    if (!task || task.turn.id !== turnId) {
      throw new Error(`${this.driver.label} 任务已结束或轮次已变化`)
    }

    task.stopping = true

    task.steering = undefined

    this.clearPermissions(threadId)
    const connection = this.connections.get(threadId)

    if (connection?.sessionId) {
      connection.process.notify('session/cancel', {
        sessionId: connection.sessionId,
      })
    }

    if (!task.stopTimer) {
      task.stopTimer = setTimeout(() => {
        connection?.process.close(
          `${this.driver.label} 取消超时，已停止当前会话进程`,
        )

        this.finish(task, 'interrupted')
      }, 5000)
    }

    return { interrupted: true }
  }

  /** 取消剩余权限请求，并同步清理手机上的审批卡片。
   * @param threadId 会话标识。
   */
  private clearPermissions(threadId: string) {
    for (const [id, question] of this.questions) {
      if (question.request.threadId === threadId) {
        try {
          question.connection.process.respond(
            question.rpcId,
            question.cancel?.() || { action: 'cancel' },
          )
        } catch {
          // Process cleanup also releases the CLI-side request.
        }

        this.questions.delete(id)

        this.emit('event', 'input.resolved', { threadId, id })
      }
    }

    for (const [id, pending] of this.permissions) {
      if (pending.approval.threadId !== threadId) {
        continue
      }

      try {
        pending.connection.process.respond(pending.rpcId, {
          outcome: { outcome: 'cancelled' },
        })
      } catch {
        // 连接关闭时待处理请求已由进程生命周期拒绝。
      }

      this.permissions.delete(id)

      this.emit('event', 'approval.resolved', { threadId, id })
    }
  }

  /** 保存完整终态后发布事件，存储失败会明确上报并停止该连接。
   * @param task 本实例拥有的任务。
   * @param status completed、failed 或 interrupted。
   * @param error 可展示的失败原因。
   */
  private finish(task: Task, status: string, error?: string) {
    if (this.tasks.get(task.session.id) !== task) {
      return
    }

    clearTimeout(task.stopTimer)

    this.tasks.delete(task.session.id)

    this.clearPermissions(task.session.id)

    task.turn.status = status

    task.turn.completedAt = Date.now()

    task.turn.durationMs =
      task.turn.completedAt - (task.turn.startedAt || task.turn.completedAt)

    task.turn.error = error

    task.session.running = false

    task.session.updatedAt = Math.floor(Date.now() / 1000)

    try {
      this.sessions.save(task.session)
    } catch (cause) {
      task.turn.status = 'failed'

      task.turn.error =
        `${this.driver.label} 历史保存失败：` +
        (cause instanceof Error ? cause.message : String(cause))

      this.connections.get(task.session.id)?.process.close(task.turn.error)
    }

    this.emit('event', 'turn.completed', {
      threadId: task.session.id,
      turn: structuredClone(task.turn),
    })

    this.emit('event', 'thread.status', {
      threadId: task.session.id,
      turnId: task.turn.id,
      status: task.turn.status,
      running: false,
    })
  }

  /** 退出账号前释放空闲连接，避免后续会话复用旧账号的授权。 */
  async resetAuthentication() {
    if (this.busy() || this.initializing) {
      throw new Error('请先结束当前 CLI 任务再退出登录')
    }

    for (const connection of this.connections.values()) {
      connection.process.close()
    }

    this.connections.clear()

    await this.waitForExit()

    this.models = []

    this.modelSettings.clear()

    this.modelsExpireAt = 0
  }

  /** 关闭当前模块拥有的所有进程，保留已完成的历史。 */
  close() {
    this.closed = true

    this.initializing?.close()

    for (const task of this.tasks.values()) {
      task.stopping = true

      this.finish(task, 'interrupted', `${this.driver.label} 代理已关闭`)
    }

    for (const connection of this.connections.values()) {
      connection.process.close()
    }

    for (const process of this.processes) {
      process.close()
    }

    this.connections.clear()
  }

  /** 等待本模块创建的操作系统进程完成退出，供关闭与测试清理使用。 */
  async waitForExit() {
    await Promise.all([...this.processes].map((process) => process.exited))
  }
}
