import { createHash, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  renameSync,
  rmdirSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import {
  knowledgeFileBytes,
  knowledgeImportWarningBytes,
  knowledgeTransferBytes,
  type KnowledgeOriginalFile,
} from '@coder/protocol/personalKnowledge'
import { readWordText } from './knowledgeWord.mjs'
import { knowledgeDisplayName } from './KnowledgeSourcePaths'

type Upload = KnowledgeOriginalFile & {
  offset: number
  path: string
  touched: number
  hash: ReturnType<typeof createHash>
}

/** Resolve the owned filename, with its original extension for native previews.
 * @param folder Registered source directory.
 * @param name Original display filename.
 * @param classified Whether the source uses a readable original filename.
 */
export function knowledgeOriginalPath(
  folder: string,
  name: string,
  classified = false,
) {
  const extension = extname(name)
  const suffix = new RegExp('^\\.[a-z\\d]{1,20}$', 'i').test(extension)
    ? extension
    : ''
  const base = classified
    ? '原件 - ' + knowledgeDisplayName(basename(name, extension), 48)
    : 'original'

  return join(folder, base + suffix)
}

/** 按电脑实际支持的操作给出资料盘空间不足提示。 */
export function knowledgeStorageFullMessage() {
  return process.platform === 'win32' && process.env.CODER_DOCKER !== '1'
    ? '资料盘空间不足，请在设置 → 存储迁移中选择容量充足的磁盘'
    : '资料盘空间不足，请释放空间后重试'
}

/** Store uploaded originals in a temporary directory until their metadata is committed. */
export class KnowledgeOriginals {
  private uploads = new Map<string, Upload>()

  /** Use the current knowledge data directory for space checks and atomic publication.
   * @param folder 返回资料库原件存储目录的回调。
   */
  constructor(private folder: () => string) {}

  /** Report transfers that must finish before taking the storage offline. */
  get busy() {
    return this.uploads.size > 0
  }

  /** Close a single staged upload, using only filenames created by this service.
   * @param id 待清理的上传标识。
   * @param upload 服务端保存的上传状态。
   */
  private remove(id: string, upload: Upload) {
    this.uploads.delete(id)

    try {
      unlinkSync(join(upload.path, 'original'))
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw cause
      }
    }

    rmdirSync(upload.path)
  }

  /** Discard uploads whose clients have not sent any data for twenty minutes. */
  expire() {
    for (const [id, upload] of this.uploads) {
      if (Date.now() - upload.touched > 20 * 60_000) {
        this.remove(id, upload)
      }
    }
  }

  /** Validate metadata and reserve a private staging file.
   * @param input 原文件名和总字节数。
   */
  begin(input: Record<string, unknown>) {
    this.expire()
    const { name, size } = input

    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 255 ||
      new RegExp('[\\\\/\\p{Cc}]', 'u').test(name) ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size < 0
    ) {
      return { error: '文件名或文件大小无效' }
    }

    if (size > knowledgeImportWarningBytes && input.confirmLarge !== true) {
      return { error: '文件已超过 1 GB，请确认添加' }
    }

    if (this.uploads.size >= 4) {
      return { error: '正在上传其他资料，请稍后再试' }
    }

    const folder = this.folder()
    const stat = statfsSync(folder)
    const reserved = [...this.uploads.values()].reduce(
      (sum, upload) => sum + upload.size - upload.offset,
      0,
    )

    if (stat.bavail * stat.bsize < reserved + size + 1024 ** 2) {
      return {
        error: knowledgeStorageFullMessage(),
      }
    }

    const id = randomUUID()
    const path = join(folder, '.upload-' + id)

    mkdirSync(path, { mode: 0o700 })

    try {
      writeFileSync(join(path, 'original'), '', { flag: 'wx', mode: 0o600 })
    } catch (cause) {
      rmdirSync(path)
      throw cause
    }

    this.uploads.set(id, {
      name,
      size,
      offset: 0,
      path,
      touched: Date.now(),
      hash: createHash('sha256'),
    })

    return { id }
  }

  /** Append the next validated chunk, or acknowledge a prior successfully written chunk.
   * @param input 上传标识、偏移量和 Base64 数据。
   */
  chunk(input: Record<string, unknown>) {
    const upload =
      typeof input.id === 'string' ? this.uploads.get(input.id) : undefined
    const { offset, data } = input

    if (
      !upload ||
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof data !== 'string' ||
      data.length > (knowledgeTransferBytes / 3) * 4 ||
      data.length % 4 ||
      !new RegExp('^[A-Za-z0-9+/]+={0,2}$').test(data)
    ) {
      return { error: '文件传输已失效，请重新上传' }
    }

    const bytes = Buffer.from(data, 'base64')

    if (offset < upload.offset && offset + bytes.length === upload.offset) {
      return { offset: upload.offset }
    }

    if (offset !== upload.offset || offset + bytes.length > upload.size) {
      return { error: '文件传输不完整，请重新上传' }
    }

    appendFileSync(join(upload.path, 'original'), bytes)

    upload.hash.update(bytes)

    upload.offset += bytes.length

    upload.touched = Date.now()

    return { offset: upload.offset }
  }

  /** Remove a pending file after a cancelled or unsuccessful import.
   * @param id 取消的上传标识。
   */
  cancel(id: unknown) {
    const upload = typeof id === 'string' ? this.uploads.get(id) : undefined

    if (upload && typeof id === 'string') {
      this.remove(id, upload)
    }

    return { cancelled: true }
  }

  /** Validate a completed upload and return its server-owned staging record.
   * @param id 上传标识。
   */
  private completeUpload(id: unknown) {
    const upload = typeof id === 'string' ? this.uploads.get(id) : undefined

    if (!upload || upload.offset !== upload.size) {
      throw new Error('文件传输不完整，请重新选择文件')
    }

    return upload
  }

  /** Resolve the staged file of a complete upload without extracting its contents.
   * @param id 上传标识。
   */
  completedPath(id: unknown) {
    return join(this.completeUpload(id).path, 'original')
  }

  /** Remove pending uploads when their owning service stops. */
  clear() {
    for (const [id, upload] of this.uploads) {
      try {
        this.remove(id, upload)
      } catch {
        console.warn('无法清理资料上传暂存文件')
      }
    }
  }

  /** Return a completed original and extract searchable text when the format supports it.
   * @param id 已接收全部分块的上传标识。
   */
  async completed(id: unknown) {
    const upload = this.completeUpload(id)
    const path = join(upload.path, 'original')
    let text = ''

    try {
      if (new RegExp('\\.docx$', 'i').test(upload.name)) {
        text = await readWordText(path)
      } else if (
        new RegExp(
          '\\.(?:txt|md|markdown|csv|tsv|json|log|xml|yaml|yml|ini|toml)$',
          'i',
        ).test(upload.name)
      ) {
        const fd = openSync(path, 'r')

        try {
          const bytes = Buffer.alloc(Math.min(upload.size, knowledgeFileBytes))

          readSync(fd, bytes, 0, bytes.length, 0)
          const encoding =
            bytes[0] === 0xff && bytes[1] === 0xfe
              ? 'utf-16le'
              : bytes[0] === 0xfe && bytes[1] === 0xff
                ? 'utf-16be'
                : 'utf-8'

          text = new TextDecoder(encoding, { fatal: true }).decode(bytes, {
            stream: upload.size > bytes.length,
          })
        } finally {
          closeSync(fd)
        }
      }
    } catch {
      // Unreadable text never prevents preservation of the original file.
    }

    text = text
      .replace(new RegExp('[\\p{Cc}]', 'gu'), (char) =>
        new RegExp('[\\r\\n\\t]').test(char) ? char : ' ',
      )
      .trim()
    const buffer = Buffer.from(text)
    const excerpt = new TextDecoder().decode(
      buffer.subarray(0, knowledgeFileBytes),
      { stream: buffer.length > knowledgeFileBytes },
    )

    return {
      name: upload.name,
      size: upload.size,
      digest: upload.hash.copy().digest('hex'),
      path,
      excerpt,
    }
  }

  /** Move a completed original into the private source staging directory.
   * @param original 完成接收的原件。
   * @param folder 本条资料的暂存目录。
   */
  move(
    original: Awaited<ReturnType<KnowledgeOriginals['completed']>>,
    folder: string,
  ) {
    renameSync(
      original.path,
      knowledgeOriginalPath(folder, original.name, true),
    )
  }

  /** Read a bounded portion of a registered original without accepting a caller path.
   * @param path 已验证的原件路径。
   * @param file 登记的文件名和大小。
   * @param offset 首个待读取字节的位置。
   */
  read(path: string, file: KnowledgeOriginalFile, offset: unknown) {
    if (
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > file.size
    ) {
      return { error: '文件读取位置无效' }
    }

    const fd = openSync(path, 'r')

    try {
      const bytes = Buffer.alloc(
        Math.min(knowledgeTransferBytes, file.size - offset),
      )
      const read = readSync(fd, bytes, 0, bytes.length, offset)

      if (read !== bytes.length) {
        return { error: '原件读取不完整' }
      }

      return { data: bytes.toString('base64'), offset: offset + read }
    } finally {
      closeSync(fd)
    }
  }
}
