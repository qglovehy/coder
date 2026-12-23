import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync, lstatSync, rmSync } from 'node:fs'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import type { RemoteAttachment, RemoteItem } from '@coder/protocol/remote'
import {
  activityLogs,
  type ActivityLogs,
  type ActivityLogSession,
} from './ActivityLogs'
import type { AttachmentStore } from './AttachmentStore'

interface OperationContext {
  projectId: string
  threadId: string
  turnId: string
  item: RemoteItem
  name?: string
  arguments?: unknown
  content?: unknown
  error?: string
  replay?: boolean
}

const labels: Record<string, string> = {
  screenshot: '查看电脑屏幕',
  click: '点击',
  move: '移动鼠标',
  drag: '拖动',
  scroll: '滚动',
  type: '输入文本',
  key: '按键',
  resume: '请求恢复电脑操作',
}

/** 只读取对象字段，拒绝数组及原始值。
 * @param value 工具返回的任意字段。
 */
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/** 提取各 CLI 的 MCP、Anthropic 与 ACP 图片和操作元数据，限制嵌套深度。
 * @param value 原始工具输出。
 * @param depth 当前嵌套层数。
 */
export function computerUseContent(
  value: unknown,
  depth = 0,
): {
  images: { data: string; mime: string }[]
  operation?: Record<string, unknown>
} {
  if (depth > 8) {
    return { images: [] }
  }

  if (typeof value === 'string') {
    if (!['{', '['].includes(value.trimStart()[0])) {
      return { images: [] }
    }

    try {
      return computerUseContent(JSON.parse(value), depth + 1)
    } catch {
      return { images: [] }
    }
  }

  if (Array.isArray(value)) {
    const children = value
      .slice(0, 100)
      .map((part) => computerUseContent(part, depth + 1))

    return {
      images: children.flatMap((part) => part.images),
      operation: children.find((part) => part.operation)?.operation,
    }
  }
  const part = object(value)
  const source = object(part.source)

  if (part.type === 'image') {
    const data = part.data ?? source.data
    const mime = part.mimeType ?? source.media_type

    return {
      images:
        typeof data === 'string' && typeof mime === 'string'
          ? [{ data, mime }]
          : [],
    }
  }
  const children = ['content', 'rawOutput', 'result', 'text']
    .filter((key) => part[key] !== undefined)
    .map((key) => computerUseContent(part[key], depth + 1))
  const operation = object(part.computerOperation)

  return {
    images: children.flatMap((child) => child.images),
    operation:
      typeof operation.id === 'string' && typeof operation.action === 'string'
        ? operation
        : children.find((child) => child.operation)?.operation,
  }
}

/** 将所有引擎的桌面操作归一为截图附件和现有 ActivityLogs 审计事件。 */
export class ComputerUseRecords {
  private session?: ActivityLogSession
  private seen = new Set<string>()
  private known = new Map<string, { name: string; arguments: unknown }>()
  private pending = new Map<string, Record<string, unknown>>()
  private indicators = new Map<string, Set<string>>()

  /** 复用当前运行时的附件和日志仓库，不依赖手机在线。
   * @param attachments 运行时已有的附件仓库。
   * @param provider 原生 CLI 或独立 API 接入标识。
   * @param logs 现有日志系统，测试可注入隔离仓库。
   */
  constructor(
    private attachments: AttachmentStore,
    private provider: string,
    private logs: ActivityLogs = activityLogs(),
  ) {}

  /** 保存实际工具结果，并将步骤与会话、轮次、截图和审计日志关联。
   * @param context 已由运行时校验归属的原生操作上下文。
   */
  record(context: OperationContext) {
    const content = computerUseContent(context.content)
    const operation = content.operation

    if (
      !context.replay &&
      typeof operation?.indicatorId === 'string' &&
      new RegExp('^[a-f0-9-]{36}$').test(operation.indicatorId)
    ) {
      const key = JSON.stringify([context.threadId, context.turnId])
      const indicators = this.indicators.get(key) || new Set<string>()

      indicators.add(operation.indicatorId)

      this.indicators.set(key, indicators)
    }
    const reference = JSON.stringify([context.threadId, context.item.id])
    const previous = this.known.get(reference)
    const known =
      new RegExp('coder_computer').test(context.name || '') ||
      context.name === 'computer' ||
      !!operation ||
      !!previous

    if (!known) {
      return
    }

    let storageError =
      typeof operation?.screenshotSaveError === 'string'
        ? operation.screenshotSaveError
        : ''

    if (!content.images.length && storageError) {
      context.item.attachments = [
        {
          id: String(operation?.id || context.item.id),
          name: '操作截图',
          mime: 'image/jpeg',
          kind: 'image',
          size: 0,
          unavailableReason: storageError,
        },
      ]
    }

    // CLI 可能在历史图片中间插入省略文本，驱动保存的原图优先于内联内容。
    if (typeof operation?.screenshotId === 'string') {
      try {
        if (!new RegExp('^[a-f0-9-]{36}$').test(operation.screenshotId)) {
          throw new Error('操作截图标识无效')
        }
        const directory = join(
          privateConfigDirectory(),
          'computer-use-screenshots',
        )
        const path = join(directory, operation.screenshotId + '.jpg')
        const info = lstatSync(path)

        if (
          lstatSync(directory).isSymbolicLink() ||
          info.isSymbolicLink() ||
          !info.isFile() ||
          info.size > 20 * 1024 * 1024
        ) {
          throw new Error('操作截图来源无效或超过附件大小上限')
        }

        content.images.splice(0, content.images.length, {
          data: readFileSync(path).toString('base64'),
          mime: 'image/jpeg',
        })
      } catch (cause) {
        storageError =
          cause instanceof Error ? cause.message : '操作截图读取失败'

        if (!content.images.length) {
          context.item.attachments = [
            {
              id: operation.screenshotId,
              name: '操作截图',
              mime: 'image/jpeg',
              kind: 'image',
              size: 0,
              unavailableReason: storageError,
            },
          ]
        }
      }
    }

    this.known.set(reference, {
      name: context.name || previous?.name || 'computer',
      arguments: context.arguments || previous?.arguments,
    })
    const args = object(
      operation?.parameters ?? context.arguments ?? previous?.arguments,
    )
    const action = String(operation?.action || args.action || '')
    const parameters = Object.fromEntries(
      [
        'x',
        'y',
        'toX',
        'toY',
        'button',
        'clicks',
        'delta',
        'keys',
        'textLength',
      ]
        .filter((key) => args[key] !== undefined)
        .map((key) => [key, args[key]]),
    )

    if (typeof args.text === 'string') {
      parameters.textLength = args.text.length
    }
    const screenshots: { id: string; path: string; sha256: string }[] = []
    const error =
      context.error ||
      (context.item.status === 'failed' ? context.item.text : '')

    if (content.images.length) {
      const unique = new Map(
        content.images.map((image) => [image.mime + ':' + image.data, image]),
      )

      context.item.attachments = [...unique.values()].map(
        (image, index): RemoteAttachment => {
          const digest = createHash('sha256')
            .update(Buffer.from(image.data, 'base64'))
            .digest('hex')

          try {
            const file = this.attachments.snapshotToolImage(
              context.projectId,
              reference + ':' + index,
              image.data,
              image.mime,
            )

            screenshots.push({
              id: file.id,
              path: join(this.attachments.root, file.id, 'file-' + file.name),
              sha256: digest,
            })

            return file
          } catch (cause) {
            const reason =
              cause instanceof Error ? cause.message : '操作截图保存失败'

            return {
              id: digest.slice(0, 32),
              name: '操作截图',
              size: 0,
              kind: 'image',
              mime: image.mime,
              unavailableReason: reason,
            }
          }
        },
      )
    }
    const details = [
      '电脑操作 · ' + (labels[action] || '执行'),
      typeof args.x === 'number' && typeof args.y === 'number'
        ? `坐标 (${args.x}, ${args.y})`
        : '',
      typeof args.toX === 'number' && typeof args.toY === 'number'
        ? `拖动至 (${args.toX}, ${args.toY})`
        : '',
      Array.isArray(args.keys) ? '按键 ' + args.keys.join(' + ') : '',
      typeof parameters.textLength === 'number'
        ? '输入 ' + parameters.textLength + ' 个字符'
        : '',
      typeof args.delta === 'number' ? '滚动 ' + args.delta : '',
      typeof operation?.completedAt === 'string' &&
      Number.isFinite(Date.parse(operation.completedAt))
        ? '时间 ' +
          new Date(operation.completedAt).toLocaleString('zh-CN', {
            hour12: false,
          })
        : '',
      error,
    ].filter(Boolean)

    context.item.text = details.join('\n')

    try {
      if (content.images.length) {
        if (context.item.attachments?.every((file) => file.unavailableReason)) {
          const saved = this.attachments.restoreToolImages(
            context.projectId,
            reference,
          )

          if (saved?.attachments?.some((file) => !file.unavailableReason)) {
            Object.assign(context.item, saved)
          }
        }

        this.attachments.rememberToolImages(
          context.projectId,
          reference,
          context.item,
        )
      } else {
        const saved = this.attachments.restoreToolImages(
          context.projectId,
          reference,
        )

        if (saved) {
          Object.assign(context.item, saved)
        }
      }
    } catch (cause) {
      storageError =
        cause instanceof Error ? cause.message : '操作截图索引保存失败'

      context.item.text +=
        '\n' + (cause instanceof Error ? cause.message : '操作截图索引保存失败')
    }

    if (context.replay) {
      return
    }
    const phase =
      error || context.item.status === 'failed'
        ? 'failed'
        : ['completed', 'complete'].includes(context.item.status || '') ||
            !!operation?.completedAt
          ? 'completed'
          : 'started'
    const key =
      reference +
      ':' +
      phase +
      ':' +
      screenshots.map((file) => file.sha256).join(',')

    if (!context.item.status) {
      context.item.status = phase === 'started' ? 'inProgress' : phase
    }

    if (this.seen.has(key)) {
      return
    }

    this.seen.add(key)

    this.session ??= this.logs.start({
      role: 'computer-use',
      provider: this.provider,
      pid: process.pid,
    })

    const log = {
      provider: this.provider,
      projectId: context.projectId,
      threadId: context.threadId,
      turnId: context.turnId,
      itemId: context.item.id,
      operationId: reference,
      driverOperationId: operation?.id,
      action,
      parameters,
      startedAt: operation?.startedAt,
      completedAt: operation?.completedAt,
      screenshots,
      ...(storageError ? { storageError } : {}),
      screenshotErrors: context.item.attachments
        ?.filter((file) => file.unavailableReason)
        .map((file) => file.unavailableReason),
      ...(error ? { error } : {}),
    }

    if (phase === 'started') {
      this.pending.set(reference, log)
    } else {
      this.pending.delete(reference)
    }

    this.session.record(
      'computer.' + phase,
      log,
      phase === 'failed'
        ? 'error'
        : storageError ||
            context.item.attachments?.some((file) => file.unavailableReason)
          ? 'warn'
          : 'info',
    )
  }

  /** End only the indicators owned by this completed or cancelled turn.
   * @param threadId Conversation owning the operation.
   * @param turnId Completed or cancelled turn identifier.
   */
  finish(threadId: string, turnId: string) {
    const key = JSON.stringify([threadId, turnId])
    const ids = this.indicators.get(key) || []

    this.indicators.delete(key)

    for (const id of ids) {
      if ([...this.indicators.values()].some((active) => active.has(id))) {
        continue
      }

      rmSync(join(privateConfigDirectory(), 'computer-use-indicator-' + id), {
        force: true,
      })
    }
  }

  /** 释放操作日志会话，轮转与保留策略继续由现有日志模块管理。 */
  close() {
    for (const key of this.indicators.keys()) {
      const [threadId, turnId] = JSON.parse(key)

      this.finish(threadId, turnId)
    }

    for (const details of this.pending.values()) {
      this.session?.record(
        'computer.unresolved',
        {
          ...details,
          reason: '代理退出或连接关闭时未收到操作结果，无法确认是否完成',
        },
        'warn',
      )
    }

    this.pending.clear()

    this.session?.end({ reason: 'computer-use runtime closed' })

    this.session = undefined
  }
}
