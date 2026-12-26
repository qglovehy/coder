import {
  PluginHarness,
  PluginRejectedError,
  type ConversationGrant,
  type HarnessOptions,
} from './PluginHarness'
import type {
  PluginAttachment,
  PluginContext,
} from '../../plugin-sdk/src/index'
import { join } from 'node:path'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { PluginUploads } from './PluginUploads'

interface Conversation {
  id: string
  projectId: string
  archived?: boolean
  readOnly?: boolean
  permissionMode?: 'full' | 'ask'
  execution?: ConversationGrant['automation']
}

interface WorkspacePort {
  conversation: (id: string) => Conversation | undefined
  projects?: () => { id: string; name: string }[]
  enqueue: (
    grant: ConversationGrant,
    input: { id: string; text: string; attachmentIds?: string[] },
  ) => Promise<unknown>
  startConversation?: HarnessOptions['startConversation']
  changed: () => void
  /** 校验并保留当前连接已上传的附件；已保留的标识不必再次归属该连接。 */
  claimAttachments?: (
    client: object,
    projectId: string,
    ids: unknown,
    held: string[],
  ) => PluginAttachment[]
  /** 删除不再属于任何定时任务的已保留附件。 */
  releaseAttachments?: (projectId: string, ids: string[]) => void
  /** 将明确未保存的附件恢复为原连接的上传草稿。 */
  restoreAttachments?: (
    client: object,
    projectId: string,
    ids: string[],
  ) => void
}

type GrantFile = Record<string, Record<string, string[]>>

/** 校验请求附件属于已登记集合；未完成的修改同时保留新旧附件授权。
 * @param left 已可靠落盘的标识。
 * @param right 插件本次提交的标识。
 */
function allowsIds(left: string[], right: string[]) {
  return right.every((id) => left.includes(id))
}

/** 将会话核心的固定接口适配到 Harness，不包含具体插件判断。 */
export class WorkspacePlugins {
  readonly harness: PluginHarness
  private uploads: PluginUploads
  private grants: GrantFile
  private grantPath: string
  private operation: Promise<unknown> = Promise.resolve()

  /** 建立插件和核心之间唯一的兼容边界。
   * @param directory 插件私有目录。
   * @param port 会话核心提供的窄接口。
   */
  constructor(
    directory: string,
    private port: WorkspacePort,
  ) {
    this.uploads = new PluginUploads(join(directory, 'uploads'))

    this.grantPath = join(directory, 'attachment-grants.json')

    this.grants = this.readGrants()

    this.harness = new PluginHarness({
      directory,
      startConversation: port.startConversation,
      enqueue: async (grant, input) => {
        this.validate(grant.projectId, grant.threadId)

        const allowed = this.grantIds(input.pluginId, input.operationId)

        if (!allowsIds(allowed, input.attachmentIds)) {
          throw new Error('定时附件与已保存的文件不一致')
        }

        const result = await port.enqueue(grant, {
          id: input.id,
          text: input.text,
          attachmentIds: input.attachmentIds,
        })

        if (allowed.length !== input.attachmentIds.length) {
          // 入队确认了任务实际使用的版本，可收回异常中保守保留的另一份附件。
          const removed = this.replaceGrant(
            input.pluginId,
            input.operationId,
            input.attachmentIds,
          )

          if (removed.length) {
            port.releaseAttachments?.(grant.projectId, removed)
          }
        }

        return result
      },
      changed: port.changed,
    })
  }

  /** 读取已登记的定时附件，损坏时保留原文件并拒绝继续。 */
  private readGrants() {
    if (!existsSync(this.grantPath)) {
      return {}
    }
    const value = JSON.parse(readFileSync(this.grantPath, 'utf8')) as unknown

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('定时附件记录损坏，请恢复 attachment-grants.json')
    }

    for (const jobs of Object.values(value)) {
      if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
        throw new Error('定时附件记录损坏，请恢复 attachment-grants.json')
      }

      for (const ids of Object.values(jobs)) {
        if (
          !Array.isArray(ids) ||
          ids.some(
            (id) =>
              typeof id !== 'string' || !new RegExp('^[a-f0-9-]{36}$').test(id),
          )
        ) {
          throw new Error('定时附件记录损坏，请恢复 attachment-grants.json')
        }
      }
    }

    return value as GrantFile
  }

  /** 原子保存附件登记，写盘成功后才发布内存状态。
   * @param next 待保存的完整登记。
   */
  private writeGrants(next: GrantFile) {
    mkdirSync(join(this.grantPath, '..'), { recursive: true })
    const temporary = this.grantPath + '.' + randomUUID() + '.tmp'

    try {
      writeFileSync(temporary, JSON.stringify(next), {
        encoding: 'utf8',
        mode: 0o600,
      })

      renameSync(temporary, this.grantPath)

      this.grants = next
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  /** 读取某个定时任务已经保留的附件。
   * @param pluginId 插件标识。
   * @param operationId 任务标识。
   */
  private grantIds(pluginId: string, operationId: string) {
    return [...(this.grants[pluginId]?.[operationId] || [])]
  }

  /** 用本次成功保存的附件替换登记，并返回不再使用的标识。
   * @param pluginId 插件标识。
   * @param operationId 任务标识。
   * @param ids 新的附件标识。
   */
  private replaceGrant(pluginId: string, operationId: string, ids: string[]) {
    const previous = this.grantIds(pluginId, operationId)
    const jobs = { ...this.grants[pluginId] }

    if (ids.length) {
      jobs[operationId] = ids
    } else {
      delete jobs[operationId]
    }

    const next = { ...this.grants }

    if (Object.keys(jobs).length) {
      next[pluginId] = jobs
    } else {
      delete next[pluginId]
    }

    this.writeGrants(next)

    const kept = new Set(ids)

    return previous.filter((id) => !kept.has(id) && !this.referenced(id))
  }

  /** 删除任务登记，返回可以释放的附件。
   * @param pluginId 插件标识。
   * @param operationId 任务标识。
   */
  private clearGrant(pluginId: string, operationId: string) {
    return this.replaceGrant(pluginId, operationId, [])
  }

  /** 确认附件是否仍被其他定时任务使用。
   * @param id 附件标识。
   */
  private referenced(id: string) {
    return Object.values(this.grants).some((jobs) =>
      Object.values(jobs).some((ids) => ids.includes(id)),
    )
  }

  /** 检查项目归属和会话状态，阻止归档、删除后的后台提交。
   * @param projectId 目标统一项目。
   * @param threadId 目标统一会话。
   */
  private validate(projectId: unknown, threadId: unknown) {
    const record =
      typeof threadId === 'string'
        ? this.port.conversation(threadId)
        : undefined

    if (
      !record ||
      record.projectId !== projectId ||
      record.archived ||
      record.readOnly
    ) {
      throw new Error('插件目标会话不存在、已归档或不可编辑')
    }

    return record
  }

  /** 只给已打开会话签发授权，不接受客户端伪造的上下文。
   * @param input 已认证连接的业务参数。
   * @param threads 当前连接的会话订阅。
   * @param automation 当前操作是否明确授权异常自动启动。
   */
  private context(
    input: Record<string, unknown>,
    threads: Set<string>,
    automation = false,
  ): PluginContext | undefined {
    if (
      input.scope === 'personal' &&
      (input.projectId !== undefined ||
        input.threadId !== undefined ||
        input.settings !== undefined ||
        input.draft !== undefined)
    ) {
      throw new Error('个人空间不能附带项目或会话信息')
    }

    if (!input.threadId) {
      return undefined
    }
    const record = this.validate(input.projectId, input.threadId)

    if (!threads.has(record.id)) {
      throw new Error('请先打开当前会话')
    }

    if (
      automation &&
      (!this.port.startConversation ||
        record.projectId === 'general-chat' ||
        record.permissionMode === 'ask' ||
        !record.execution)
    ) {
      throw new Error('请在拥有完全权限的项目会话里启用或修改自动修复')
    }
    const settings =
      input.settings &&
      typeof input.settings === 'object' &&
      !Array.isArray(input.settings)
        ? (input.settings as Record<string, unknown>)
        : {}

    const context = this.harness.context(
      {
        projectId: record.projectId,
        threadId: record.id,
        settings,
        ...(automation ? { automation: record.execution } : {}),
      },
      typeof input.draft === 'string' ? input.draft.slice(0, 50000) : '',
    )

    const projects = this.port.projects?.()

    return {
      ...context,
      projectName: projects?.find((project) => project.id === record.projectId)
        ?.name,
      ...(input.pluginId === 'mcp-connector' && projects
        ? { projects: projects.map(({ id, name }) => ({ id, name })) }
        : {}),
    }
  }

  /** 处理统一插件协议，具体业务和视图由插件实现。
   * @param action 外部请求动作。
   * @param payload 外部请求参数。
   * @param threads 当前认证连接的会话订阅。
   * @param owner 当前认证连接，用于隔离文件上传。
   */
  async handle(
    action: string,
    payload: unknown,
    threads: Set<string>,
    owner: object = threads,
  ): Promise<unknown> {
    if (action !== 'plugins.invoke') {
      return this.dispatch(action, payload, threads, owner)
    }
    const result = this.operation.then(() =>
      this.dispatch(action, payload, threads, owner),
    )

    this.operation = result.catch(() => {})

    return result
  }

  /** 登记小R已验收的工具。
   * @param projectPath 本次任务所在的项目目录。
   * @param taskId 本次任务的标识，对应独立的工具包目录。
   * @param signal 本次任务的取消信号。
   */
  async publishTestedTool(
    projectPath: string,
    taskId: string,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()

    await this.harness.start()

    signal.throwIfAborted()

    return this.harness.request<string>('assistant.publishTestedTool', {
      projectPath,
      taskId,
    })
  }

  /** 由宿主试用交付样本，成功后登记工具。
   * @param projectPath 本次任务所在项目。
   * @param taskId 本次任务的标识。
   * @param run 用户是否还要求读取真实数据。
   * @param signal 本次任务的取消信号。
   */
  async acceptTestedTool(
    projectPath: string,
    taskId: string,
    run: boolean,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted()

    return this.harness.request<
      import('@coder/protocol/assistant').AssistantTaskTool
    >('assistant.publishTestedTool', {
      projectPath,
      taskId,
      run,
      acceptance: true,
    })
  }

  /** 尝试继续本次已验收的读取任务。
   * @param taskId 原小R任务的标识。
   * @param signal 本次任务的取消信号。
   */
  async useTestedTool(taskId: string, signal: AbortSignal) {
    signal.throwIfAborted()

    return this.harness.request<
      import('@coder/protocol/assistant').AssistantTaskTool & { text?: string }
    >('assistant.useTestedTool', { taskId })
  }

  /** 执行协议操作；写请求按顺序完成附件登记和任务保存。
   * @param action 外部请求动作。
   * @param payload 外部请求参数。
   * @param threads 当前连接订阅。
   * @param owner 当前连接。
   */
  private async dispatch(
    action: string,
    payload: unknown,
    threads: Set<string>,
    owner: object,
  ) {
    const input =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {}
    const name = action.slice('plugins.'.length)

    if (name === 'list') {
      return this.harness.list()
    }

    if (name === 'install') {
      return this.harness.request('install', { path: input.path })
    }

    if (name === 'install.begin') {
      return this.uploads.begin(owner, input)
    }

    if (name === 'install.chunk') {
      return this.uploads.chunk(owner, input)
    }

    if (name === 'install.cancel') {
      this.uploads.cancel(owner, input.id)

      return {}
    }

    if (name === 'install.finish') {
      const archive = this.uploads.finish(owner, input.id)

      try {
        return await this.harness.request('install', { archive })
      } finally {
        this.uploads.remove(String(input.id))
      }
    }

    if (['enable', 'configure', 'remove'].includes(name)) {
      return this.harness.request(name, {
        pluginId: input.pluginId,
        enabled: input.enabled,
        config: input.config,
      })
    }

    if (name === 'view' || name === 'invoke') {
      const context = this.context(
        input,
        threads,
        name === 'invoke' &&
          input.pluginId === 'mcp-connector' &&
          (input.action === 'enable-automation' ||
            input.action === 'save-repair-settings'),
      )
      const body =
        input.input &&
        typeof input.input === 'object' &&
        !Array.isArray(input.input)
          ? (input.input as Record<string, unknown>)
          : undefined
      const action = typeof input.action === 'string' ? input.action : ''
      const operationId = [
        'update',
        'remove',
        'restore',
        'cancel',
        'retry',
        'edit',
      ].includes(action)
        ? String(body?.id || '')
        : String(body?._coderOperationId || '')
      let claimed: PluginAttachment[] | undefined
      const pluginId = String(input.pluginId || '')
      const previous = this.grantIds(pluginId, operationId)
      let requested = false

      if (name === 'invoke' && body?.attachmentIds !== undefined) {
        if (!context || !this.port.claimAttachments) {
          throw new Error(
            context ? '当前电脑不支持定时附件' : '请先打开可编辑会话',
          )
        }

        if (!operationId) {
          throw new Error('缺少稳定的定时标识')
        }

        claimed = this.port.claimAttachments(
          owner,
          context.projectId,
          body.attachmentIds,
          previous,
        )

        body.attachmentIds = claimed.map((file) => file.id)

        body.attachments = claimed
      }

      try {
        if (claimed) {
          // 先持久化新旧附件的并集。宿主超时或后续写盘失败时，两份任务状态均可恢复。
          this.replaceGrant(pluginId, operationId, [
            ...new Set([...previous, ...claimed.map((file) => file.id)]),
          ])
        }

        requested = true

        const result = await this.harness.request(name, {
          pluginId: input.pluginId,
          action: input.action,
          input: body,
          context:
            input.pluginId === 'mcp-connector' && input.module === 'mcp'
              ? {
                  ...context,
                  mcpDrawer: true,
                  resetView: name === 'view' && input.resetView === true,
                }
              : context,
        })

        if (context && typeof input.pluginId === 'string' && operationId) {
          const removed =
            action === 'remove'
              ? this.clearGrant(input.pluginId, operationId)
              : claimed
                ? this.replaceGrant(
                    input.pluginId,
                    operationId,
                    claimed.map((file) => file.id),
                  )
                : []

          if (removed.length) {
            this.port.releaseAttachments?.(context.projectId, removed)
          }
        }

        return result
      } catch (error) {
        if (claimed && context && typeof input.pluginId === 'string') {
          // 只有调用前失败或插件明确拒绝才能回退；超时不代表任务没有保存。
          if (!requested || error instanceof PluginRejectedError) {
            if (requested) {
              this.replaceGrant(pluginId, operationId, previous)
            }
            const fresh = claimed
              .map((file) => file.id)
              .filter((id) => !previous.includes(id) && !this.referenced(id))

            if (fresh.length) {
              this.port.restoreAttachments?.(owner, context.projectId, fresh)
            }
          }
        }

        throw error
      }
    }

    throw new Error('不支持的插件操作')
  }

  /** 释放独立插件服务，不改动会话资源。 */
  close() {
    this.uploads.close()

    this.harness.close()
  }
}
