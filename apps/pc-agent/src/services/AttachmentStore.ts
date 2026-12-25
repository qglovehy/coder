import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  writeFileSync,
  appendFileSync,
  renameSync,
  readFileSync,
  rmSync,
  statSync,
  existsSync,
  openSync,
  readSync,
  closeSync,
  realpathSync,
  fstatSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, relative, isAbsolute, basename, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resourceFileType } from '@coder/protocol/resources'
import { sanitizeRichText } from './WebPage'
import type { RemoteWebPage } from '@coder/protocol/remote'
import type { AgentClient } from '../websocket/AgentGateway'
import type { RemoteAttachment } from '@coder/protocol/remote'
import { attachmentLimits } from '@coder/protocol/attachments'

/** 校验图片文件头，拒绝将其他电脑文件伪装成图片传输。
 * @param bytes 图片原始字节。
 * @param mime 扩展名对应的受支持图片类型。
 */
export function isAttachmentImage(bytes: Buffer, mime: string) {
  if (mime === 'image/png') {
    return bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }

  if (mime === 'image/jpeg') {
    return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
  }

  if (mime === 'image/gif') {
    return ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))
  }

  return (
    mime === 'image/webp' &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  )
}

/** 将有限的文本字节转换成预览，保留原文件路径供相对链接使用。
 * @param projectId 文件所属项目。
 * @param name 原文件名。
 * @param mime 可信的文件类型。
 * @param sourcePath 文件路径或附件名称。
 * @param bytes 已读取的文件内容。
 * @param preserveHtml 是否保留 HTML 源码供只读分析。
 */
export function resourceTextPreview(
  projectId: string,
  name: string,
  mime: string,
  sourcePath: string,
  bytes: Buffer,
  preserveHtml = false,
): RemoteWebPage {
  const kind = resourceFileType(name, mime).kind

  if (kind !== 'html' && kind !== 'markdown' && kind !== 'text') {
    throw new Error('该文件需要使用文档查看器打开')
  }
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)

  if (text.includes('\0')) {
    throw new Error('文件包含二进制内容，无法预览')
  }
  const content = text.slice(0, 60000)

  return {
    url: sourcePath,
    projectId,
    title: name,
    text:
      kind === 'html' && !preserveHtml ? sanitizeRichText(content) : content,
    truncated: text.length > content.length,
    format: kind,
  }
}

/** Read a Base64-aligned block of a validated original.
 * @param path 已校验的原件路径。
 * @param size 已校验的原件长度。
 * @param start 客户端的字节偏移。
 */
export function readAttachmentChunk(path: string, size: number, start: unknown) {
  const offset = Number(start)

  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size) {
    throw new Error('附件读取位置无效')
  }
  const file = openSync(path, 'r')
  const bytes = Buffer.alloc(
    Math.min(Math.floor(attachmentLimits.chunkBytes / 3) * 3, size - offset),
  )

  try {
    const length = readSync(file, bytes, 0, bytes.length, offset)

    return {
      data: bytes.subarray(0, length).toString('base64'),
      offset: offset + length,
    }
  } finally {
    closeSync(file)
  }
}

export interface StoredAttachment extends RemoteAttachment {
  path: string
  projectId: string
  sourcePath?: string
}
interface Upload {
  attachment: StoredAttachment
  owner: AgentClient
  offset: number
  touched: number
}

/** 分块附件只落盘电脑，随机目录隔离文件名和连接归属。 */
export class AttachmentStore {
  private uploads = new Map<string, Upload>()
  private watched = new WeakSet<AgentClient>()
  private claimed = new WeakMap<AgentClient, Set<string>>()
  private timer: ReturnType<typeof setInterval>

  /** 保存工具真实返回的截图，稳定引用支持重连和历史重放，不接受客户端路径。
   * @param projectId 已验证的项目归属。
   * @param reference 原生会话、执行项及图像序号。
   * @param data 工具返回的 base64 图片。
   * @param mime 图片声明格式，必须与文件头匹配。
   */
  snapshotToolImage(
    projectId: string,
    reference: string,
    data: string,
    mime: string,
  ): RemoteAttachment {
    const extensions: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
    }

    if (
      !extensions[mime] ||
      !data ||
      data.length > Math.ceil((attachmentLimits.fileBytes * 4) / 3) + 4 ||
      !new RegExp('^[A-Za-z0-9+/]*={0,2}$').test(data)
    ) {
      throw new Error('操作截图格式无效或超过附件大小上限')
    }
    const bytes = Buffer.from(data, 'base64')

    if (
      !bytes.length ||
      bytes.length > attachmentLimits.fileBytes ||
      !isAttachmentImage(bytes, mime)
    ) {
      throw new Error('操作截图格式无效或超过附件大小上限')
    }
    const digest = createHash('sha256').update(bytes).digest('hex')
    const id = this.referenceId(
      'tool-image',
      projectId,
      reference + ':' + digest,
    )
    const directory = join(this.root, id)

    if (existsSync(join(directory, 'metadata.json'))) {
      return this.public(this.queued(projectId, [id])[0])
    }
    const name = '操作截图-' + id.slice(0, 8) + '.' + extensions[mime]
    const item: StoredAttachment = {
      id,
      projectId,
      name,
      mime,
      kind: 'image',
      size: bytes.length,
      path: join(directory, 'file-' + name),
    }

    mkdirSync(directory, { mode: 0o700 })

    try {
      writeFileSync(item.path, bytes, { mode: 0o600 })

      writeFileSync(join(directory, 'metadata.json'), JSON.stringify(item), {
        mode: 0o600,
      })
    } catch (cause) {
      rmSync(directory, { recursive: true, force: true })
      throw cause
    }

    return this.public(item)
  }

  /** 按会话执行项持久化截图索引，CLI 历史省略图片时仍可恢复。
   * @param projectId 已验证的项目。
   * @param reference 会话与执行项组成的稳定引用。
   * @param item 已转存截图的操作记录。
   */
  rememberToolImages(
    projectId: string,
    reference: string,
    item: { text: string; attachments?: RemoteAttachment[] },
  ) {
    const directory = join(
      this.root,
      this.referenceId('tool-images', projectId, reference),
    )

    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const temporary = join(directory, randomUUID() + '.tmp')

    try {
      writeFileSync(
        temporary,
        JSON.stringify({
          projectId,
          text: item.text,
          attachments: item.attachments,
        }),
        { mode: 0o600 },
      )

      renameSync(temporary, join(directory, 'tool-images.json'))
    } finally {
      if (existsSync(temporary)) {
        rmSync(temporary)
      }
    }
  }

  /** 读取后端生成的截图索引，项目隔离且不接受外部路径。
   * @param projectId 已验证的项目。
   * @param reference 会话与执行项组成的稳定引用。
   */
  restoreToolImages(
    projectId: string,
    reference: string,
  ): { text: string; attachments?: RemoteAttachment[] } | undefined {
    const path = join(
      this.root,
      this.referenceId('tool-images', projectId, reference),
      'tool-images.json',
    )

    if (!existsSync(path)) {
      return
    }
    const record = JSON.parse(readFileSync(path, 'utf8'))

    if (
      record.projectId !== projectId ||
      typeof record.text !== 'string' ||
      !Array.isArray(record.attachments)
    ) {
      throw new Error('操作截图索引无效')
    }

    return { text: record.text, attachments: record.attachments }
  }

  /** 把项目内文件保存为不可变附件副本，复用现有分块传输。
   * @param projectId 已验证的项目标识。
   * @param cwd 项目的真实工作目录。
   * @param target 消息里的相对路径或电脑绝对路径。
   * @param imageOnly 是否只接受经过文件头校验的图片。
   */
  snapshot(
    projectId: string,
    cwd: string,
    target: string,
    imageOnly = false,
  ): RemoteAttachment {
    const path = target.startsWith('file:')
      ? fileURLToPath(target)
      : target.replace(new RegExp('^\\/([a-z]:[\\\\/])', 'i'), '$1')
    const root = realpathSync(cwd)
    const source = realpathSync(resolve(root, path))
    const within = relative(root, source)

    if (
      !within ||
      isAbsolute(within) ||
      within === '..' ||
      within.startsWith('..' + sep)
    ) {
      throw new Error('只能打开当前项目目录中的文件')
    }

    return this.snapshotFile(projectId, source, undefined, imageOnly)
  }

  /** 恢复本机 Codex 历史附件，普通引用限于项目，剪贴板图片限于系统临时目录。
   * @param projectId 已验证的项目标识。
   * @param cwd 已校验的会话工作目录。
   * @param target 原始会话内的文件路径，客户端不能指定。
   * @param reference 会话、消息及文件组成的稳定标识。
   * @param image 是否必须验证为受支持的图片。
   * @param nativeImage 是否来自 Codex 结构化 localImage 内容块。
   */
  snapshotImported(
    projectId: string,
    cwd: string,
    target: string,
    reference: string,
    image: boolean,
    nativeImage: boolean,
  ): RemoteAttachment {
    const id = this.referenceId('imported', projectId, reference)

    if (existsSync(join(this.root, id, 'metadata.json'))) {
      return this.public(this.queued(projectId, [id])[0])
    }
    const path = target.startsWith('file:')
      ? fileURLToPath(target)
      : target.replace(new RegExp('^\\/([a-z]:[\\\\/])', 'i'), '$1')
    let source: string

    try {
      source = realpathSync(resolve(cwd, path))
    } catch {
      throw new Error('原文件已移动或删除')
    }
    const within = relative(realpathSync(cwd), source)
    const outside =
      isAbsolute(within) || within === '..' || within.startsWith('..' + sep)
    const temporary = relative(realpathSync(tmpdir()), source)
    const clipboard =
      image &&
      new RegExp(
        '^codex-clipboard-[\\w-]+\\.(?:png|jpe?g|webp|gif)$',
        'i',
      ).test(basename(source)) &&
      !isAbsolute(temporary) &&
      temporary !== '..' &&
      !temporary.startsWith('..' + sep)

    if (outside && !(image && nativeImage) && !clipboard) {
      throw new Error('原文件不在当前项目中，无法读取')
    }

    return this.snapshotFile(projectId, source, id, image)
  }

  /** 保存会话工具实际查看的图片，路径仅由已校验的 Codex 记录提供。
   * @param projectId 已验证的项目标识。
   * @param cwd 工具所属会话的工作目录。
   * @param target Codex imageView 记录中的图片路径。
   * @param reference 会话和执行项组成的稳定标识，避免重复复制历史图片。
   */
  snapshotImage(
    projectId: string,
    cwd: string,
    target: string,
    reference: string,
  ): RemoteAttachment {
    const id = this.referenceId('imageView', projectId, reference)

    if (existsSync(join(this.root, id, 'metadata.json'))) {
      const [stored] = this.queued(projectId, [id])

      if (stored.kind !== 'image') {
        throw new Error('此记录不是可预览图片')
      }

      return this.public(stored)
    }
    const path = target.startsWith('file:')
      ? fileURLToPath(target)
      : target.replace(new RegExp('^\\/([a-z]:[\\\\/])', 'i'), '$1')
    let source: string

    try {
      source = realpathSync(resolve(cwd, path))
    } catch {
      throw new Error('原图片已移动或删除，暂时无法预览')
    }

    return this.snapshotFile(projectId, source, id, true)
  }

  /** 保存 Codex 本轮生成的图片。历史回放复用同一份项目附件。
   * @param projectId 会话所属项目。
   * @param threadId CLI 会话标识。
   * @param itemId CLI 生图执行项标识。
   * @param result 生图工具返回的 base64 图片。
   * @param savedPath CLI 保存的图片路径，限于当前账号和会话的生图目录。
   * @param codexHome 当前电脑代理使用的 Codex 数据目录。
   */
  snapshotGeneratedImage(
    projectId: string,
    threadId: string,
    itemId: string,
    result?: string,
    savedPath?: string,
    codexHome?: string,
  ) {
    const id = this.referenceId(
      'generated-image',
      projectId,
      JSON.stringify([threadId, itemId]),
    )

    if (existsSync(join(this.root, id, 'metadata.json'))) {
      return this.public(this.queued(projectId, [id])[0])
    }

    if (
      result &&
      result.length <= Math.ceil((attachmentLimits.fileBytes * 4) / 3) + 4 &&
      new RegExp('^[A-Za-z0-9+/]+={0,2}$').test(result)
    ) {
      return this.generatedImage(
        projectId,
        Buffer.from(result, 'base64'),
        undefined,
        id,
      )
    }

    if (
      typeof savedPath === 'string' &&
      isAbsolute(savedPath) &&
      codexHome &&
      new RegExp('^[a-f0-9-]{36}$', 'i').test(threadId)
    ) {
      const directory = join(
        realpathSync(codexHome),
        'generated_images',
        threadId,
      )
      const source = realpathSync(savedPath)

      if (relative(directory, source) === basename(source)) {
        return this.snapshotFile(projectId, source, id, true)
      }
    }

    throw new Error('生成的图片暂时无法读取')
  }

  /** 为历史引用生成跨重连稳定且按项目隔离的附件标识。
   * @param kind 历史引用类型，避免不同来源碰撞。
   * @param projectId 已验证的项目标识。
   * @param reference 由电脑端原始记录生成的引用。
   */
  private referenceId(kind: string, projectId: string, reference: string) {
    const hash = createHash('sha256')
      .update(JSON.stringify([kind, projectId, reference]))
      .digest('hex')

    return [
      hash.slice(0, 8),
      hash.slice(8, 12),
      hash.slice(12, 16),
      hash.slice(16, 20),
      hash.slice(20, 32),
    ].join('-')
  }

  /** 将已校验来源保存为不可变副本，图片额外检查格式和文件头。
   * @param projectId 文件所属项目。
   * @param source 已解析真实路径的来源文件。
   * @param id 附件标识，默认生成随机 UUID。
   * @param imageOnly 是否只允许受支持的图片内容。
   */
  private snapshotFile(
    projectId: string,
    source: string,
    id: string = randomUUID(),
    imageOnly = false,
  ): RemoteAttachment {
    const descriptor = openSync(source, 'r')

    try {
      const metadata = fstatSync(descriptor)

      if (
        !metadata.isFile() ||
        !metadata.size ||
        metadata.size > attachmentLimits.fileBytes
      ) {
        throw new Error('文件为空、不是普通文件或超过 20 MB')
      }
      const bytes = Buffer.alloc(metadata.size)
      let offset = 0

      while (offset < bytes.length) {
        const count = readSync(
          descriptor,
          bytes,
          offset,
          bytes.length - offset,
          offset,
        )

        if (!count) {
          throw new Error('文件正在变化，请稍后重新打开')
        }

        offset += count
      }
      const after = fstatSync(descriptor)

      if (after.size !== metadata.size || after.mtimeMs !== metadata.mtimeMs) {
        throw new Error('文件正在变化，请稍后重新打开')
      }
      const name = basename(source)
      const type = resourceFileType(name)

      if (imageOnly && !isAttachmentImage(bytes, type.mime)) {
        throw new Error('图片格式无效，仅支持 PNG、JPEG、WebP 和 GIF')
      }

      return this.storeBytes(projectId, name, bytes, id, source)
    } finally {
      closeSync(descriptor)
    }
  }

  /** 保存电脑端生成的图片，复用项目附件读取和预览。
   * @param projectId 会话所属项目。
   * @param bytes 供应商返回的图片字节。
   * @param index 本轮图片编号。
   * @param id 重放已有生成记录时使用的稳定附件标识。
   */
  generatedImage(
    projectId: string,
    bytes: Buffer,
    index?: number,
    id: string = randomUUID(),
  ) {
    const extension = (['jpeg', 'png', 'webp', 'gif'] as const).find((format) =>
      isAttachmentImage(bytes, 'image/' + format),
    )

    if (!extension || bytes.length > attachmentLimits.fileBytes) {
      throw new Error('生成的图片格式无效或超过 20 MB')
    }

    return this.storeBytes(
      projectId,
      '生成图片' + (index === undefined ? '' : ' ' + index) + '.' + extension,
      bytes,
      id,
    )
  }

  /** 暂存正文图片生成结果，只允许发起请求的连接分块读取或取消。
   * @param client 发起图片编辑的已认证连接。
   * @param projectId 附件的上传范围。
   * @param bytes 图片服务返回的字节。
   * @param index 本次输出中的图片编号。
   */
  stageGeneratedImage(
    client: AgentClient,
    projectId: string,
    bytes: Buffer,
    index: number,
  ) {
    const extension = (['jpeg', 'png', 'webp'] as const).find((format) =>
      isAttachmentImage(bytes, 'image/' + format),
    )

    if (!extension) {
      throw new Error('生成的图片格式无效')
    }
    const { id } = this.begin(client, projectId, {
      name: '生成图片 ' + index + '.' + extension,
      mime: 'image/' + extension,
      size: bytes.length,
    })

    try {
      writeFileSync(join(this.root, id, 'upload.part'), bytes)

      this.owned(client, projectId, id).offset = bytes.length

      return this.finish(client, projectId, id)
    } catch (error) {
      this.remove(id)

      throw error
    }
  }

  /** 将已经校验的字节和元数据保存为一个项目附件。
   * @param projectId 文件所属项目。
   * @param name 已校验的附件名称。
   * @param bytes 文件字节。
   * @param id 附件标识。
   * @param source 可选的本地原件路径。
   */
  private storeBytes(
    projectId: string,
    name: string,
    bytes: Buffer,
    id: string,
    source?: string,
  ) {
    const type = resourceFileType(name)
    const directory = join(this.root, id)
    const item: StoredAttachment = {
      id,
      projectId,
      name,
      size: bytes.length,
      mime: type.mime,
      kind: type.kind === 'image' ? 'image' : 'file',
      path: join(directory, 'file-' + name),
      sourcePath: source,
    }

    mkdirSync(directory)

    try {
      writeFileSync(item.path, bytes)

      writeFileSync(
        join(directory, 'metadata.json'),
        JSON.stringify(item),
        'utf8',
      )
    } catch (error) {
      this.remove(id)

      throw error
    }

    return this.public(item)
  }

  /** 读取小型文本附件；富文本在电脑端清理后交给手机渲染。
   * @param projectId 已验证项目标识。
   * @param id 已保存的附件标识。
   */
  previewText(projectId: string, id: string): RemoteWebPage {
    let offset = 0
    const parts: Buffer[] = []

    while (true) {
      const result = this.read(projectId, { id, offset })

      if (result.offset <= offset) {
        throw new Error('文件内容读取未完成')
      }

      offset = result.offset

      if (offset > 1024 * 1024) {
        throw new Error('文本超过 1 MB，请下载原文件查看')
      }

      parts.push(Buffer.from(result.data, 'base64'))

      if (offset === result.size) {
        break
      }
    }
    const item = JSON.parse(
      readFileSync(join(this.root, id, 'metadata.json'), 'utf8'),
    ) as StoredAttachment

    try {
      return resourceTextPreview(
        projectId,
        item.name,
        item.mime,
        item.sourcePath || item.name,
        Buffer.concat(parts),
      )
    } catch (cause) {
      if (cause instanceof TypeError) {
        throw new Error(
          '文本不是 UTF-8 或带 BOM 的 UTF-16 编码，请下载原文件查看',
        )
      }

      throw cause
    }
  }

  /** 创建附件仓库并定期清理未发送的草稿。
   * @param root 电脑附件目录；测试可使用临时目录。
   */
  constructor(readonly root = join(homedir(), '.codex', 'remote-attachments')) {
    mkdirSync(root, { recursive: true })

    this.timer = setInterval(() => {
      for (const [id, upload] of this.uploads) {
        if (Date.now() - upload.touched > 30 * 60 * 1000) {
          this.remove(id)
        }
      }
    }, 60000)

    this.timer.unref()
  }

  /** 验证并创建当前连接的上传草稿。
   * @param client 已认证客户端。
   * @param projectId 已验证的项目标识。
   * @param payload 文件名、类型和精确字节数。
   */
  begin(
    client: AgentClient,
    projectId: string,
    payload: Record<string, unknown>,
  ) {
    const own = [...this.uploads.values()].filter(
      (item) => item.owner === client,
    )
    const size = Number(payload.size)

    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > attachmentLimits.fileBytes ||
      own.length >= attachmentLimits.count ||
      own.reduce((sum, item) => sum + item.attachment.size, 0) + size >
        attachmentLimits.totalBytes
    ) {
      throw new Error('最多 8 个附件，单个不超过 20 MB，总计不超过 50 MB')
    }
    const name =
      String(payload.name || '附件')
        .replace(new RegExp('[\\\\/:*?"<>|\\p{Cc}]', 'gu'), '_')
        .replace(new RegExp('[. ]+$'), '')
        .slice(0, 120) || '附件'
    const mime = String(payload.mime || 'application/octet-stream').slice(
      0,
      100,
    )
    const kind = new RegExp('^image\\/(png|jpeg|webp|gif)$').test(mime)
      ? 'image'
      : 'file'
    const id = randomUUID()
    const directory = join(this.root, id)

    mkdirSync(directory)
    const attachment: StoredAttachment = {
      id,
      name,
      mime,
      kind,
      size,
      projectId,
      path: join(directory, 'file-' + name),
    }

    writeFileSync(join(directory, 'upload.part'), '')

    this.uploads.set(id, {
      attachment,
      owner: client,
      offset: 0,
      touched: Date.now(),
    })

    if (!this.watched.has(client)) {
      this.watched.add(client)

      client.socket.once('close', () => {
        for (const [key, item] of this.uploads) {
          if (item.owner === client) {
            this.remove(key)
          }
        }
      })
    }

    return { id }
  }

  /** 查找当前连接拥有且尚未提交的上传。
   * @param client 已认证连接。
   * @param projectId 文件绑定的项目。
   * @param id 上传标识。
   */
  private owned(client: AgentClient, projectId: string, id: unknown) {
    const upload = this.uploads.get(String(id))

    if (
      !upload ||
      upload.owner !== client ||
      upload.attachment.projectId !== projectId
    ) {
      throw new Error('附件已失效，请移除后重新选择')
    }

    upload.touched = Date.now()

    return upload
  }

  /** 顺序写入一块 Base64 数据，重复和越界块不落盘。
   * @param client 已认证连接。
   * @param projectId 文件绑定的项目。
   * @param payload 上传标识、字节偏移和 Base64 内容。
   */
  chunk(
    client: AgentClient,
    projectId: string,
    payload: Record<string, unknown>,
  ) {
    const upload = this.owned(client, projectId, payload.id)
    const data = payload.data

    if (
      payload.offset !== upload.offset ||
      typeof data !== 'string' ||
      data.length > Math.ceil(attachmentLimits.chunkBytes / 3) * 4 ||
      !new RegExp(
        '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$',
      ).test(data)
    ) {
      throw new Error('附件分块无效，请重新上传')
    }
    const bytes = Buffer.from(data, 'base64')

    if (
      !bytes.length ||
      bytes.length > attachmentLimits.chunkBytes ||
      upload.offset + bytes.length > upload.attachment.size ||
      existsSync(upload.attachment.path)
    ) {
      throw new Error('附件字节数不匹配')
    }

    appendFileSync(join(this.root, upload.attachment.id, 'upload.part'), bytes)

    upload.offset += bytes.length

    return { offset: upload.offset }
  }

  /** 完整接收后原子发布附件及元数据。
   * @param client 已认证连接。
   * @param projectId 文件绑定的项目。
   * @param id 上传标识。
   */
  finish(
    client: AgentClient,
    projectId: string,
    id: unknown,
  ): RemoteAttachment {
    const upload = this.owned(client, projectId, id)
    const item = upload.attachment

    if (upload.offset !== item.size) {
      throw new Error('附件尚未上传完整')
    }

    if (!existsSync(item.path)) {
      renameSync(join(this.root, item.id, 'upload.part'), item.path)

      writeFileSync(
        join(this.root, item.id, 'metadata.json'),
        JSON.stringify(item),
        'utf8',
      )
    }

    return this.public(item)
  }

  /** 将客户端附件标识解析为电脑文件，不接受手机传入路径。
   * @param client 提交当前任务的连接。
   * @param projectId 文件绑定的项目。
   * @param ids 已完整上传的附件标识数组。
   */
  resolve(
    client: AgentClient,
    projectId: string,
    ids: unknown,
  ): StoredAttachment[] {
    if (ids === undefined) {
      return []
    }

    if (
      !Array.isArray(ids) ||
      ids.length > attachmentLimits.count ||
      new Set(ids).size !== ids.length
    ) {
      throw new Error('附件列表无效')
    }

    return ids.map((id) => {
      const upload = this.owned(client, projectId, id)

      if (
        upload.offset !== upload.attachment.size ||
        !existsSync(upload.attachment.path)
      ) {
        throw new Error('请等待附件上传完成')
      }

      return upload.attachment
    })
  }

  /** 交给 Codex 前保留历史附件，取消草稿不再删除它们。
   * @param items 本次提交的完整附件。
   */
  retain(items: StoredAttachment[]) {
    for (const item of items) {
      this.uploads.delete(item.id)
    }
  }

  /** 保留定时任务选中的附件。新上传必须属于当前连接，已登记的文件按项目读取。
   * @param client 提交表单的连接。
   * @param projectId 会话所属项目。
   * @param ids 表单中的附件标识。
   * @param held 该任务已经保留、不必再归属当前连接的标识。
   */
  claim(client: AgentClient, projectId: string, ids: unknown, held: string[]) {
    if (
      !Array.isArray(ids) ||
      ids.length > attachmentLimits.count ||
      new Set(ids).size !== ids.length
    ) {
      throw new Error('附件列表无效')
    }
    const kept = new Set(held)
    const fresh: StoredAttachment[] = []
    const result = ids.map((id) => {
      if (
        typeof id === 'string' &&
        (kept.has(id) || this.claimed.get(client)?.has(id))
      ) {
        this.read(projectId, { id, offset: 0 })

        return JSON.parse(
          readFileSync(join(this.root, id, 'metadata.json'), 'utf8'),
        ) as StoredAttachment
      }
      const item = this.resolve(client, projectId, [id])[0]

      fresh.push(item)

      return item
    })

    if (
      result.reduce((sum, item) => sum + item.size, 0) >
      attachmentLimits.totalBytes
    ) {
      throw new Error('最多 8 个附件，单个不超过 20 MB，总计不超过 50 MB')
    }

    this.retain(fresh)

    const owned = this.claimed.get(client) || new Set<string>()

    for (const item of result) {
      owned.add(item.id)
    }

    this.claimed.set(client, owned)

    return result
  }

  /** 将明确未保存的附件还给原连接，允许重试并沿用草稿清理规则。
   * @param client 原上传连接。
   * @param projectId 附件所属项目。
   * @param ids 未被任务引用的附件。
   */
  restoreClaims(client: AgentClient, projectId: string, ids: string[]) {
    for (const item of this.queued(projectId, ids)) {
      this.uploads.set(item.id, {
        attachment: item,
        owner: client,
        offset: item.size,
        touched: Date.now(),
      })

      this.claimed.get(client)?.delete(item.id)
    }
  }

  /** 删除已取消任务不再使用的附件，仍校验项目归属。
   * @param projectId 附件所属项目。
   * @param ids 要释放的标识。
   */
  discard(projectId: string, ids: string[]) {
    for (const id of ids) {
      this.read(projectId, { id, offset: 0 })

      this.remove(id)
    }
  }

  /** 为电脑后台队列恢复已保留的附件，仍校验项目、路径和字节数。
   * @param projectId 队列所属项目。
   * @param ids 已被电脑接管的附件标识。
   */
  queued(projectId: string, ids: string[]): StoredAttachment[] {
    return ids.map((id) => {
      this.read(projectId, { id, offset: 0 })

      return JSON.parse(
        readFileSync(join(this.root, id, 'metadata.json'), 'utf8'),
      ) as StoredAttachment
    })
  }

  /** 返回不含电脑绝对路径的展示元数据。
   * @param item 电脑附件记录。
   */
  private public(item: StoredAttachment): RemoteAttachment {
    const { id, name, size, mime, kind } = item

    return { id, name, size, mime, kind }
  }

  /** 移除当前连接的未提交附件。
   * @param client 已认证连接。
   * @param projectId 文件绑定的项目。
   * @param id 上传标识。
   */
  cancel(client: AgentClient, projectId: string, id: unknown) {
    this.owned(client, projectId, id)

    this.remove(String(id))

    return { cancelled: true }
  }

  /** 删除上传临时目录，仅允许内部生成的 UUID。
   * @param id 内部生成的上传标识。
   */
  private remove(id: string) {
    this.uploads.delete(id)

    if (new RegExp('^[a-f0-9-]{36}$').test(id)) {
      rmSync(join(this.root, id), { recursive: true, force: true })
    }
  }

  /** 分块读取历史图片，保持响应体小于中转请求上限。
   * @param projectId 已验证项目标识。
   * @param payload 附件 UUID 和读取偏移。
   */
  read(projectId: string, payload: Record<string, unknown>) {
    const id = String(payload.id)

    if (!new RegExp('^[a-f0-9-]{36}$').test(id)) {
      throw new Error('附件标识无效')
    }
    const item = JSON.parse(
      readFileSync(join(this.root, id, 'metadata.json'), 'utf8'),
    ) as StoredAttachment

    if (
      item.projectId !== projectId ||
      resolve(item.path) !== resolve(this.root, id, 'file-' + item.name) ||
      statSync(item.path).size !== item.size
    ) {
      throw new Error('附件不可用')
    }

    return {
      ...this.public(item),
      ...readAttachmentChunk(item.path, item.size, payload.offset),
    }
  }

  /** 停止清理定时器并删除未提交的上传。 */
  close() {
    clearInterval(this.timer)

    for (const id of this.uploads.keys()) {
      this.remove(id)
    }
  }
}
