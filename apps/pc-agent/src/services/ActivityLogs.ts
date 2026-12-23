import { randomUUID } from 'node:crypto'
import { appendFileSync, lstatSync, mkdirSync } from 'node:fs'
import {
  appendFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
} from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import {
  activitySecretKey,
  activityMetadata,
  sanitizeActivity,
} from '@coder/protocol/activityLogs'
import type {
  ActivityLogLevel,
  ActivityLogList,
  ActivityLogPage,
  ClientActivity,
} from '@coder/protocol/activityLogs'

const dayPattern = new RegExp('^\\d{4}-\\d{2}-\\d{2}$')
const filePattern = new RegExp(
  '^\\d{2}-\\d{2}-\\d{2}-\\d{3}-[a-f0-9-]{36}\\.log\\.txt$',
)
const pageBytes = 64 * 1024

/** 使用电脑本地日期分组，与用户日历保持一致。
 * @param date 事件发生的电脑时间。
 */
function dayName(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

/** 一次连接的日志上下文；跨天保留会话标识，文件随当天目录轮转。 */
export class ActivityLogSession {
  readonly id = randomUUID()
  readonly startedAt: string
  readonly name: string
  private sequence = 0
  private requests = new Map<string, number>()
  private clientIds = new Set<string>()
  private ended = false
  private connectedAt: Date

  /** 固定连接开始时间和文件名，确保同时连接不会覆盖。
   * @param logs 共享的日志存储模块。
   * @param at 连接建立时刻。
   */
  constructor(
    private logs: ActivityLogs,
    at: Date,
  ) {
    this.startedAt = at.toISOString()

    this.connectedAt = new Date(at.getTime())

    this.name =
      [at.getHours(), at.getMinutes(), at.getSeconds()]
        .map((part) => String(part).padStart(2, '0'))
        .join('-') +
      '-' +
      String(at.getMilliseconds()).padStart(3, '0') +
      '-' +
      this.id +
      '.log.txt'
  }

  /** 连接首小时使用连接时间，跨整点后使用整点时间，保留同一会话标识。
   * @param at 当前电脑时间。
   */
  fileName(at: Date) {
    const hour = new Date(at.getTime())

    hour.setMinutes(0, 0, 0)
    const firstHour = new Date(this.connectedAt.getTime())

    firstHour.setMinutes(0, 0, 0)

    if (hour.getTime() === firstHour.getTime()) {
      return this.name
    }

    return (
      String(at.getHours()).padStart(2, '0') +
      '-00-00-000-' +
      this.id +
      '.log.txt'
    )
  }

  /** 追加统一格式的会话事件。
   * @param event 事件名。
   * @param details 操作参数、结果或错误。
   * @param level 诊断级别。
   */
  record(
    event: string,
    details: unknown = {},
    level: ActivityLogLevel = 'info',
  ) {
    this.logs.write(this, { sequence: ++this.sequence, event, level, details })
  }

  /** 记录业务请求及其开始时间，心跳和日志查询不产生重复正文。
   * @param requestId 原协议请求标识。
   * @param action 业务动作。
   * @param payload 业务参数。
   */
  request(requestId: string, action: string, payload: unknown) {
    if (
      [
        'transport.ping',
        'device.memory',
        'device.processMemory',
        'thread.resourceProcess',
        'browser.scroll',
        'browser.resize',
        'browser.watch',
      ].includes(action) ||
      action.startsWith('logs.')
    ) {
      return
    }

    this.logs.protect(payload)

    this.requests.set(requestId, Date.now())

    this.record('request.started', { requestId, action, payload })
  }

  /** 将响应与请求关联，记录摘要、耗时和完整错误堆栈。
   * @param requestId 原协议请求标识。
   * @param action 业务动作。
   * @param result 业务结果。
   * @param error 可选失败原因。
   */
  response(
    requestId: string,
    action: string,
    result: unknown,
    error?: unknown,
  ) {
    const started = this.requests.get(requestId)

    this.requests.delete(requestId)

    if (started !== undefined) {
      this.record(
        error ? 'request.failed' : 'request.completed',
        {
          requestId,
          action,
          durationMs: Date.now() - started,
          result,
          ...(error ? { error } : {}),
        },
        error ? 'error' : 'info',
      )
    } else if (error) {
      this.record('request.rejected', { requestId, action, error }, 'error')
    }
  }

  /** 接收客户端补充的本地交互和离线诊断，按事件 ID 去重。
   * @param value 已认证连接发送的事件批次。
   */
  client(value: unknown) {
    const entries = (value as { entries?: unknown })?.entries

    if (!Array.isArray(entries) || entries.length > 50) {
      throw new Error('日志批次格式无效')
    }

    for (const item of entries as ClientActivity[]) {
      if (
        !item ||
        typeof item.id !== 'string' ||
        item.id.length > 100 ||
        typeof item.at !== 'string' ||
        !Number.isFinite(Date.parse(item.at)) ||
        typeof item.event !== 'string' ||
        !new RegExp(
          '^(?:ui|app|client|connection|request)\\.[a-zA-Z0-9_.-]{1,100}$',
        ).test(item.event) ||
        !['info', 'warn', 'error'].includes(item.level)
      ) {
        throw new Error('日志事件格式无效')
      }
    }

    for (const item of entries as ClientActivity[]) {
      if (!this.clientIds.has(item.id)) {
        this.record(
          'client.' + item.event,
          { clientEventId: item.id, clientAt: item.at, details: item.details },
          item.level,
        )

        this.clientIds.add(item.id)
      }
    }

    if (this.clientIds.size > 2000) {
      this.clientIds = new Set([...this.clientIds].slice(-1000))
    }

    return { accepted: entries.length }
  }

  /** 落盘失败时撤销去重标记，允许客户端原样重试。
   * @param value 未确认持久化的事件批次。
   */
  retryClient(value: unknown) {
    for (const item of (value as { entries: ClientActivity[] }).entries) {
      this.clientIds.delete(item.id)
    }
  }

  /** 连接结束时只记录一次，保留尚未完成的请求标识供排查。
   * @param details 关闭码、原因和是否由服务退出触发。
   */
  end(details: unknown) {
    if (!this.ended) {
      this.ended = true

      this.record('connection.ended', {
        details,
        pendingRequests: [...this.requests.keys()],
      })

      this.logs.endSession(this)
    }
  }
}

/** 独立的连接审计存储；所有追加和清理串行执行，业务请求不等待磁盘。 */
export class ActivityLogs {
  readonly directory: string
  error = ''
  failures = 0
  private pending: Promise<void> = Promise.resolve()
  private buffered = new Map<
    string,
    { day: string; name: string; lines: string[] }
  >()
  private batchTimer?: ReturnType<typeof setTimeout>
  private maintenance?: ReturnType<typeof setTimeout>
  private sessions = new Set<ActivityLogSession>()
  private disposed = false
  private secrets = new Set<string>()
  private cleanedAt = 0
  private fileErrors = new Map<string, string>()

  /** 设置私有日志根目录和可替换时钟，测试不接触真实用户日志。
   * @param directory 现有 coder 私有目录下的 log 目录。
   * @param now 电脑时钟。
   */
  constructor(
    directory = join(privateConfigDirectory(), 'log'),
    private now = () => new Date(),
  ) {
    this.directory = resolve(directory)

    this.scheduleHour()
  }

  /** 对齐下一次整点，为仍在线的连接建新文件，即使期间没有业务请求。 */
  private scheduleHour() {
    if (this.disposed) {
      return
    }
    const at = this.now()
    const next = new Date(at.getTime())

    next.setHours(next.getHours() + 1, 0, 0, 0)

    this.maintenance = setTimeout(
      () => {
        for (const session of this.sessions) {
          session.record('log.hour_started', { connectedAt: session.startedAt })
        }

        void this.flush()

        this.pending = this.pending
          .then(async () => {
            await this.ensureDirectory()

            await this.prune()
          })
          .catch((cause: unknown) => this.failed(cause))

        this.scheduleHour()
      },
      Math.max(1, next.getTime() - at.getTime()),
    )

    this.maintenance.unref()
  }

  /** 收集凭据字段的值，用于清理同一密钥在错误文本中的回显。
   * @param value 认证或配置参数。
   */
  protect(value: unknown) {
    if (!value || typeof value !== 'object') {
      return
    }

    for (const [key, field] of Object.entries(value)) {
      if (activitySecretKey(key) && typeof field === 'string' && field) {
        this.secrets.add(field)
      } else if (field && typeof field === 'object') {
        this.protect(field)
      }
    }
  }

  /** 从 WebSocket 建立时创建会话，认证失败也保留访问记录。
   * @param details 连接来源、代理端口及运行环境。
   */
  start(details: unknown) {
    const session = new ActivityLogSession(this, this.now())

    this.sessions.add(session)

    session.record('connection.started', details)

    return session
  }

  /** 停止已关闭连接的整点轮转。
   * @param session 已结束的连接。
   */
  endSession(session: ActivityLogSession) {
    this.sessions.delete(session)
  }

  /** 保证日志根目录不是符号链接，防止日志 API 越过私有目录。
   * @param day 可选日期子目录。
   */
  private async ensureDirectory(day?: string) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })

    if ((await lstat(this.directory)).isSymbolicLink()) {
      throw new Error('日志目录不能是符号链接')
    }

    if (day) {
      const target = join(this.directory, day)

      await mkdir(target, { recursive: true, mode: 0o700 })

      if ((await lstat(target)).isSymbolicLink()) {
        throw new Error('日志日期目录不能是符号链接')
      }
    }
  }

  /** 自动删除今天之前第七天及更早的日志，只处理本模块日期目录。 */
  private async prune() {
    const cutoff = new Date(this.now().getTime())

    cutoff.setDate(cutoff.getDate() - 6)
    const oldest = dayName(cutoff)
    const root = await realpath(this.directory)

    for (const item of await readdir(this.directory, { withFileTypes: true })) {
      if (
        !dayPattern.test(item.name) ||
        item.name >= oldest ||
        !item.isDirectory() ||
        item.isSymbolicLink()
      ) {
        continue
      }

      const target = join(this.directory, item.name)
      const location = relative(root, await realpath(target))

      if (
        !location ||
        isAbsolute(location) ||
        location === '..' ||
        location.startsWith('..' + sep)
      ) {
        throw new Error('拒绝清理日志目录以外的路径')
      }

      await rm(target, { recursive: true, force: true })
    }

    this.cleanedAt = this.now().getTime()
  }

  /** 追加 JSON Lines 文本，写入失败报告到状态和 stderr，后续写入仍可恢复。
   * @param session 当前连接。
   * @param entry 日志条目。
   */
  write(session: ActivityLogSession, entry: Record<string, unknown>) {
    const at = this.now()
    const day = dayName(at)
    let line: string

    try {
      line =
        JSON.stringify(
          sanitizeActivity(
            activityMetadata({
              at: at.toISOString(),
              sessionId: session.id,
              connectedAt: session.startedAt,
              ...entry,
            }),
            this.secrets,
          ),
        ) + '\n'
    } catch (cause) {
      this.failed(cause)

      return
    }

    const name = session.fileName(at)
    const key = day + '/' + name
    let batch = this.buffered.get(key)

    if (!batch) {
      batch = { day, name, lines: [] }

      this.buffered.set(key, batch)
    }

    batch.lines.push(line)

    if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => void this.flush(), 200)
    }
  }

  /** 保留写盘错误的可见状态，失败不会切断业务连接。
   * @param cause 文件系统失败原因。
   */
  private failed(cause: unknown) {
    this.failures++

    this.error =
      '日志写入失败：' +
      String(
        sanitizeActivity(
          cause instanceof Error ? cause.message : String(cause),
          this.secrets,
        ),
      )

    process.stderr.write(this.error + '\n')
  }

  /** 等待已入队的日志落盘，供读取、退出和测试使用。 */
  async flush() {
    clearTimeout(this.batchTimer)

    this.batchTimer = undefined
    const batches = [...this.buffered.values()]

    this.buffered.clear()

    if (batches.length) {
      this.pending = this.pending.then(async () => {
        for (const batch of batches) {
          const target = join(this.directory, batch.day, batch.name)

          try {
            await this.ensureDirectory(batch.day)

            if (
              !this.cleanedAt ||
              this.now().getTime() - this.cleanedAt >= 3600000
            ) {
              await this.prune()
            }
            const existing = await lstat(target).catch(
              (cause: NodeJS.ErrnoException) => {
                if (cause.code !== 'ENOENT') {
                  throw cause
                }

                return undefined
              },
            )

            if (existing?.isSymbolicLink()) {
              throw new Error('拒绝写入链接日志')
            }

            await appendFile(target, batch.lines.join(''), {
              encoding: 'utf8',
              mode: 0o600,
            })

            this.fileErrors.delete(target)

            this.error = [...this.fileErrors.values()].pop() || ''
          } catch (cause) {
            this.failed(cause)

            this.fileErrors.set(target, this.error)
          }
        }
      })
    }

    await this.pending
  }

  /** 致命异常退出前同步落盘；只在崩溃监控中使用，不影响常规操作性能。
   * @param error 未捕获异常与来源。
   * @param event 致命异常或服务启动失败事件名。
   */
  critical(error: unknown, event = 'agent.uncaught_exception') {
    const at = this.now()
    const session = new ActivityLogSession(this, at)
    const directory = join(this.directory, dayName(at))

    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })

      if (lstatSync(this.directory).isSymbolicLink()) {
        throw new Error('日志目录不能是符号链接')
      }

      mkdirSync(directory, { recursive: true, mode: 0o700 })

      if (lstatSync(directory).isSymbolicLink()) {
        throw new Error('日志日期目录不能是符号链接')
      }

      appendFileSync(
        join(directory, session.name),
        JSON.stringify(
          sanitizeActivity(
            activityMetadata({
              at: at.toISOString(),
              sessionId: session.id,
              event,
              level: 'error',
              details: error,
            }),
            this.secrets,
          ),
        ) + '\n',
        { encoding: 'utf8', mode: 0o600 },
      )
    } catch (cause) {
      this.failed(cause)
    }
  }

  /** 停止清理计时器并等待最后的记录写入。 */
  async dispose() {
    this.disposed = true

    clearTimeout(this.maintenance)

    for (const session of this.sessions) {
      session.end({ reason: 'log.module_disposed' })
    }

    await this.flush()
  }

  /** 列出近七天内某日的连接日志，按连接开始时间倒序分页。
   * @param value 日期和分页偏移。
   */
  async list(value: unknown = {}): Promise<ActivityLogList> {
    await this.flush()

    await this.ensureDirectory()

    await this.prune()
    const input = value as { day?: unknown; offset?: unknown }
    const offset = input?.offset ?? 0

    if (!Number.isSafeInteger(offset) || Number(offset) < 0) {
      throw new Error('日志分页参数无效')
    }
    const days = (await readdir(this.directory, { withFileTypes: true }))
      .filter(
        (item) =>
          item.isDirectory() &&
          !item.isSymbolicLink() &&
          dayPattern.test(item.name),
      )
      .map((item) => item.name)
      .sort()
      .reverse()
    const day = input?.day ?? days[0] ?? ''

    if (typeof day !== 'string' || (day && !days.includes(day))) {
      throw new Error('日志日期不存在或已过期')
    }
    const names = day
      ? (await readdir(join(this.directory, day), { withFileTypes: true }))
          .filter(
            (item) =>
              item.isFile() &&
              !item.isSymbolicLink() &&
              filePattern.test(item.name),
          )
          .map((item) => item.name)
          .sort()
          .reverse()
      : []
    const files = await Promise.all(
      names.slice(Number(offset), Number(offset) + 50).map(async (name) => {
        const info = await lstat(join(this.directory, day, name))

        return {
          id: day + '/' + name,
          name,
          bytes: info.size,
          modifiedAt: info.mtime.toISOString(),
        }
      }),
    )

    return {
      directory: this.directory,
      days,
      day,
      files,
      hasMore: names.length > Number(offset) + 50,
      error: this.error,
    }
  }

  /** 有界读取文本分页；默认展示末尾，保留完整磁盘文件供 AI 分析。
   * @param value 受限的日志标识和可选字节偏移。
   */
  async read(value: unknown): Promise<ActivityLogPage> {
    const input = value as { id?: unknown; offset?: unknown }
    const parts = typeof input?.id === 'string' ? input.id.split('/') : []

    if (
      parts.length !== 2 ||
      !dayPattern.test(parts[0]) ||
      !filePattern.test(parts[1])
    ) {
      throw new Error('日志文件标识无效')
    }

    await this.flush()

    const target = join(this.directory, ...parts)

    for (const path of [
      this.directory,
      join(this.directory, parts[0]),
      target,
    ]) {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new Error('拒绝读取链接日志')
      }
    }
    const file = await open(target, 'r')

    try {
      const info = await file.stat()

      if (!info.isFile()) {
        throw new Error('日志文件无效')
      }
      const tail = input.offset === undefined
      let offset = tail
        ? Math.max(0, info.size - pageBytes)
        : Number(input.offset)

      if (!Number.isSafeInteger(offset) || offset < 0 || offset > info.size) {
        throw new Error('日志读取位置无效')
      }
      const buffer = Buffer.alloc(pageBytes)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      let bytes = buffer.subarray(0, bytesRead)

      if (tail && offset > 0) {
        const firstLine = bytes.indexOf(10)

        if (firstLine >= 0 && firstLine < bytes.length - 1) {
          offset += firstLine + 1

          bytes = bytes.subarray(firstLine + 1)
        } else {
          while (bytes.length && (bytes[0] & 0xc0) === 0x80) {
            offset++

            bytes = bytes.subarray(1)
          }
        }
      }
      const decoder = new StringDecoder('utf8')
      const text =
        decoder.write(bytes) +
        (offset + bytes.length >= info.size ? decoder.end() : '')

      return {
        id: String(input.id),
        path: target,
        text,
        offset,
        nextOffset: offset + Buffer.byteLength(text),
        totalBytes: info.size,
      }
    } finally {
      await file.close()
    }
  }
}

let instance: ActivityLogs | undefined

/** 所有网关共用电脑私有目录的独立日志模块。 */
export function activityLogs() {
  instance ??= new ActivityLogs()

  return instance
}
