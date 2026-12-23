import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
  appendFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { CodexThread } from '../codex/types'

interface SyncedSession {
  path: string
  hash: string
  sourceSize: number
  sourceMtime: number
  frozen?: boolean
  index?: string
}

export class DesktopHistorySync {
  private timer?: ReturnType<typeof setInterval>
  private pending?: Promise<number>
  private stopped = false
  private claimed = new Set<string>()

  /** 单向同步桌面会话日志，不复制授权、配置或数据库。
   * @param sourceHome 桌面端的本地数据目录。
   * @param targetHome CLI 独立的数据目录。
   * @param intervalSeconds 自动同步间隔，0 表示关闭。
   */
  constructor(
    private sourceHome: string,
    private targetHome: string,
    private intervalSeconds = 300,
  ) {
    if (!isAbsolute(sourceHome) || !isAbsolute(targetHome)) {
      throw new Error('历史同步目录必须是绝对路径')
    }

    if (
      !Number.isInteger(intervalSeconds) ||
      intervalSeconds < 0 ||
      intervalSeconds > 2147483
    ) {
      throw new Error('CODER_HISTORY_SYNC_SECONDS 必须是非负整数')
    }
  }

  /** 启动前同步一次，随后定期更新；同步失败明确记录但不阻断代理。 */
  async start() {
    if (!this.intervalSeconds) {
      return
    }

    await this.runSafely()

    if (!this.stopped) {
      this.timer = setInterval(
        () => void this.runSafely(),
        this.intervalSeconds * 1000,
      )

      this.timer.unref()
    }
  }

  /** 停止定期同步，已开始的文件同步仍原子完成。 */
  stop() {
    this.stopped = true

    clearInterval(this.timer)
  }

  /** 判断桌面是否仍存在会话，避免手动获取缺失来源时卸载缓存。
   * @param threadId 用户选择的会话标识。
   */
  async hasDesktopThread(threadId: string) {
    return (await this.desktopThreadIds()).has(threadId)
  }

  /** 批量扫描桌面现存会话，包含归档，避免列表中每个会话重复扫描目录。 */
  private async desktopThreadIds() {
    const sources = await Promise.all([
      this.sessionFiles(join(this.sourceHome, 'sessions')),
      this.sessionFiles(join(this.sourceHome, 'archived_sessions')),
    ])

    return new Set(sources.flat().map((path) => basename(path).slice(-42, -6)))
  }

  /** 在 CLI 恢复会话前停止更新该会话，保留双方各自的后续历史。
   * @param threadId 即将在 CLI 端继续执行的会话标识。
   */
  async claim(threadId: string) {
    if (!this.intervalSeconds) {
      return
    }

    this.claimed.add(threadId)

    const previous = this.pending || Promise.resolve(0)
    const pending = previous
      .then(() => this.persistClaim(threadId))
      .finally(() => {
        if (this.pending === pending) {
          this.pending = undefined
        }
      })

    this.pending = pending

    await pending
  }

  /** 保存接管标记，不重新扫描和复制全部桌面历史。
   * @param threadId CLI 即将修改的会话标识。
   */
  private async persistClaim(threadId: string) {
    const manifest = await this.readManifest()
    let changed = false

    for (const [key, entry] of Object.entries(manifest)) {
      if (key.slice(-42, -6) === threadId && !entry.frozen) {
        entry.frozen = true

        changed = true
      }
    }

    if (changed) {
      await this.writeManifest(manifest)
    }

    return 0
  }

  /** 补充桌面可用标记及导入名称，CLI 已改名的会话以本地名称为准。
   * @param threads app-server 返回的会话列表或单个会话。
   * @param forceReload 是否以主动覆盖后的桌面名称为准。
   */
  async decorateThreads(threads: CodexThread[], forceReload = false) {
    if (!threads.length) {
      return
    }

    const [manifest, desktopIds] = await Promise.all([
      this.readManifest(),
      this.desktopThreadIds(),
    ])
    const names = new Map<string, { name: string; frozen: boolean }>()

    for (const [key, entry] of Object.entries(manifest)) {
      if (entry.index) {
        const record = JSON.parse(entry.index) as { thread_name?: string }

        if (record.thread_name) {
          names.set(key.slice(-42, -6), {
            name: record.thread_name,
            frozen: Boolean(entry.frozen),
          })
        }
      }
    }

    for (const thread of threads) {
      thread.desktopAvailable = desktopIds.has(thread.id)

      const imported = names.get(thread.id)

      if (imported && (forceReload || !imported.frozen || !thread.name)) {
        thread.name = imported.name
      }
    }
  }

  /** 记录同步失败，避免定时任务产生未处理的 Promise 拒绝。 */
  private async runSafely() {
    try {
      const count = await this.sync()

      if (count) {
        console.log('桌面历史同步完成：' + count + ' 个会话')
      }
    } catch (error) {
      console.error(
        '桌面历史同步失败：',
        error instanceof Error ? error.message : String(error),
      )
    }
  }

  /** 合并普通同步，主动覆盖单个会话时排在已有操作之后。
   * @param forceThreadId 用户主动选择的会话，省略时保留 CLI 修改保护。
   */
  sync(forceThreadId?: string) {
    if (!this.pending || forceThreadId) {
      const previous = this.pending || Promise.resolve(0)
      const pending = previous
        .catch(() => 0)
        .then(() => this.copySessions(forceThreadId))
        .finally(() => {
          if (this.pending === pending) {
            this.pending = undefined
          }
        })

      this.pending = pending
    }

    return this.pending
  }

  /** 仅扫描普通目录和会话文件，跳过符号链接。
   * @param directory sessions 或 archived_sessions 下的目录。
   */
  private async sessionFiles(directory: string): Promise<string[]> {
    let entries

    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return []
      }

      throw error
    }

    const paths: string[] = []

    for (const entry of entries) {
      if (entry.isDirectory()) {
        paths.push(...(await this.sessionFiles(join(directory, entry.name))))
      } else if (
        entry.isFile() &&
        new RegExp('^rollout-.*\\.jsonl$').test(entry.name)
      ) {
        paths.push(join(directory, entry.name))
      }
    }

    return paths
  }

  /** 流式计算文件指纹，用于保护 CLI 已修改的会话。
   * @param path 待计算的会话文件。
   */
  private async hashFile(path: string) {
    const hash = createHash('sha256')

    for await (const chunk of createReadStream(path)) {
      hash.update(chunk)
    }

    return hash.digest('hex')
  }

  /** 判断文件是否存在，仅把缺失当作正常情况。
   * @param path 待检查文件。
   */
  private async exists(path: string) {
    try {
      await access(path)

      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }

      throw error
    }
  }

  /** 原子复制完整 JSONL 行；写入中的源文件留待下次同步。
   * @param source 源会话日志。
   * @param target CLI 中的独立副本。
   * @param previousHash 上次同步指纹，提交前再次保护 CLI 并发修改。
   * @param forceReload 是否忽略该会话已有的接管标记。
   */
  private async copyStableSession(
    source: string,
    target: string,
    previousHash?: string,
    forceReload = false,
  ) {
    const before = await stat(source)

    if (!before.size) {
      return undefined
    }

    const temporary = target + '.' + randomUUID() + '.tmp'
    let tail = Buffer.alloc(0)

    await mkdir(dirname(target), { recursive: true })

    try {
      await pipeline(
        createReadStream(source),
        new Transform({
          /** 仅输出完整行，保留当前数据块未结束的 JSONL 行。
           * @param chunk 当前二进制数据块。
           * @param _encoding Node 提供的流编码，二进制块不使用。
           * @param callback 通知流已处理当前数据块。
           */
          transform(chunk: Buffer, _encoding, callback) {
            const buffer = Buffer.concat([tail, chunk])
            const end = buffer.lastIndexOf(10)

            if (end >= 0) {
              this.push(buffer.subarray(0, end + 1))
            }

            tail = Buffer.from(buffer.subarray(end + 1))

            callback()
          },
        }),
        createWriteStream(temporary, { flags: 'wx' }),
      )

      const after = await stat(source)

      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        tail.length
      ) {
        return undefined
      }

      const hash = await this.hashFile(temporary)

      if (
        (!forceReload && this.claimed.has(basename(source).slice(-42, -6))) ||
        (previousHash &&
          (!(await this.exists(target)) ||
            (await this.hashFile(target)) !== previousHash))
      ) {
        return undefined
      }

      await rename(temporary, target)

      return { hash, sourceSize: after.size, sourceMtime: after.mtimeMs }
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') {
          throw error
        }
      })
    }
  }

  /** 读取同步状态，损坏时停止同步，避免误覆盖已有历史。 */
  private async readManifest(): Promise<Record<string, SyncedSession>> {
    const path = join(this.targetHome, 'desktop-history-sync.json')

    if (!(await this.exists(path))) {
      return {}
    }

    const entries = JSON.parse(await readFile(path, 'utf8')) as Record<
      string,
      SyncedSession
    >

    for (const entry of Object.values(entries)) {
      if (
        !entry ||
        typeof entry.path !== 'string' ||
        typeof entry.hash !== 'string' ||
        !new RegExp('^(sessions|archived_sessions)[\\\\/]').test(entry.path) ||
        entry.path.split(new RegExp('[\\\\/]')).includes('..') ||
        isAbsolute(entry.path)
      ) {
        throw new Error(
          '桌面历史同步状态损坏，请检查 desktop-history-sync.json',
        )
      }
    }

    return entries
  }

  /** 同步日志，用户手动获取时只强制覆盖指定会话。
   * @param forceThreadId 要覆盖的会话标识，省略时保护 CLI 自己的修改。
   */
  private async copySessions(forceThreadId?: string) {
    const manifest = await this.readManifest()
    const existing = new Map(
      (await this.sessionFiles(join(this.targetHome, 'sessions')))
        .concat(
          await this.sessionFiles(join(this.targetHome, 'archived_sessions')),
        )
        .map((path) => [basename(path), path]),
    )
    const sources = (
      await this.sessionFiles(join(this.sourceHome, 'sessions'))
    ).concat(
      await this.sessionFiles(join(this.sourceHome, 'archived_sessions')),
    )
    const importedIds = new Set<string>()
    let count = 0

    try {
      for (const source of sources) {
        const key = basename(source)
        const id = key.slice(-42, -6)

        if (forceThreadId && id !== forceThreadId) {
          continue
        }

        const entry = manifest[key]
        const path = relative(this.sourceHome, source)
        const target = join(this.targetHome, path)

        if (
          !forceThreadId &&
          (entry?.frozen ||
            this.claimed.has(id) ||
            (!entry && existing.has(key)))
        ) {
          if (entry && this.claimed.has(id)) {
            entry.frozen = true
          }

          continue
        }

        if (entry && !forceThreadId) {
          const previous = join(this.targetHome, entry.path)

          if (
            existing.get(key) !== previous ||
            (await this.hashFile(previous)) !== entry.hash
          ) {
            entry.frozen = true

            continue
          }

          const sourceState = await stat(source)

          if (
            entry.path === path &&
            entry.sourceSize === sourceState.size &&
            entry.sourceMtime === sourceState.mtimeMs
          ) {
            importedIds.add(id)

            continue
          }
        }

        const previousHash = forceThreadId
          ? (await this.exists(target))
            ? await this.hashFile(target)
            : undefined
          : entry?.path === path
            ? entry.hash
            : undefined
        const copied = await this.copyStableSession(
          source,
          target,
          previousHash,
          Boolean(forceThreadId),
        )

        if (forceThreadId && !copied) {
          throw new Error(
            '桌面会话正在写入或本地历史已变化，未覆盖，请稍后点击获取桌面会话按钮重试',
          )
        }

        if (copied) {
          const previous =
            existing.get(key) || (entry && join(this.targetHome, entry.path))

          if (
            previous &&
            previous !== target &&
            (await this.exists(previous))
          ) {
            await unlink(previous)
          }

          if (forceThreadId) {
            this.claimed.delete(id)
          }

          manifest[key] = { path, ...copied }

          importedIds.add(id)

          count++
        }
      }

      await this.syncNames(importedIds, manifest, forceThreadId)

      return count
    } finally {
      await mkdir(this.targetHome, { recursive: true })

      for (const [key, entry] of Object.entries(manifest)) {
        if (this.claimed.has(key.slice(-42, -6))) {
          entry.frozen = true

          importedIds.delete(key.slice(-42, -6))
        }
      }

      await this.writeManifest(manifest)
    }
  }

  /** 原子保存同步记录，失败后保留已有副本的来源状态。
   * @param manifest 各桌面副本的指纹与保护状态。
   */
  private async writeManifest(manifest: Record<string, SyncedSession>) {
    const path = join(this.targetHome, 'desktop-history-sync.json')
    const temporary = path + '.' + randomUUID() + '.tmp'

    await writeFile(temporary, JSON.stringify(manifest), 'utf8')

    await rename(temporary, path)
  }

  /** 仅追加导入会话的名称索引，保留 CLI 其他会话的索引。
   * @param importedIds 仍由桌面同步维护的会话标识。
   * @param manifest 会话来源记录，用于保护 CLI 改名结果。
   * @param forceThreadId 主动覆盖时不保留该会话的 CLI 改名结果。
   */
  private async syncNames(
    importedIds: Set<string>,
    manifest: Record<string, SyncedSession>,
    forceThreadId?: string,
  ) {
    const source = join(this.sourceHome, 'session_index.jsonl')
    const target = join(this.targetHome, 'session_index.jsonl')

    if (!importedIds.size || !(await this.exists(source))) {
      return
    }

    const names = new Map<string, string>()
    const current = new Map<string, string>()

    for (const [path, rows] of [
      [source, names],
      [target, current],
    ] as const) {
      if (!(await this.exists(path))) {
        continue
      }

      const text = await readFile(path, 'utf8')

      for (const line of text.split('\n').slice(0, -1)) {
        if (!line.trim()) {
          continue
        }

        const record = JSON.parse(line) as { id?: string }

        if (record.id && importedIds.has(record.id)) {
          rows.set(record.id, line)
        }
      }
    }

    const updates: string[] = []

    for (const [key, entry] of Object.entries(manifest)) {
      const id = key.slice(-42, -6)
      const line = names.get(id)

      if (!line || entry.frozen || this.claimed.has(id)) {
        continue
      }

      if (
        id !== forceThreadId &&
        entry.index &&
        current.get(id) !== entry.index
      ) {
        entry.frozen = true

        continue
      }

      if (current.get(id) !== line) {
        updates.push(line)
      }

      entry.index = line
    }

    if (updates.length) {
      await appendFile(target, updates.join('\n') + '\n', 'utf8')
    }
  }
}

/** 从代理环境创建定期历史同步任务。
 * @param targetHome CLI 独立的数据目录。
 */
export function createDesktopHistorySync(targetHome: string) {
  return new DesktopHistorySync(
    process.env.CODER_DESKTOP_HOME || join(homedir(), '.codex'),
    targetHome,
    Number(process.env.CODER_HISTORY_SYNC_SECONDS ?? 300),
  )
}
