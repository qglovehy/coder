import { writePrivateJson } from './privateJson'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type {
  RemoteAttachment,
  RemoteConversation,
  RemoteExecution,
} from '@coder/protocol/remote'
import type { CliProvider } from '@coder/protocol/apiConnections'
import { CONVERSATION_SNAPSHOT_LIMIT } from '@coder/protocol/thread'
import { conversationTitle } from '@coder/protocol/conversationTitle'

export interface WorkspaceBinding {
  key: string
  provider: CliProvider
  projectId: string
  threadId: string
  hydrated: boolean
  /** 接力说明作为指令传入，不能混入用户消息。 */
  handoff: string
  archived?: boolean
  legacy?: boolean
}

export interface WorkspaceConversation extends RemoteConversation {
  execution: RemoteExecution
  executionRevision: number
  bindings: WorkspaceBinding[]
  selections?: Partial<Record<CliProvider, RemoteExecution>>
  automation?: true
  /** 尚未执行的队列条目所对应的检索结果，不向客户端公开。 */
  queuedKnowledgeCitations?: Record<
    string,
    RemoteConversation['turns'][number]['knowledgeCitations']
  >
}

interface WorkspaceResource {
  projectId: string
  provider: CliProvider
  nativeProjectId: string
  nativeId: string
  sourceId?: string
  cachedId?: string
  unavailableReason?: string
}

/** 用稳定命名空间隔离不同 CLI 中相同的历史标识。
 * @param namespace 原生来源或资源类型。
 * @param value 来源内的唯一标识。
 */
export function workspaceId(namespace: string, value: string) {
  const hex = createHash('sha256')
    .update(namespace + '\0' + value)
    .digest('hex')
    .slice(0, 32)

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export { writePrivateJson as saveWorkspaceFile } from './privateJson'

/** 读取历史文件，解析失败时报告具体路径并保留损坏原件。
 * @param path 私有工作区中的历史文件路径。
 * @param content 已读取的文件正文。
 */
function readWorkspaceFile<T>(path: string, content = readFileSync(path)): T {
  try {
    return JSON.parse(content.toString()) as T
  } catch (cause) {
    throw new Error('工作区历史文件损坏，请先备份并恢复该文件：' + path, {
      cause,
    })
  }
}

/** 统一会话的持久化及原生来源索引，不修改各 CLI 的历史文件。 */
export class WorkspaceHistory {
  readonly conversations = new Map<string, WorkspaceConversation>()
  private deferredTitles = new WeakMap<WorkspaceConversation, string>()
  private sources = new Map<string, string>()
  private resources: Record<string, WorkspaceResource> = {}

  /** 读取私有工作区历史并验证来源映射。
   * @param directory 工作区的独立持久化目录。
   */
  constructor(readonly directory: string) {
    mkdirSync(join(directory, 'conversations'), { recursive: true })
    const resources = join(directory, 'resources.json')

    if (existsSync(resources)) {
      this.resources = readWorkspaceFile(resources)
    }

    for (const file of readdirSync(join(directory, 'conversations'))) {
      if (!new RegExp('^[a-f\\d-]{36}\\.json$').test(file)) {
        continue
      }
      const path = join(directory, 'conversations', file)
      const content = readFileSync(path)

      let record: WorkspaceConversation | null = null

      try {
        record = JSON.parse(content.toString()) as WorkspaceConversation | null
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }

      if (
        !record ||
        file !== record.id + '.json' ||
        !record.projectId ||
        !record.execution?.provider ||
        !Array.isArray(record.turns) ||
        !Array.isArray(record.bindings) ||
        record.bindings.some((binding) => !binding || typeof binding.threadId !== 'string')
      ) {
        const backup = `${path}.corrupt-${randomUUID()}`

        renameSync(path, backup)
        console.warn('工作区会话文件损坏，已隔离原件：' + backup)
        continue
      }

      if (!record.running && record.turns.length && content.length >= 32768) {
        this.deferHistory(
          record,
          path,
          createHash('sha256').update(content).digest('hex'),
        )
      }

      this.conversations.set(record.id, record)

      for (const binding of record.bindings) {
        this.sources.set(
          this.source(binding.provider, binding.threadId),
          record.id,
        )
      }
    }
  }

  /** 已校验的大会话只保留摘要，首次访问正文时恢复普通可写数组。
   * @param record 启动时读取的完整会话。
   * @param path 原始会话文件。
   * @param digest 防止把被替换的正文与内存中的旧索引混用。
   */
  private deferHistory(
    record: WorkspaceConversation,
    path: string,
    digest: string,
  ) {
    if (record.name === '新会话') {
      this.deferredTitles.set(
        record,
        conversationTitle({ turns: record.turns }),
      )
    }
    const restore = () => {
      const content = readFileSync(path)

      if (createHash('sha256').update(content).digest('hex') !== digest) {
        throw new Error('工作区历史文件已变更，请重新加载：' + path)
      }
      const { turns } = readWorkspaceFile<WorkspaceConversation>(path, content)

      Object.defineProperty(record, 'turns', {
        value: turns,
        writable: true,
        enumerable: true,
        configurable: true,
      })

      this.deferredTitles.delete(record)

      return turns
    }

    Object.defineProperty(record, 'turns', {
      enumerable: true,
      configurable: true,
      get: restore,
      set: (turns: WorkspaceConversation['turns']) => {
        restore()

        record.turns = turns
      },
    })
  }

  /** 组合接入及其原生会话标识。
   * @param provider 接入标识。
   * @param threadId 原生会话标识。
   */
  private source(provider: CliProvider, threadId: string) {
    return JSON.stringify([provider, threadId])
  }

  /** 定位已导入的原生会话，保证重复扫描幂等。
   * @param provider 接入标识。
   * @param threadId 原生会话标识。
   */
  find(provider: CliProvider, threadId: string) {
    return this.conversations.get(
      this.sources.get(this.source(provider, threadId)) || '',
    )
  }

  /** 保存会话后更新来源索引。
   * @param record 完整的统一会话。
   */
  save(record: WorkspaceConversation) {
    writePrivateJson(
      join(this.directory, 'conversations', record.id + '.json'),
      record,
    )

    this.conversations.set(record.id, record)

    for (const binding of record.bindings) {
      this.sources.set(
        this.source(binding.provider, binding.threadId),
        record.id,
      )
    }
  }

  /** 创建没有原生历史的新聊天，首次发送时再启动执行引擎。
   * @param projectId 统一项目标识。
   * @param execution 新聊天的执行选择。
   * @param identity 自动任务的稳定标识及标题，省略时创建普通聊天。
   * @param knowledgeScope 新会话提交前选中的资料范围。
   */
  create(
    projectId: string,
    execution: RemoteExecution,
    identity?: {
      id: string
      name: string
      automation?: boolean
      permissionMode?: RemoteConversation['permissionMode']
    },
    knowledgeScope?: RemoteConversation['knowledgeScope'],
  ) {
    const record: WorkspaceConversation = {
      id: identity?.id ?? randomUUID(),
      projectId,
      name: identity?.name ?? '新会话',
      updatedAt: Math.floor(Date.now() / 1000),
      turns: [],
      permissionMode: identity?.permissionMode ?? 'full',
      execution,
      executionRevision: 0,
      bindings: [],
      running: false,
      ...(knowledgeScope === undefined ? {} : { knowledgeScope }),
      ...(identity?.automation ? { automation: true } : {}),
    }

    this.save(record)

    return record
  }

  /** 列表和归档搜索使用相同的标题，优先读取启动时提取的摘要。
   * @param record 统一会话。
   */
  displayName(record: WorkspaceConversation) {
    return record.name === '新会话'
      ? (this.deferredTitles.get(record) ??
          conversationTitle({ turns: record.turns }))
      : record.name
  }

  /** 返回客户端可见字段，不公开原生映射和交接指令。
   * @param record 统一会话。
   * @param history 是否返回最近一轮正文；普通会话和归档采用相同窗口。
   * @param historyLimit 客户端请求的历史窗口。
   */
  public(
    record: WorkspaceConversation,
    history = true,
    historyLimit = CONVERSATION_SNAPSHOT_LIMIT,
  ): RemoteConversation {
    const thread: RemoteConversation = {
      id: record.id,
      projectId: record.projectId,
      updatedAt: record.updatedAt,
      name: this.displayName(record),
      turns: history ? record.turns.slice(-historyLimit) : [],
    }
    const fields = [
      'knowledgeScope',
      'agentId',
      'context',
      'readOnly',
      'permissionMode',
      'running',
      'unread',
      'archived',
      'desktopAvailable',
      'execution',
      'executionRevision',
      'executionError',
      'legacySource',
    ] as const

    for (const key of fields) {
      if (Object.hasOwn(record, key)) {
        Object.assign(thread, { [key]: record[key] })
      }
    }

    if (record.automation && thread.knowledgeScope === undefined) {
      thread.knowledgeScope = []
    }

    const legacy = record.bindings.find((binding) => binding.legacy)

    return structuredClone({
      ...thread,
      sourceProvider: record.bindings.at(-1)?.provider,

      ...(legacy
        ? {
            legacySource: {
              provider: legacy.provider,
              projectId: legacy.projectId,
              threadId: legacy.threadId,
            },
          }
        : {}),
    })
  }

  /** 为原生附件保存稳定的代理引用，继续校验统一项目归属。
   * @param projectId 统一项目标识。
   * @param binding 附件的原生来源。
   * @param attachment 原生附件元数据。
   * @param sourceId 代理验证过的统一上传标识，仅转交附件时登记。
   */
  resource(
    projectId: string,
    binding: WorkspaceBinding,
    attachment: RemoteAttachment,
    sourceId?: string,
  ) {
    const id = workspaceId(
      'resource',
      JSON.stringify([binding.provider, binding.projectId, attachment.id]),
    )

    if (
      !this.resources[id] ||
      (sourceId && this.resources[id].sourceId !== sourceId)
    ) {
      const next = {
        ...this.resources,
        [id]: {
          ...this.resources[id],
          projectId,
          provider: binding.provider,
          nativeProjectId: binding.projectId,
          nativeId: attachment.id,
          ...(sourceId ? { sourceId } : {}),
          unavailableReason: attachment.unavailableReason,
        },
      }

      writePrivateJson(join(this.directory, 'resources.json'), next)

      this.resources = next
    }

    return { ...attachment, id, sourceId: this.resources[id].sourceId }
  }

  /** 读取历史附件的来源；不存在或跨项目的请求不能获得原生标识。
   * @param projectId 已认证请求中的项目标识。
   * @param id 统一附件标识。
   */
  resourceSource(projectId: string, id: string) {
    const resource = this.resources[id]

    if (resource && resource.projectId !== projectId) {
      throw new Error('附件不属于当前项目')
    }

    return resource
  }

  /** 列出即将失去接入配置的历史附件，供归档缓存使用。
   * @param provider 即将修改或删除的接入。
   */
  resourcesFor(provider: CliProvider) {
    return Object.entries(this.resources).filter(
      ([, resource]) =>
        resource.provider === provider &&
        !resource.cachedId &&
        !resource.unavailableReason,
    )
  }

  /** 记录已经完整复制到统一附件库的历史附件。
   * @param id 统一附件引用。
   * @param cachedId 统一附件库的私有标识。
   */
  cacheResource(id: string, cachedId: string) {
    const next = {
      ...this.resources,
      [id]: { ...this.resources[id], cachedId },
    }

    writePrivateJson(join(this.directory, 'resources.json'), next)

    this.resources = next
  }
}
