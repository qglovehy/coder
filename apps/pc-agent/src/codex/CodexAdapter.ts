import { CONVERSATION_SNAPSHOT_LIMIT } from '@coder/protocol/thread'
import { configuredApiModel } from '../api/modelEfforts'
import { codexThreadInstructions, resolveAgentCodexHome } from '../config/codex'
import {
  computerUseServers,
  computerUseSessionScope,
} from '../config/computerUse'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { pluginServers } from '../../../../packages/plugin-harness/src/cli'
import {
  attachmentMarker,
  splitAttachmentText,
} from '@coder/protocol/attachments'
import type { StoredAttachment } from '../services/AttachmentStore'
import { codexKnowledgeContext, codexUserMessage } from './CodexUserMessage'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import type {
  RemoteConversation,
  RemoteItem,
  RemoteTurn,
  RemoteUsage,
  RemoteUsageResetOutcome,
  RemoteUsageResetResult,
  RemoteUsageWindow,
  RemoteSkill,
  RemoteSkillCatalog,
  RemoteModel,
} from '@coder/protocol/remote'
import { CodexRpcClient } from './CodexRpcClient'
import { ApiConnectionStore } from '../api/ApiConnectionStore'
import { readLocalModelCatalog } from '../api/localModels'
import { setTimeout as delay } from 'node:timers/promises'
import { availableResetCredits } from '@coder/protocol/usageResets'
import type { DesktopHistorySync } from '../services/DesktopHistorySync'
import type { DesktopSkills } from '../services/DesktopSkills'
import type {
  CodexItem,
  CodexTurn,
  CodexThread,
  CodexThreadResponse,
  CodexThreadList,
  CodexModelList,
  CodexUsage,
  CodexUsageWindow,
  CodexSkillsList,
} from './types'

export class CodexAdapter {
  private modelCache?: { data: RemoteModel[]; fetchedAt: number }
  private turnModels = new Map<
    string,
    {
      model: string
      effort: string | null
      mode: 'default' | 'plan'
      turnId?: string
    }
  >()
  private modelRequest?: Promise<RemoteModel[]>
  private latestUsage?: RemoteUsage
  private usageRevision = 0
  private usageAccountRevision = 0
  private usageReset?: { before: RemoteUsage; expiresAt: number }
  private canPageHistory = false
  /**
   * 隔离 Codex 原始协议与手机业务协议。
   * @param rpc 用于标准输入输出通信的 Codex RPC 客户端。
   * @param historySync 导入历史的维护器，恢复前保护本地副本。
   * @param desktopSkills CodeR 共享技能与桌面技能目录的注册服务。
   * @param processId 读取当前共享 app-server 的 PID。
   */
  constructor(
    private rpc: CodexRpcClient,
    private historySync?: DesktopHistorySync,
    private desktopSkills?: DesktopSkills,
    readonly processId?: () => number | undefined,
  ) {}

  /** 完成 Codex 初始化握手。 */
  async initialize() {
    this.desktopSkills?.resetRegistration()

    await this.rpc.request('initialize', {
      capabilities: { experimentalApi: true },
      clientInfo: {
        name: 'coder',
        title: 'CodeR',
        version: '0.1.0',
      },
    })

    this.rpc.notify('initialized', {})

    this.canPageHistory = true

    if (this.desktopSkills) {
      await this.listSkills(process.cwd(), true)
    }
  }

  /** 手动刷新列表前立即导入桌面新增会话，保留已有 CLI 修改保护。 */
  async syncDesktopHistory() {
    await this.historySync?.sync()
  }

  /** 关闭空闲会话的旧缓存后覆盖桌面副本，等待完全卸载再复制日志。
   * @param threadId 已校验项目归属且未执行任务的会话。
   */
  async reloadThread(threadId: string) {
    const historySync = this.historySync

    if (!historySync || !(await historySync.hasDesktopThread(threadId))) {
      return false
    }

    await this.rpc.request('thread/unsubscribe', { threadId })
    const deadline = Date.now() + 10_000

    while (true) {
      const loaded = await this.rpc.request<{ data: string[] }>(
        'thread/loaded/list',
      )

      if (!loaded.data.includes(threadId)) {
        break
      }

      if (Date.now() >= deadline) {
        throw new Error(
          '会话缓存尚未关闭，未覆盖桌面历史，请稍后点击获取桌面会话按钮重试',
        )
      }

      await delay(100)
    }

    if ((await historySync.sync(threadId)) !== 1) {
      throw new Error('桌面会话已移除，未覆盖，请刷新聊天列表后重试')
    }

    return true
  }

  /**
   * 分页列出指定目录的会话。
   * @param cwd 由电脑端解析的本地项目目录，省略时发现全部项目。
   * @param cursor 上一页返回的会话游标，首次读取时省略。
   * @param archived 是否只读取已归档会话。
   */
  async threadList(cwd?: string, cursor?: string, archived = false) {
    const result = await this.rpc.request<CodexThreadList>('thread/list', {
      cwd,
      limit: cwd ? 30 : 100,
      cursor: cursor || null,
      sourceKinds: ['cli', 'vscode', 'exec', 'appServer', 'unknown'],
      sortKey: 'updated_at',
      modelProviders: [],
      archived,
    })

    await this.historySync?.decorateThreads(result.data)

    return result
  }

  /**
   * 创建完全访问且不弹出执行审批的会话。
   * @param cwd 由电脑端解析的本地项目目录。
   * @param instructions 手机设置中的个性化提示词。
   */
  async startThread(cwd: string, instructions?: string) {
    const scope = randomUUID()
    const result = await this.rpc.request<CodexThreadResponse>('thread/start', {
      cwd,
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
      developerInstructions: codexThreadInstructions(instructions),
      config: {
        mcp_servers: {
          ...pluginServers(),
          ...computerUseServers(process.platform, scope),
        },
      },
    })

    if (process.platform === 'win32' || process.platform === 'darwin') {
      computerUseSessionScope(result.thread.id, scope)
    }

    this.rememberTurnModel(result)

    return result
  }

  /**
   * 读取存储的会话内容。
   * @param threadId 目标会话标识，用于限制事件订阅和操作范围。
   * @param forceReload 是否采用刚刚强制同步的桌面名称。
   * @param historyLimit 首屏请求的最大轮数，省略时读取完整历史。
   */
  async readThread(
    threadId: string,
    forceReload = false,
    historyLimit?: number,
  ) {
    let result: CodexThreadResponse | undefined

    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const paged = historyLimit !== undefined && this.canPageHistory

        result = await this.rpc.request<CodexThreadResponse>('thread/read', {
          threadId,
          includeTurns: !paged,
        })

        if (paged) {
          try {
            await this.loadHistoryPage(result, historyLimit)
          } catch (cause) {
            if (
              !(cause instanceof Error) ||
              !new RegExp(
                'method not found|unknown (?:method|variant|request)|unrecognized method',
                'i',
              ).test(cause.message)
            ) {
              throw cause
            }

            this.canPageHistory = false

            continue
          }
        }

        break
      } catch (cause) {
        if (
          !(cause instanceof Error) ||
          !new RegExp('rollout at [\\s\\S]* is empty\\b', 'i').test(
            cause.message,
          )
        ) {
          throw cause
        }

        if (attempt === 3) {
          throw new Error(
            '会话文件尚未写入内容，请稍后重试；若一直为空，请新建会话',
            { cause },
          )
        }

        await delay(100 * 2 ** attempt)
      }
    }

    await this.historySync?.decorateThreads([result!.thread], forceReload)

    return result!
  }

  /** 由最新轮次向前读取一页，减少轮数直到符合响应预算。
   * @param result 提供会话元数据并接收该页的结果。
   * @param historyLimit 调用方要求的最大轮数。
   * @param cursor 上一页返回的历史位置。
   */
  private async loadHistoryPage(
    result: CodexThreadResponse,
    historyLimit: number,
    cursor?: string,
  ) {
    let limit = Math.min(historyLimit, 12)
    let itemsView: 'full' | 'summary' | 'notLoaded' = 'full'

    for (;;) {
      try {
        const page = await this.rpc.request<{
          data: CodexTurn[]
          nextCursor: string | null
        }>('thread/turns/list', {
          threadId: result.thread.id,
          cursor,
          limit,
          sortDirection: 'desc',
          itemsView,
        })

        // 生图字节会单独转存为附件，不计入下发给客户端的会话正文大小。
        const history = JSON.stringify(
          page.data,
          function (this: CodexItem, key, value: unknown) {
            return this.type === 'imageGeneration' &&
              key === 'result' &&
              typeof value === 'string'
              ? undefined
              : value
          },
        )

        if (Buffer.byteLength(history) <= 4 * 1024 * 1024) {
          result.thread.turns = page.data.reverse()

          result.historyCursor = page.nextCursor ?? null

          result.historyReduced = itemsView !== 'full'

          return
        }
      } catch (cause) {
        if (
          !(cause instanceof Error) ||
          cause.name !== 'CodexResponseTooLarge'
        ) {
          throw cause
        }
      }

      if (limit > 1) {
        limit = Math.floor(limit / 2)
      } else if (itemsView === 'full') {
        itemsView = 'summary'
      } else if (itemsView === 'summary') {
        itemsView = 'notLoaded'
      } else {
        throw new Error('该轮历史内容超过读取上限，完整记录仍保存在电脑上')
      }
    }
  }

  /** 读取指定会话的更早历史，不恢复运行状态。
   * @param threadId 已打开的会话标识。
   * @param cursor 上一页返回的历史位置。
   * @param historyLimit 调用方要求的最大轮数。
   */
  async readOlderHistory(
    threadId: string,
    cursor: string,
    historyLimit: number,
  ) {
    const result = await this.rpc.request<CodexThreadResponse>('thread/read', {
      threadId,
      includeTurns: false,
    })

    await this.loadHistoryPage(result, historyLimit, cursor)

    return result
  }

  /**
   * 恢复会话并订阅它的后续事件。
   * @param threadId 目标会话标识，用于限制事件订阅和操作范围。
   * @param cwd 由电脑端解析的本地项目目录。
   * @param instructions 手机设置中的个性化提示词，空字符串清除覆盖。
   * @param forceReload 是否采用主动覆盖后的桌面名称。
   * @param permissionMode 当前会话已保存的工具权限。
   * @param recent 已读取的有限历史页，用于只恢复运行状态。
   */
  async resumeThread(
    threadId: string,
    cwd: string,
    instructions?: string,
    forceReload = false,
    permissionMode: 'full' | 'ask' = 'full',
    recent?: CodexThreadResponse,
  ) {
    await this.historySync?.claim(threadId)

    const params = {
      threadId,
      cwd,
      ...(recent ? { excludeTurns: true } : {}),
      sandbox: permissionMode === 'ask' ? 'read-only' : 'danger-full-access',
      approvalPolicy: permissionMode === 'ask' ? 'on-request' : 'never',
      developerInstructions: codexThreadInstructions(instructions),
      config: {
        mcp_servers: {
          ...pluginServers(),
          ...computerUseServers(
            process.platform,
            computerUseSessionScope(threadId),
          ),
        },
      },
    }
    const result = await this.rpc
      .request<CodexThreadResponse>('thread/resume', params)
      .catch(async (cause: unknown) => {
        if (
          !(cause instanceof Error) ||
          cause.message !== `no rollout found for thread id ${threadId}`
        ) {
          throw cause
        }

        // 新会话的历史可能尚未落盘。读取轮次会让 Codex 保存它，再按原设置恢复。
        await this.rpc.request('thread/read', { threadId, includeTurns: true })

        return this.rpc.request<CodexThreadResponse>('thread/resume', params)
      })

    if (recent) {
      result.thread.turns = recent.thread.turns

      result.historyCursor = recent.historyCursor

      result.historyReduced = recent.historyReduced
    }

    await this.historySync?.decorateThreads([result.thread], forceReload)

    this.rememberTurnModel(result)

    return result
  }

  /** 保留 app-server 已选模型，兼容未显式选模型的客户端。
   * @param result 创建或恢复会话的原生响应。
   */
  private rememberTurnModel(result: CodexThreadResponse) {
    if (result.model) {
      this.turnModels.set(result.thread.id, {
        model: result.model,
        effort: result.reasoningEffort ?? null,
        mode: result.collaborationMode?.mode ?? 'default',
      })
    }
  }

  /** 判断 app-server 是否提供了可用于设置本轮指令的模型。
   * @param threadId 已创建或恢复的会话。
   */
  hasTurnModel(threadId: string) {
    return this.turnModels.has(threadId)
  }

  /** 只返回原生回执确认过的指定轮次模型。
   * @param threadId 原生会话编号。
   * @param turnId 上下文通知对应的原生轮次编号。
   */
  contextModel(threadId: string, turnId?: string) {
    const selected = this.turnModels.get(threadId)

    return turnId && selected?.turnId === turnId ? selected.model : undefined
  }

  /**
   * 将手机文本转换为 Codex 的输入数组。
   * @param threadId 目标会话标识，用于限制事件订阅和操作范围。
   * @param text 手机提交的任务文本。
   * @param model 可选模型标识，不传时使用当前会话配置。
   * @param effort 可选思考强度，不传时使用模型默认配置。
   * @param skills 已根据项目技能目录验证的显式技能引用。
   * @param attachments 已由电脑代理验证的本地附件。
   * @param fast 本次任务使用 Fast 或普通速度，省略时兼容旧客户端。
   * @param permissionMode 当前会话已保存的工具权限。
   * @param instructions 本轮立即生效的 CodeR 提示词。
   * @param knowledgeContext 本轮本地检索摘录。
   */
  async startTurn(
    threadId: string,
    text: string,
    model?: string,
    effort?: string,
    skills: RemoteSkill[] = [],
    attachments: StoredAttachment[] = [],
    fast?: boolean,
    permissionMode: 'full' | 'ask' = 'full',
    instructions?: string,
    knowledgeContext?: string,
  ) {
    let serviceTierForTurn: string | undefined

    if (fast === false) {
      serviceTierForTurn = 'default'
    } else if (fast === true) {
      const models = await this.listModels()
      const selected = model
        ? models.find((item) => item.id === model)
        : models.find((item) => item.isDefault)

      if (!selected?.fastServiceTier) {
        throw new Error('所选模型暂不支持 Fast 模式，请关闭 Fast 后重试')
      }

      serviceTierForTurn = selected.fastServiceTier
    }

    const previous = this.turnModels.get(threadId)
    const turnModel = model || previous?.model
    const turnEffort =
      effort ||
      (turnModel === previous?.model ? previous?.effort : null) ||
      null
    const mode = previous?.mode ?? 'default'
    const collaborationMode =
      instructions !== undefined && turnModel
        ? {
            mode,
            settings: {
              model: turnModel,
              reasoning_effort: turnEffort,
              developer_instructions: codexThreadInstructions(
                '本轮以此处的 CodeR 提示词为准，替换历史中的 CodeR 自定义提示词。' +
                  (instructions ? '\n\n' + instructions : ''),
              ),
            },
          }
        : undefined
    const result = await this.rpc.request<{ turn: CodexTurn }>('turn/start', {
      threadId,
      input: this.turnInput(text, skills, attachments, knowledgeContext),
      model,
      effort,
      ...(collaborationMode ? { collaborationMode } : {}),
      ...(serviceTierForTurn ? { serviceTierForTurn } : {}),
      approvalPolicy: permissionMode === 'ask' ? 'on-request' : 'never',
      sandboxPolicy: {
        type: permissionMode === 'ask' ? 'readOnly' : 'dangerFullAccess',
      },
    })

    if (turnModel) {
      this.turnModels.set(threadId, {
        model: turnModel,
        effort: turnEffort,
        mode,
        turnId: result.turn.id,
      })
    }

    return result
  }

  /** 构造普通提交与执行中引导共用的输入。
   * @param text 用户提交的文字。
   * @param skills 已验证的技能引用。
   * @param attachments 已验证的电脑附件。
   * @param knowledgeContext 本轮本地检索摘录。
   */
  private turnInput(
    text: string,
    skills: RemoteSkill[],
    attachments: StoredAttachment[],
    knowledgeContext?: string,
  ) {
    return [
      {
        type: 'text',
        text:
          text +
          (attachments.length
            ? attachmentMarker +
              JSON.stringify(attachments) +
              '\n</coder_attachments>'
            : '') +
          codexKnowledgeContext(knowledgeContext),
      },
      ...attachments
        .filter((item) => item.kind === 'image')
        .map((item) => ({ type: 'localImage', path: item.path })),
      ...skills.map((skill) => ({
        type: 'skill',
        name: skill.name,
        path: skill.path,
      })),
    ]
  }

  /** 向指定活动任务追加输入，不覆盖模型与工作目录。
   * @param threadId 已加载的目标会话。
   * @param expectedTurnId 提交时预期仍在运行的任务。
   * @param text 引导文字。
   * @param skills 已验证的技能引用。
   * @param attachments 已验证的电脑附件。
   * @param knowledgeContext 本轮本地检索摘录。
   */
  steerTurn(
    threadId: string,
    expectedTurnId: string,
    text: string,
    skills: RemoteSkill[],
    attachments: StoredAttachment[],
    knowledgeContext?: string,
  ) {
    return this.rpc.request<{ turnId: string }>('turn/steer', {
      threadId,
      expectedTurnId,
      input: this.turnInput(text, skills, attachments, knowledgeContext),
    })
  }

  /** 读取当前项目可发现的技能，保留禁用状态和扫描错误。
   * @param cwd 电脑端白名单中已解析的项目目录。
   * @param forceReload 是否重新扫描磁盘而非复用 app-server 缓存。
   */
  async listSkills(
    cwd: string,
    forceReload = false,
  ): Promise<RemoteSkillCatalog> {
    let desktop: CodexSkillsList | undefined
    const registrationErrors: string[] = []
    let desktopReady = false

    if (this.desktopSkills) {
      try {
        desktop = await this.desktopSkills.list(cwd)
      } catch (cause) {
        registrationErrors.push(
          '桌面技能同步失败：' +
            (cause instanceof Error ? cause.message : String(cause)),
        )
      }

      try {
        await this.desktopSkills.register(desktop)

        desktopReady = true
      } catch (cause) {
        registrationErrors.push(
          '技能目录注册失败：' +
            (cause instanceof Error ? cause.message : String(cause)),
        )
      }
    }

    const result = await this.rpc.request<CodexSkillsList>('skills/list', {
      cwds: [cwd],
      forceReload: forceReload || !!this.desktopSkills,
    })
    const key = (path: string) =>
      process.platform === 'win32'
        ? path.replace(new RegExp('\\\\', 'g'), '/').toLowerCase()
        : path
    const skills = new Map(
      result.data
        .flatMap((entry) => entry.skills)
        .map((skill) => [key(skill.path), skill]),
    )

    for (const skill of desktop?.data.flatMap((entry) => entry.skills) || []) {
      const existing = skills.get(key(skill.path))

      skills.set(key(skill.path), {
        ...skill,
        enabled:
          skill.enabled &&
          existing?.enabled !== false &&
          (desktopReady || !!existing),
      })
    }

    return {
      skills: [...skills.values()].map((skill) => ({
        name: skill.name,
        displayName: skill.interface?.displayName || skill.name,
        description:
          skill.interface?.shortDescription ||
          skill.shortDescription ||
          skill.description,
        path: skill.path.replace(new RegExp('\\\\', 'g'), '/'),
        enabled: skill.enabled,
      })),
      errors: [
        ...new Set(
          [...result.data, ...(desktop?.data || [])].flatMap((entry) =>
            entry.errors.map((error) => error.message),
          ),
        ),
        ...registrationErrors,
      ],
    }
  }

  /** 修改会话名称。
   * @param threadId 要修改的会话标识。
   * @param name 新会话名称。
   */
  async renameThread(threadId: string, name: string) {
    await this.historySync?.claim(threadId)

    return this.rpc.request('thread/name/set', { threadId, name })
  }

  /** 归档会话，从默认列表移除且保留可恢复记录。
   * @param threadId 要归档的会话标识。
   */
  async archiveThread(threadId: string) {
    await this.historySync?.claim(threadId)

    return this.rpc.request('thread/archive', { threadId })
  }

  /** 将归档副本恢复到代理独立的 Codex 会话目录。
   * @param thread app-server 返回的原生会话及日志位置。
   */
  async unarchiveThread(thread: CodexThread) {
    if (!thread.path || !isAbsolute(thread.path)) {
      throw new Error('无法确认归档副本的位置，请刷新会话列表后重试')
    }
    const home = await realpath(resolveAgentCodexHome())
    const file = await realpath(thread.path)
    const folder = relative(home, file).split(sep)[0]

    if (folder === 'sessions') {
      // 原生副本可能已经恢复，允许重试统一历史的保存。
      return
    }

    if (folder !== 'archived_sessions') {
      throw new Error('该会话日志不在 CodeR 的独立归档目录')
    }

    await this.historySync?.claim(thread.id)

    await this.rpc.request('thread/unarchive', { threadId: thread.id })
  }

  /** 读取真实额度，API Key 等不支持的登录方式返回明确原因。 */
  async readUsage(): Promise<RemoteUsage> {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const revision = this.usageRevision
        const result = await this.rpc.request<CodexUsage>(
          'account/rateLimits/read',
        )
        const usage = this.usage({
          ...result,
          rateLimitResetCredits: result.rateLimitResetCredits ?? null,
        })

        // 本地接收时间不能证明服务端快照更新；发生重置或推送后重新确认。
        if (revision === this.usageRevision && !this.isResetRollback(usage)) {
          return this.rememberUsage(usage)
        }

        if (attempt < 2) {
          await delay(150 * (attempt + 1))
        }
      }

      return {
        ...(this.latestUsage || { buckets: [], fetchedAt: Date.now() }),
        unavailableReason: '额度仍在同步，请稍后刷新',
      }
    } catch (error) {
      return {
        buckets: [],
        fetchedAt: Date.now(),
        rateLimitResetCredits: null,
        unavailableReason:
          error instanceof Error ? error.message : '额度暂不可用',
      }
    }
  }

  /** 使用一次账户重置资格，随后读取实际额度而不是本地推算。
   * @param idempotencyKey 同一次操作及其重试共用的标识。
   * @param creditId 用户确认的重置资格标识，省略时由服务选择。
   */
  async consumeUsageReset(
    idempotencyKey: string,
    creditId?: string,
  ): Promise<RemoteUsageResetResult> {
    const before = this.latestUsage
    const accountRevision = this.usageAccountRevision
    const result = await this.rpc.request<{ outcome: RemoteUsageResetOutcome }>(
      'account/rateLimitResetCredit/consume',
      { idempotencyKey, ...(creditId ? { creditId } : {}) },
    )

    if (
      !['reset', 'alreadyRedeemed', 'nothingToReset', 'noCredit'].includes(
        result.outcome,
      )
    ) {
      throw new Error('Codex 返回了未知的额度重置结果，请重试确认')
    }

    if (
      accountRevision === this.usageAccountRevision &&
      (result.outcome === 'reset' || result.outcome === 'alreadyRedeemed')
    ) {
      this.usageRevision++

      if (
        before &&
        (result.outcome === 'reset' ||
          !this.usageReset ||
          Date.now() >= this.usageReset.expiresAt)
      ) {
        this.usageReset = { before, expiresAt: Date.now() + 30_000 }
      }
    }

    return { outcome: result.outcome, usage: await this.readUsage() }
  }

  /** 接收真实额度通知，重置后出现旧窗口时重新读取确认。
   * @param payload Codex 推送的完整或部分额度快照。
   */
  async updateUsage(payload: CodexUsage): Promise<RemoteUsage> {
    const usage = this.usage(payload)

    if (this.isResetRollback(usage)) {
      return this.readUsage()
    }

    return this.rememberUsage(usage, true)
  }

  /** 断线或切换登录账户时清除上一账户的额度及重置同步保护。 */
  clearUsage() {
    this.latestUsage = undefined

    this.usageReset = undefined

    this.usageRevision++

    this.usageAccountRevision++
  }

  /** 保存已确认的额度，部分推送保留其他额度桶和未携带的重置资格。
   * @param usage 已规范化的真实额度。
   * @param partial 是否来自部分更新通知。
   */
  private rememberUsage(usage: RemoteUsage, partial = false): RemoteUsage {
    const buckets = new Map(
      (partial ? this.latestUsage?.buckets || [] : []).map((bucket) => [
        bucket.id,
        bucket,
      ]),
    )

    for (const bucket of usage.buckets) {
      buckets.set(bucket.id, bucket)
    }

    this.latestUsage = {
      ...usage,
      buckets: [...buckets.values()],
      ...(Object.hasOwn(usage, 'rateLimitResetCredits')
        ? {}
        : { rateLimitResetCredits: this.latestUsage?.rateLimitResetCredits }),
    }

    this.usageRevision++

    return this.latestUsage
  }

  /** 识别短暂同步期内精确回到重置前值的窗口，不限制正常的新用量。
   * @param usage 等待确认的额度快照。
   */
  private isResetRollback(usage: RemoteUsage): boolean {
    const reset = this.usageReset

    if (!reset || Date.now() >= reset.expiresAt) {
      return false
    }

    return usage.buckets.some((bucket) => {
      const before = reset.before.buckets.find((item) => item.id === bucket.id)
      const current = this.latestUsage?.buckets.find(
        (item) => item.id === bucket.id,
      )

      return (['primary', 'secondary'] as const).some((key) => {
        const previous = before?.[key]
        const confirmed = current?.[key]
        const candidate = bucket[key]

        return Boolean(
          previous &&
          confirmed &&
          candidate &&
          confirmed.usedPercent < previous.usedPercent &&
          candidate.usedPercent === previous.usedPercent &&
          candidate.windowDurationMins === previous.windowDurationMins &&
          candidate.resetsAt === previous.resetsAt,
        )
      })
    })
  }

  /** 合并并发目录请求并短期缓存，避免每次 Fast 提交都重复查询模型。 */
  listModels(): Promise<RemoteModel[]> {
    if (this.modelRequest) {
      return this.modelRequest
    }

    if (
      process.env.CODER_LOCAL_MODEL !== '1' &&
      this.modelCache &&
      Date.now() - this.modelCache.fetchedAt < 30_000
    ) {
      return Promise.resolve(this.modelCache.data)
    }

    this.modelRequest = (
      process.env.CODER_LOCAL_MODEL === '1'
        ? Promise.resolve().then(() =>
            readLocalModelCatalog(
              new ApiConnectionStore().get(process.env.CODER_API_CONNECTION_ID),
            ),
          )
        : this.readModels()
    )
      .then((data) => {
        const configured = process.env.CODER_API_MODEL

        if (configured && process.env.CODER_LOCAL_MODEL !== '1') {
          data = [configuredApiModel(configured, data)]
        }

        this.modelCache = { data, fetchedAt: Date.now() }

        return data
      })
      .finally(() => {
        this.modelRequest = undefined
      })

    return this.modelRequest
  }

  /** 读取完整模型目录，限制分页并拒绝重复游标。 */
  private async readModels(): Promise<RemoteModel[]> {
    const models = new Map<string, RemoteModel>()
    const visited = new Set<string>()
    let cursor: string | undefined

    for (let page = 0; page < 20; page++) {
      const result = await this.rpc.request<CodexModelList>('model/list', {
        limit: 100,
        cursor,
      })

      for (const model of result.data) {
        if (model.hidden) {
          continue
        }
        const tier =
          model.serviceTiers?.find(
            (item) => item.id === 'priority' || item.id === 'fast',
          )?.id ||
          (model.additionalSpeedTiers?.includes('fast')
            ? 'priority'
            : undefined)

        models.set(model.model, {
          id: model.model,
          ...(model.contextWindow && { contextWindow: model.contextWindow }),
          name: model.displayName,
          isDefault: model.isDefault,
          defaultEffort: model.defaultReasoningEffort,
          efforts: model.supportedReasoningEfforts.map(
            (effort) => effort.reasoningEffort,
          ),
          ...(tier ? { fastServiceTier: tier } : {}),
        })
      }

      if (!result.nextCursor) {
        return [...models.values()]
      }

      if (visited.has(result.nextCursor)) {
        throw new Error('Codex 模型分页游标重复，请更新 Codex 后重试')
      }

      visited.add(result.nextCursor)

      cursor = result.nextCursor
    }

    throw new Error('Codex 模型目录超过分页上限')
  }

  /**
   * 规范化多额度桶和旧协议的单额度桶。
   * @param payload 当前操作对应的业务参数或通知内容。
   */
  usage(payload: CodexUsage): RemoteUsage {
    const buckets =
      payload.rateLimitsByLimitId &&
      Object.keys(payload.rateLimitsByLimitId).length
        ? Object.values(payload.rateLimitsByLimitId)
        : payload.rateLimits
          ? [payload.rateLimits]
          : []

    /**
     * 校验额度窗口，缺失字段不能当成零使用量。
     * @param value 待校验的数据字段。
     */
    function window(value?: CodexUsageWindow | null): RemoteUsageWindow | null {
      if (
        !value ||
        !Number.isFinite(value.usedPercent) ||
        !Number.isFinite(value.windowDurationMins) ||
        !Number.isFinite(value.resetsAt)
      ) {
        return null
      }

      return {
        usedPercent: value.usedPercent,
        windowDurationMins: value.windowDurationMins,
        resetsAt: value.resetsAt,
      }
    }

    const resetSummary = payload.rateLimitResetCredits
    const resetCredits = resetSummary?.credits
    const validCredits = Array.isArray(resetCredits)
      ? resetCredits
          .filter(
            (credit, index) =>
              credit &&
              typeof credit.id === 'string' &&
              credit.id.trim() &&
              credit.status === 'available' &&
              credit.resetType === 'codexRateLimits' &&
              (credit.expiresAt === null ||
                (Number.isSafeInteger(credit.expiresAt) &&
                  !Number.isNaN(
                    new Date(credit.expiresAt * 1000).getTime(),
                  ))) &&
              resetCredits.findIndex((item) => item?.id === credit.id) ===
                index,
          )
          .map((credit) => ({ id: credit.id, expiresAt: credit.expiresAt }))
      : null

    return {
      fetchedAt: Date.now(),
      ...(Object.hasOwn(payload, 'rateLimitResetCredits')
        ? {
            rateLimitResetCredits:
              payload.rateLimitResetCredits &&
              Number.isSafeInteger(
                payload.rateLimitResetCredits.availableCount,
              ) &&
              payload.rateLimitResetCredits.availableCount >= 0
                ? {
                    availableCount:
                      payload.rateLimitResetCredits.availableCount,
                    ...(resetCredits !== undefined
                      ? {
                          credits:
                            validCredits === null
                              ? null
                              : availableResetCredits({
                                  availableCount:
                                    payload.rateLimitResetCredits
                                      .availableCount,
                                  credits: validCredits,
                                }),
                        }
                      : {}),
                  }
                : null,
          }
        : {}),
      buckets: buckets.map((bucket) => ({
        id: bucket.limitId || 'codex',
        name: bucket.limitName || bucket.limitId || 'Codex',
        primary: window(bucket.primary),
        secondary: window(bucket.secondary),
      })),
      unavailableReason: buckets.length
        ? undefined
        : '当前登录方式未提供额度信息',
    }
  }

  /**
   * 中断指定任务。
   * @param threadId 目标会话标识，用于限制事件订阅和操作范围。
   * @param turnId 目标会话中正在执行的任务标识。
   */
  interrupt(threadId: string, turnId: string) {
    return this.rpc.request('turn/interrupt', { threadId, turnId })
  }

  /** 发起服务端上下文整理，后续进度通过任务生命周期通知。
   * @param threadId 已加载且当前空闲的会话标识。
   */
  compactThread(threadId: string) {
    return this.rpc.request('thread/compact/start', { threadId })
  }

  /**
   * 整理可供手机展示的执行项。
   * @param item Codex 原始消息、命令或文件变更对象。
   */
  item(item: CodexItem): RemoteItem {
    let text = item.text || ''

    if (item.type === 'userMessage') {
      text = codexUserMessage(item).text
    } else if (item.type === 'commandExecution') {
      text = '$ ' + (item.command || '') + '\n' + (item.aggregatedOutput || '')
    } else if (item.type === 'fileChange') {
      text = (item.changes || [])
        .map((change) => change.path + '\n' + (change.diff || ''))
        .join('\n')
    } else if (item.type === 'contextCompaction') {
      text = '整理上下文，保留当前任务所需的信息。'
    } else if (item.type === 'imageView') {
      text = '查看图片'
    } else if (item.type === 'imageGeneration') {
      text = '生成图片'
    } else if (
      item.type === 'mcpToolCall' &&
      item.server === 'coder_computer'
    ) {
      const labels: Record<string, string> = {
        screenshot: '查看电脑屏幕',
        click: '点击',
        move: '移动鼠标',
        drag: '拖动',
        scroll: '滚动',
        resume: '请求恢复电脑操作',
        type: '输入文本',
        key: '按键',
      }
      const action = item.arguments?.action

      text =
        '电脑操作 · ' +
        (typeof action === 'string' ? labels[action] || action : '执行')

      if (item.error?.message) {
        text += '\n' + item.error.message
      } else if (typeof item.result === 'object' && item.result?.isError) {
        text +=
          '\n' +
          (item.result.content || [])
            .filter((part) => part.type === 'text')
            .map((part) => part.text || '')
            .join('\n')
      }
    } else if (!text && item.type !== 'agentMessage') {
      text =
        item.summary
          ?.map((part) => (typeof part === 'string' ? part : part.text || ''))
          .join('\n') || (item.type === 'reasoning' ? '' : item.type)
    }

    const content =
      item.type === 'userMessage'
        ? splitAttachmentText(text)
        : { text, attachments: [] }

    const questions = item.questions
    const hasQuestions =
      item.type === 'agentMessage' &&
      Array.isArray(questions) &&
      questions.length > 0 &&
      questions.every(
        (entry) =>
          typeof entry?.title === 'string' &&
          entry.title.trim() &&
          (entry.options == null ||
            (Array.isArray(entry.options) &&
              entry.options.every(
                (label) => typeof label === 'string' && label.trim(),
              ) &&
              new Set(entry.options).size === entry.options.length)),
      )

    return {
      id: item.id,
      type: item.type,
      text: content.text,
      ...(item.type === 'agentMessage' && item.phase && { phase: item.phase }),
      ...(hasQuestions ? { asyncQuestions: questions } : {}),
      status: item.status,
      changes:
        item.type === 'fileChange'
          ? item.changes?.map((change) => ({
              path: change.path,
              diff: change.diff || '',
              kind: change.kind?.type,
              movePath:
                change.kind?.move_path || change.kind?.movePath || undefined,
            }))
          : undefined,
      attachments: content.attachments.length ? content.attachments : undefined,
    }
  }

  /**
   * 整理任务状态、消息及错误。
   * @param turn Codex 原始任务状态及执行项。
   */
  turn(turn: CodexTurn): RemoteTurn {
    return {
      id: turn.id,
      status: turn.status,
      items: (turn.items || []).map((item) => this.item(item)),
      error: turn.error?.message,
      startedAt:
        typeof turn.startedAt === 'number' &&
        Number.isFinite(turn.startedAt) &&
        turn.startedAt > 0
          ? turn.startedAt * 1000
          : undefined,
      completedAt:
        typeof turn.completedAt === 'number' &&
        Number.isFinite(turn.completedAt) &&
        turn.completedAt > 0
          ? turn.completedAt * 1000
          : undefined,
      durationMs:
        typeof turn.durationMs === 'number' &&
        Number.isFinite(turn.durationMs) &&
        turn.durationMs >= 0
          ? turn.durationMs
          : undefined,
    }
  }

  /**
   * 将会话转换为不包含目录元数据的手机对象。
   * @param thread Codex 原始会话及历史任务内容。
   * @param projectId 电脑端配置的项目标识。
   * @param recentOnly 是否在转换正文前只选择最近一轮；完整导出不裁剪。
   * @param historyLimit 客户端请求的历史窗口。
   */
  thread(
    thread: CodexThread,
    projectId: string,
    recentOnly = false,
    historyLimit = CONVERSATION_SNAPSHOT_LIMIT,
  ): RemoteConversation {
    const source = thread.turns || []
    const turns = (recentOnly ? source.slice(-historyLimit) : source).map(
      (turn) => this.turn(turn),
    )
    let name = conversationTitle(
      { name: thread.name || undefined, preview: thread.preview },
      '',
    )

    if (!name) {
      // 标题仍取原始首条用户消息，避免截取最近历史后改变未命名会话的标题。
      for (const turn of source) {
        const input = turn.items?.find((item) => item.type === 'userMessage')

        if (input) {
          name = conversationTitle({
            turns: [
              { id: turn.id, status: turn.status, items: [this.item(input)] },
            ],
          })

          break
        }
      }
    }

    return {
      id: thread.id,
      projectId,
      name: name || '新会话',
      updatedAt: thread.updatedAt || thread.createdAt || 0,
      desktopAvailable: Boolean(thread.desktopAvailable),
      running:
        thread.status?.type === 'active' ||
        Boolean(thread.turns?.some((turn) => turn.status === 'inProgress')),
      turns,
    }
  }
}
