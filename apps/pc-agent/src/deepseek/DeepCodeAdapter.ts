import { EventEmitter } from 'node:events'
import { miniMaxEfforts } from '../api/modelEfforts'
import { pluginServers } from '../../../../packages/plugin-harness/src/cli'
import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  RemoteItem,
  RemoteModel,
  RemoteTurn,
} from '@coder/protocol/remote'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import { AcpSessions, type AcpSession } from '../acp/AcpSessions'
import { directApiFetch } from '../api/directFetch'
import type { ComputerUseRecords } from '../services/ComputerUseRecords'
import {
  computerUseInstructions,
  computerUseServers,
} from '../config/computerUse'
import type { StoredAttachment } from '../services/AttachmentStore'
import {
  deepcodeAccount,
  deepcodeBinary,
  deepcodeSettings,
  officialDeepSeek,
  type DeepCodeConfiguration,
} from './config'
import {
  nativeMessages,
  nativeSessions,
  type NativeSession,
} from './DeepCodeHistory'

interface Task {
  session: AcpSession
  turn: RemoteTurn
  child: ChildProcessWithoutNullStreams
  timer?: ReturnType<typeof setInterval>
  seen: Set<string>
  stdout: string
  stderr: string
  stopping: boolean
  model: string
  structured: boolean
  compactionId?: string
  compacting?: boolean
  manualCompaction: boolean
}

const runner = fileURLToPath(
  new URL('../../../../scripts/deepcode-runner.mjs', import.meta.url),
)

/** Run Deep Code's published exec/resume interface with isolated native conversations. */
export class DeepCodeAdapter extends EventEmitter {
  computerUse?: ComputerUseRecords
  readonly driver = { provider: 'deepseek' as const, label: 'Deep Code' }
  private tasks = new Map<string, Task>()
  private models: RemoteModel[] = []
  private contextWindows = new Map<string, number>()
  private closed = false
  private coreAvailable = false

  /** Connect CLI configuration to the shared remote conversation repository.
   * @param configuration Dedicated executable, credentials and native history.
   * @param sessions Remote conversation repository, separate from other CLIs.
   * @param request Injectable model discovery HTTP client.
   */
  constructor(
    private configuration: DeepCodeConfiguration,
    readonly sessions: AcpSessions,
    private request: typeof fetch = directApiFetch,
  ) {
    super()
  }

  /** Verify the installed CLI and discover the configured provider's actual models. */
  async initialize() {
    if (this.closed) {
      throw new Error('Deep Code 代理已关闭')
    }

    const program = deepcodeBinary(this.configuration.environment)
    const result = await promisify(execFile)(
      program.binary,
      [...program.binaryArgs, '--version'],
      {
        timeout: 10000,
        windowsHide: true,
        env: this.configuration.environment,
      },
    )

    if (!new RegExp('\\b\\d+\\.\\d+\\.\\d+\\b').test(result.stdout)) {
      throw new Error('无法识别 Deep Code 版本，请检查安装')
    }

    try {
      const probe = await promisify(execFile)(
        process.execPath,
        [runner, 'probe', program.binaryArgs[0] || program.binary],
        {
          timeout: 10000,
          windowsHide: true,
          env: this.configuration.environment,
        },
      )

      this.coreAvailable = JSON.parse(probe.stdout).compact === true
    } catch {
      // 旧版仍沿用原生 exec；不向界面声明无法调用的压缩能力。
      this.coreAvailable = false
    }

    const account = deepcodeAccount(this.configuration)

    if (!account.key) {
      throw new Error('请先填写 DeepSeek API Key')
    }

    let entries: Record<string, unknown>[] = [{ id: account.model }]

    if (officialDeepSeek(account.baseUrl)) {
      const response = await this.request('https://api.deepseek.com/models', {
        headers: { Authorization: 'Bearer ' + account.key },
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      })

      if (!response.ok) {
        throw new Error('DeepSeek 模型读取失败，请检查 API Key 或网络')
      }

      const data = (await response.json()) as {
        data?: Record<string, unknown>[]
      }

      if (
        !Array.isArray(data.data) ||
        !data.data.some((entry) => typeof entry?.id === 'string')
      ) {
        throw new Error('DeepSeek 未返回有效模型目录')
      }

      entries = data.data
    }

    this.contextWindows.clear()

    this.models = entries
      .filter((entry) => typeof entry?.id === 'string')
      .map((entry) => {
        const id = String(entry.id)
        const effort = entry.effort as
          { supported_levels?: unknown; default_level?: unknown } | undefined
        const efforts = Array.isArray(effort?.supported_levels)
          ? effort.supported_levels.filter(
              (value): value is string =>
                typeof value === 'string' &&
                ['low', 'high', 'max'].includes(value),
            )
          : []

        if (
          typeof entry.context_window === 'number' &&
          entry.context_window > 0
        ) {
          this.contextWindows.set(id, entry.context_window)
        }

        return {
          id,
          name: String(entry.name || id),
          isDefault: id === account.model,
          efforts,
          defaultEffort: efforts.includes(String(effort?.default_level))
            ? String(effort?.default_level)
            : efforts[0] || '',
          ...miniMaxEfforts(id),
        }
      })

    if (!this.models.some((model) => model.isDefault)) {
      this.models[0].isDefault = true
    }
  }

  /** Return only the model capabilities verified during initialization. */
  listModels() {
    return structuredClone(this.models)
  }

  /** 仅在当前安装包的原生压缩接口通过探测后开放手动压缩。 */
  canCompact() {
    return this.coreAvailable
  }

  /** Exec mode cannot query a structured skill catalog. */
  async skills() {
    return { skills: [], errors: ['当前 Deep Code 非交互接口未提供技能目录'] }
  }

  /** Find the active task for reconnect and queue scheduling.
   * @param threadId Remote conversation identifier.
   */
  active(threadId: string) {
    return this.tasks.get(threadId)
  }

  /** 返回当前会话的存活执行进程 PID。
   * @param threadId 原生会话标识。
   */
  activeProcessId(threadId: string) {
    const child = this.tasks.get(threadId)?.child

    return child?.exitCode === null && child.signalCode === null
      ? child.pid
      : undefined
  }

  /** Prevent account changes while native tasks still use the current credentials. */
  busy() {
    return this.tasks.size > 0
  }

  /** Exec mode cannot relay interactive approvals. */
  approvals() {
    return []
  }

  /** Exec mode cannot relay structured user questions. */
  inputs() {
    return []
  }

  /** Reject unsupported approvals without reporting false success. */
  respond(): never {
    throw new Error('Deep Code 非交互模式不支持远程审批，请在电脑终端处理')
  }

  /** Reject unsupported structured answers without losing user input. */
  respondInput(): never {
    throw new Error('Deep Code 非交互模式不支持结构化提问，请在电脑终端处理')
  }

  /** Exec has no live steering protocol; queued follow-up prompts remain available. */
  steer(): never {
    throw new Error('Deep Code 暂不支持执行中引导，请添加到队列或停止后继续')
  }

  /** Reject settings not declared by the current CLI/provider.
   * @param model Requested actual model ID or initial default preference.
   * @param effort Requested reasoning level.
   * @param fast Requested Fast mode.
   */
  validateSettings(model: unknown, effort: unknown, fast: unknown) {
    const selected = this.models.find((entry) =>
      !model || model === 'default' ? entry.isDefault : entry.id === model,
    )

    if (
      !selected ||
      (effort && !selected.efforts.includes(String(effort))) ||
      (fast !== undefined && fast !== false)
    ) {
      throw new Error(
        'Deep Code 模型或推理设置无效，请重新选择；当前不支持 Fast 模式',
      )
    }
  }

  /** Find the exact native session; never silently replace lost history.
   * @param session Owned remote conversation.
   */
  private native(session: AcpSession): NativeSession | undefined {
    const entries = nativeSessions(
      join(this.configuration.cliDirectory, 'conversations', session.id),
    )

    if (
      entries.length > 1 ||
      (session.acpSessionId &&
        !entries.some((entry) => entry.id === session.acpSessionId))
    ) {
      throw new Error(
        'Deep Code 原生会话缺失或不唯一，请检查电脑历史记录后重试',
      )
    }

    return entries[0]
  }

  /** Start one real CLI task, persisting acceptance before returning to the phone.
   * @param session Verified remote conversation and working directory.
   * @param text User task text.
   * @param files Validated uploaded attachments.
   * @param model Model selected from the actual provider catalog.
   * @param effort Supported reasoning effort.
   * @param compact 是否仅压缩已有会话，不提交新用户任务。
   * @param memory 本轮提示词分类的记忆上下文。
   * @param knowledgeContext 本轮本地检索摘录。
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
  ): RemoteTurn {
    if (
      this.closed ||
      this.tasks.has(session.id) ||
      (compact && !this.coreAvailable) ||
      this.tasks.size >= 8
    ) {
      throw new Error('Deep Code 当前无法开始此任务，请先结束已有任务')
    }

    this.validateSettings(model, effort, false)

    if (session.permissionMode === 'ask') {
      throw new Error('当前 Deep Code CLI 不支持远程工具审批')
    }
    const selected = this.models.find((entry) =>
      !model || model === 'default' ? entry.isDefault : entry.id === model,
    )!
    const native = this.native(session)

    if (compact && !native) {
      throw new Error('请先发送一条消息，再压缩上下文')
    }
    const seen = new Set(
      native ? nativeMessages(native).map((entry) => String(entry.id)) : [],
    )
    const home = join(
      this.configuration.cliDirectory,
      'conversations',
      session.id,
    )
    const settings = deepcodeSettings(this.configuration)
    const account = deepcodeAccount(this.configuration)

    mkdirSync(join(home, '.deepcode'), { recursive: true, mode: 0o700 })

    writeFileSync(
      join(home, '.deepcode/settings.json'),
      JSON.stringify({
        ...settings,
        mcpServers: {
          ...settings.mcpServers,
          ...computerUseServers(process.platform, session.id),
          ...pluginServers(),
        },
        permissions: { defaultMode: 'allowAll', allow: [], ask: [], deny: [] },
      }),
      { mode: 0o600 },
    )
    const program = deepcodeBinary(this.configuration.environment)
    const references = files
      .map(
        (file) =>
          '用户附件 ' +
          JSON.stringify(file.name) +
          '，本机绝对路径：' +
          JSON.stringify(file.path),
      )
      .join('\n')
    const prompt = [
      computerUseInstructions(session.instructions),
      memory,
      knowledgeContext,
      text,
      references,
    ]
      .filter(Boolean)
      .join('\n\n')
    const turn: RemoteTurn = {
      id: randomUUID(),
      status: 'inProgress',
      startedAt: Date.now(),
      items: compact
        ? []
        : [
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
    const oldName = session.name

    session.turns.push(turn)

    session.running = true

    session.updatedAt = Math.floor(Date.now() / 1000)

    session.name =
      oldName === '新会话'
        ? conversationTitle({ turns: session.turns })
        : oldName

    try {
      this.sessions.save(session)
    } catch (cause) {
      session.turns.pop()

      session.running = false

      session.name = oldName
      throw cause
    }

    const args = this.coreAvailable
      ? [
          runner,
          compact ? 'compact' : 'run',
          program.binaryArgs[0] || program.binary,
          native?.id || '',
        ]
      : [
          ...program.binaryArgs,
          '--exec',
          '--prompt',
          '请完成标准输入中的用户任务',
          ...(native ? ['--resume', native.id] : []),
        ]
    let child: ChildProcessWithoutNullStreams

    try {
      child = spawn(
        this.coreAvailable ? process.execPath : program.binary,
        args,
        {
          cwd: session.cwd,
          env: {
            ...this.configuration.environment,
            HOME: home,
            USERPROFILE: home,
            DEEPCODE_API_KEY: account.key,
            DEEPCODE_BASE_URL: account.baseUrl,
            DEEPCODE_MODEL: selected.id,
            ...(effort
              ? {
                  DEEPCODE_REASONING_EFFORT: effort,
                  DEEPCODE_THINKING_ENABLED: 'true',
                }
              : {}),
          },
          stdio: 'pipe',
          shell: false,
          windowsHide: true,
          detached: process.platform !== 'win32',
        },
      )
    } catch (cause) {
      turn.status = 'failed'

      turn.error = 'Deep Code 无法启动，请检查安装路径'

      session.running = false

      this.sessions.save(session)
      throw cause
    }

    const task: Task = {
      session,
      turn,
      child,
      seen,
      stdout: '',
      stderr: '',
      stopping: false,
      model: selected.id,
      structured: this.coreAvailable,
      compacting: compact,
      manualCompaction: compact,
    }

    this.tasks.set(session.id, task)

    child.stdout.setEncoding('utf8')

    child.stderr.setEncoding('utf8')

    child.stdout.on('data', (chunk: string) => {
      task.stdout += chunk

      if (task.structured) {
        const lines = task.stdout.split('\n')

        task.stdout = lines.pop() || ''

        for (const line of lines) {
          if (!line.startsWith('CODER_DEEPCODE ')) {
            continue
          }

          try {
            const event = JSON.parse(line.slice('CODER_DEEPCODE '.length))

            if (event.type === 'compacting' && !task.compactionId) {
              task.compacting = true

              task.compactionId = randomUUID()

              this.item(task, {
                id: task.compactionId,
                type: 'contextCompaction',
                text: compact ? '正在压缩上下文' : '正在自动压缩上下文',
                status: 'inProgress',
              })
            }
          } catch {
            // 非协议诊断输出不作为会话内容。
          }
        }
      }

      if (Buffer.byteLength(task.stdout) > 8 * 1024 * 1024) {
        task.stderr = 'Deep Code 输出超过安全上限，请在电脑查看原生会话'

        this.kill(task)
      }
    })

    child.stderr.on('data', (chunk: string) => {
      task.stderr = (task.stderr + chunk).slice(-8000)
    })

    child.stdin.on('error', (error) => {
      task.stderr = 'Deep Code 输入失败：' + error.message
    })

    child.once('error', () =>
      this.finish(task, 'failed', 'Deep Code 无法启动，请检查安装路径'),
    )

    child.once('close', (code) =>
      this.finish(
        task,
        task.stopping ? 'interrupted' : code === 0 ? 'completed' : 'failed',
        task.stopping
          ? undefined
          : code === 0
            ? undefined
            : this.failure(task.stderr, code),
      ),
    )

    task.timer = setInterval(() => {
      try {
        this.sync(task, selected.id)
      } catch {
        /* Native index rewrites may be incomplete; the final read must succeed. */
      }
    }, 600)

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

    if (oldName !== session.name) {
      this.emit('event', 'thread.renamed', {
        projectId: session.projectId,
        threadId: session.id,
        name: session.name,
      })
    }

    child.stdin.end(prompt)

    return structuredClone(turn)
  }

  /** Normalize native errors, retaining permission failures and removing the configured key.
   * @param stderr CLI diagnostic text.
   * @param code Native exit code.
   */
  private failure(stderr: string, code: number | null) {
    const key = deepcodeAccount(this.configuration).key
    const text = key ? stderr.replaceAll(key, '[已隐藏]') : stderr

    return new RegExp('requires user input|permission|confirmation', 'i').test(
      text,
    )
      ? 'Deep Code 需要终端交互，当前非交互接口无法继续。请在电脑终端处理；会话已保留。\n' +
          text.trim()
      : text.trim() || 'Deep Code 执行失败，退出码：' + code
  }

  /** Relay complete native messages, automatic compaction and real context counters.
   * @param task Current process and remote turn.
   * @param model Actual model used by this task.
   */
  private sync(task: Task, model: string) {
    const native = this.native(task.session)

    if (!native) {
      return
    }

    if (task.session.acpSessionId !== native.id) {
      task.session.acpSessionId = native.id

      this.sessions.save(task.session)
    }

    for (const message of nativeMessages(native)) {
      const id = String(message.id)

      if (task.seen.has(id)) {
        continue
      }

      task.seen.add(id)
      const meta = message.meta as Record<string, unknown> | undefined
      const params = message.messageParams as
        Record<string, unknown> | undefined

      if (meta?.isSummary === true) {
        this.item(task, {
          id: task.compactionId || id,
          type: 'contextCompaction',
          text: task.manualCompaction ? '上下文已压缩' : '上下文已自动压缩',
          status: 'completed',
        })

        task.compactionId = undefined

        task.compacting = false

        this.emit('event', 'thread.compacted', { threadId: task.session.id })
      } else if (message.role === 'assistant') {
        if (
          typeof params?.reasoning_content === 'string' &&
          params.reasoning_content
        ) {
          this.item(task, {
            id: id + '-reasoning',
            type: 'reasoning',
            text: params.reasoning_content,
          })
        }

        if (typeof message.content === 'string' && message.content) {
          this.item(task, { id, type: 'agentMessage', text: message.content })
        }
      } else if (message.role === 'tool') {
        const tool = meta?.function as
          { name?: string; arguments?: string } | undefined
        const content = String(message.content || '')
        let result: Record<string, unknown> = {}

        try {
          result = JSON.parse(content) || {}
        } catch {
          /* Native tools may return Markdown instead of JSON. */
        }

        const failed =
          result.isError === true ||
          result.success === false ||
          (typeof result.exitCode === 'number' && result.exitCode !== 0)
        const succeeded = result.success === true || result.exitCode === 0

        const item: RemoteItem = {
          id,
          type: 'mcpToolCall',
          text: [tool?.name || 'Deep Code 工具', tool?.arguments || '', content]
            .filter(Boolean)
            .join('\n\n'),
          ...(failed
            ? { status: 'failed' }
            : succeeded
              ? { status: 'completed' }
              : {}),
        }
        let input: unknown

        try {
          input = JSON.parse(tool?.arguments || '{}')
        } catch {
          input = {}
        }

        this.computerUse?.record({
          projectId: task.session.projectId,
          threadId: task.session.id,
          turnId: task.turn.id,
          item,
          name: tool?.name,
          arguments: input,
          content: result,
          error: failed
            ? String(result.error || result.message || '电脑操作失败')
            : undefined,
        })

        this.item(task, item)
      }
    }

    if (
      typeof native.entry.activeTokens === 'number' &&
      Number.isFinite(native.entry.activeTokens) &&
      native.entry.activeTokens >= 0
    ) {
      const configured = deepcodeSettings(this.configuration).contextWindow
      const window =
        typeof configured === 'number' && configured > 0
          ? configured
          : typeof configured === 'string' &&
              new RegExp('^\\d+(?:\\.\\d+)?[kKmM]$').test(configured)
            ? Number(configured.slice(0, -1)) *
              (new RegExp('m', 'i').test(configured) ? 1048576 : 1024)
            : this.contextWindows.get(model) || null

      task.session.context = {
        usedTokens: native.entry.activeTokens,
        contextWindow: window,
        updatedAt: Date.now(),
      }

      this.emit('event', 'thread.context', {
        threadId: task.session.id,
        context: task.session.context,
      })
    }
  }

  /** Publish a native message through the existing remote UI protocol.
   * @param task Owned remote task.
   * @param item Normalized native message.
   */
  private item(task: Task, item: RemoteItem) {
    const index = task.turn.items.findIndex((entry) => entry.id === item.id)

    if (index < 0) {
      task.turn.items.push(item)
    } else {
      task.turn.items[index] = item
    }

    this.emit('event', 'turn.item', {
      threadId: task.session.id,
      turnId: task.turn.id,
      item,
    })
  }

  /** Persist terminal state before notifying queue scheduling and phone subscribers.
   * @param task Owned task being completed.
   * @param status Native completion, interruption or failure.
   * @param error Safe diagnostic message.
   */
  private finish(task: Task, status: string, error?: string) {
    if (this.tasks.get(task.session.id) !== task) {
      return
    }

    clearInterval(task.timer)

    try {
      this.sync(task, task.model)

      if (status === 'completed' && !task.session.acpSessionId) {
        throw new Error('Deep Code 未保存原生会话，无法确认恢复能力')
      }
    } catch (cause) {
      status = 'failed'

      error = cause instanceof Error ? cause.message : 'Deep Code 会话保存失败'
    }

    if (
      status === 'completed' &&
      !task.structured &&
      task.stdout.trim() &&
      !task.turn.items.some(
        (item) =>
          item.type === 'agentMessage' &&
          item.text.trim() === task.stdout.trim(),
      )
    ) {
      this.item(task, {
        id: randomUUID(),
        type: 'agentMessage',
        text: task.stdout.trim(),
      })
    }

    this.tasks.delete(task.session.id)

    if (task.compactionId) {
      this.item(task, {
        id: task.compactionId,
        type: 'contextCompaction',
        text: error || '上下文压缩已停止',
        status: status === 'completed' ? 'failed' : status,
      })
    }

    const overflow = error?.match(
      new RegExp(
        'maximum context length is\\s+(\\d+)\\s+tokens[\\s\\S]*?requested\\s+(\\d+)\\s+tokens',
        'i',
      ),
    )

    if (
      overflow &&
      Number.isSafeInteger(Number(overflow[1])) &&
      Number.isSafeInteger(Number(overflow[2]))
    ) {
      task.session.context = {
        usedTokens: Number(overflow[2]),
        contextWindow: Number(overflow[1]),
        updatedAt: Date.now(),
      }

      this.emit('event', 'thread.context', {
        threadId: task.session.id,
        context: task.session.context,
      })
    }

    task.turn.status = status

    task.turn.error = error

    task.turn.completedAt = Date.now()

    task.turn.durationMs =
      task.turn.completedAt - (task.turn.startedAt || task.turn.completedAt)

    task.session.running = false

    task.session.updatedAt = Math.floor(Date.now() / 1000)

    try {
      this.sessions.save(task.session)
    } catch {
      task.turn.status = 'failed'

      task.turn.error = 'Deep Code 历史保存失败，请检查电脑磁盘与权限'
    }

    this.emit('event', 'turn.completed', {
      threadId: task.session.id,
      turn: structuredClone(task.turn),
    })

    this.emit('event', 'thread.status', {
      threadId: task.session.id,
      status: task.turn.status,
      running: false,
    })
  }

  /** Terminate only the process tree created for this conversation.
   * @param task Task whose native process must stop.
   */
  private kill(task: Task) {
    const child = task.child

    if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
      return
    }

    if (process.platform === 'win32') {
      const killer = spawn(
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore' },
      )

      killer.once('error', () => child.kill())
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill()
      }
    }
  }

  /** Validate the exact observed turn before stopping it.
   * @param threadId Remote conversation identifier.
   * @param turnId Current remote turn identifier.
   */
  interrupt(threadId: string, turnId: string) {
    const task = this.tasks.get(threadId)

    if (!task || task.turn.id !== turnId) {
      throw new Error('当前 Deep Code 任务已变化')
    }

    task.stopping = true

    this.kill(task)

    return { interrupted: true }
  }

  /** Stop owned processes and retain recoverable native history on shutdown. */
  close() {
    this.closed = true

    for (const task of this.tasks.values()) {
      task.stopping = true

      this.kill(task)

      this.finish(task, 'interrupted', 'Deep Code 代理已关闭')
    }
  }
}
