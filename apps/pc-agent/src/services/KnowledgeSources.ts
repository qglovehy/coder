import { createHash, randomUUID } from 'node:crypto'
import { attachmentLimits } from '@coder/protocol/attachments'
import { storeArticleAttachments } from './KnowledgeArticleAttachments'
import type { StoredAttachment } from './AttachmentStore'
import {
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, relative, sep } from 'node:path'
import {
  compactKnowledgeTitle,
  isKnowledgeMedia,
  knowledgeFileBytes,
  knowledgeSourceTypes,
  type KnowledgeSource,
  type KnowledgeNoteImage,
} from '@coder/protocol/personalKnowledge'
import {
  knowledgeOriginalPath,
  type KnowledgeOriginals,
} from './KnowledgeOriginals'
import {
  KnowledgeSourcePaths,
  knowledgeSourceGroups,
  knowledgeSourceIdPattern,
} from './KnowledgeSourcePaths'
import {
  type KnowledgeStorage,
  readKnowledgeJson,
  knowledgeTextField,
} from './KnowledgeStorage'
import {
  inlineUploads,
  noteImages,
  keepBackgroundImages,
  type KnowledgeNoteImages,
} from './KnowledgeNoteImages'

export type StoredSource = KnowledgeSource & {
  bodyFile?: string
  archivedFolder?: KnowledgeSource['folder']
}
export type Source = StoredSource & { text: string }
type ChatTurn = NonNullable<KnowledgeSource['chatTurn']>
export { knowledgeSourceIdPattern } from './KnowledgeSourcePaths'
const datePattern = new RegExp('^\\d{4}-\\d{2}-\\d{2}$')

/** Compute the identifier used by content-addressed knowledge sources.
 * @param identity Normalized fields that identify one source.
 */
function sourceId(identity: unknown[]) {
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

/** Identify older plain-text chat imports eligible for the same toggle.
 * @param source Metadata read from the owned library.
 */
function legacyChatTurn(source: KnowledgeSource) {
  const { type, chatTurn, daily, file, folder, url, reflectionRoot } = source

  return (
    type === 'chatTurn' &&
    !chatTurn &&
    !daily &&
    !file &&
    !folder &&
    !url &&
    !reflectionRoot
  )
}

/** Validate bookmark URLs without trying to load their content.
 * @param value Optional URL supplied by the user.
 */
function sourceUrl(value: unknown) {
  if (value === '' || value === undefined) {
    return undefined
  }

  try {
    const input = knowledgeTextField(value, 2048)
    const url = new URL(input)

    if (
      new RegExp('^https?:\\/\\/', 'i').test(input) &&
      !new RegExp('[\\\\\\p{Cc}]', 'u').test(input) &&
      !url.username &&
      !url.password &&
      url.href.length <= 2048
    ) {
      return url.href
    }
  } catch {
    // Always return a generic validation error without echoing the URL.
  }

  throw new Error('请填写有效的 HTTP 或 HTTPS 原文链接')
}

/** Normalize editable fields consistently, keeping file imports and link-only records valid.
 * @param input Submitted title, body, link, date and settings.
 * @param allowEmpty Whether an existing original or folder supports an empty body.
 * @param excerpt Fallback text extracted from a newly uploaded original.
 */
function sourceFields(
  input: Record<string, unknown>,
  allowEmpty: boolean,
  excerpt?: string,
) {
  const type = input.type as KnowledgeSource['type']
  const title = knowledgeTextField(input.title, 160).replace(
    new RegExp('\\s+', 'g'),
    ' ',
  )
  const url = sourceUrl(input.url)
  const supplied =
    typeof input.text === 'string' ? input.text.trim() : input.text
  const value = supplied || excerpt
  const text =
    !value && (url || allowEmpty || isKnowledgeMedia(type))
      ? ''
      : knowledgeTextField(value, knowledgeFileBytes)
  const date = knowledgeTextField(input.date, 10)
  const bytes = Buffer.byteLength(text)
  const selfSpeaker =
    type === 'conversation' && input.selfSpeaker !== undefined
      ? knowledgeTextField(input.selfSpeaker, 100)
      : undefined

  if (
    !datePattern.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    !Object.hasOwn(knowledgeSourceTypes, type)
  ) {
    throw new Error('请选择有效的资料类型和日期')
  }

  if (
    bytes > knowledgeFileBytes ||
    typeof input.daily !== 'boolean' ||
    new RegExp('[\\p{Cc}]', 'u').test(
      text.replace(new RegExp('[\\r\\n\\t]', 'g'), ''),
    )
  ) {
    throw new Error('单份资料不能超过 100 KB，请按日期或主题拆分')
  }

  return {
    title,
    type,
    date,
    text,
    bytes,
    url,
    daily: Boolean(text) && input.daily,
    selfSpeaker,
  }
}

/** Persist sources, original attachments and references within the library. */
export class KnowledgeSources {
  private paths: KnowledgeSourcePaths

  /** Share storage with reports and guard writes that can change an active analysis.
   * @param storage Private library paths and record writes.
   * @param originals Handler for staged original files.
   * @param analysisInProgress Whether the profile or daily summary is reading sources.
   */
  constructor(
    private storage: KnowledgeStorage,
    private originals: KnowledgeOriginals,
    private analysisInProgress: () => boolean,
  ) {
    this.paths = new KnowledgeSourcePaths(storage)
  }

  /** Retrieve source metadata without loading all source bodies. */
  list() {
    return [...this.paths.list()]
      .map(([id, directory]) => {
        const source = readKnowledgeJson<StoredSource>(
          join(directory, 'source.json'),
        )

        return source?.id === id ? source : null
      })
      .filter((source): source is StoredSource => Boolean(source))
      .sort((left, right) => right.date.localeCompare(left.date))
  }

  /** Read the metadata for a registered source without opening its body.
   * @param id Imported material identifier.
   */
  metadata(id: unknown) {
    if (typeof id !== 'string' || !knowledgeSourceIdPattern.test(id)) {
      throw new Error('资料标识无效')
    }

    const directory = this.paths.find(id)

    if (!directory) {
      throw new Error('资料不存在')
    }

    const metadata = readKnowledgeJson<StoredSource>(
      join(directory, 'source.json'),
    )

    if (metadata?.id !== id) {
      throw new Error('资料索引无法读取')
    }

    return metadata
  }

  /** Read optional source metadata for a stored reference.
   * @param id Identifier previously issued by the library, if present.
   */
  private find(id?: string) {
    if (id && knowledgeSourceIdPattern.test(id) && this.paths.find(id)) {
      return this.metadata(id)
    }
  }

  /** Resolve the active body, including records created before in-place editing.
   * @param source 已注册资料的元数据。
   */
  bodyPath(source: StoredSource) {
    const name =
      source.bodyFile ?? (source.format === 'markdown' ? 'text.md' : 'text.txt')

    if (!new RegExp('^text(?:-[0-9a-f-]{36})?\\.(?:txt|md)$').test(name)) {
      throw new Error('资料正文位置无效')
    }

    return join(this.sourceDirectory(source.id), name)
  }

  /** Resolve the owned directory, including the fallback path for concurrently deleted records.
   * @param id Validated source identifier.
   */
  sourceDirectory(id: string) {
    return this.paths.find(id) ?? join(this.storage.folder('sources'), id)
  }

  /** Locate a stored original while keeping legacy attachment names readable.
   * @param source Registered metadata of an uploaded file.
   */
  originalPath(source: KnowledgeSource) {
    const directory = this.paths.find(source.id)

    if (!directory || !source.file) {
      throw new Error('该资料没有保存原件')
    }

    return knowledgeOriginalPath(
      directory,
      source.file.name,
      this.paths.classified(directory),
    )
  }

  /** Load one registered source with its original text.
   * @param id Registered source identifier.
   */
  read(id: unknown) {
    const metadata = this.metadata(id)

    return {
      ...metadata,
      text: this.readBody(metadata),
    }
  }

  /** 读取属于指定资料的正文图片。
   * @param id 资料标识。
   * @param imageId 图片标识。
   */
  image(id: unknown, imageId: unknown) {
    const source = this.metadata(id)
    const image = source.images?.find((entry) => entry.id === imageId)

    if (!image || !new RegExp('^[a-f0-9-]{36}$').test(image.id)) {
      throw new Error('资料图片不存在')
    }
    const path = join(this.sourceDirectory(source.id), image.id)

    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('资料图片不可用')
    }

    return { data: readFileSync(path).toString('base64') }
  }

  /** Load text using metadata already available to the caller.
   * @param source Registered source metadata.
   */
  readBody(source: StoredSource) {
    return readFileSync(this.bodyPath(source), 'utf8')
  }

  /** Resolve the registered project directory.
   * @param source Registered source metadata.
   */
  folderPath(source: KnowledgeSource) {
    return source.folder?.path
  }

  /** Reconnect a restored folder only after the caller has validated the newly selected path.
   * @param path 用户重新选中并校验的本地目录。
   */
  reconnectFolder(path: string) {
    const source = this.list().find(
      (item) => item.archivedFolder?.path === path,
    )

    if (source) {
      this.storage.save(this.sourceDirectory(source.id), 'source.json', {
        ...source,
        archivedFolder: undefined,
        folder: { path },
      })

      return source.id
    }
  }

  /** Store manually provided material once, preserving its original text and date.
   * @param input Submitted source metadata and full UTF-8 text.
   * @param options Trusted original, folder, reflection, chat-turn or capture metadata.
   */
  add(
    input: Record<string, unknown>,
    options: {
      original?: Awaited<ReturnType<KnowledgeOriginals['completed']>>
      folder?: KnowledgeSource['folder']
      reflectionRoot?: string
      chatTurn?: ChatTurn
      format?: KnowledgeSource['format']
      images?: KnowledgeNoteImages
      articleAttachments?: readonly StoredAttachment[]
      captureTurnId?: string
    } = {},
  ) {
    const { original, folder, reflectionRoot, chatTurn } = options
    const { text, ...fields } = sourceFields(
      input,
      Boolean(original || folder),
      original?.excerpt,
    )
    const added = noteImages(options.images)
    const format =
      options.format ||
      (input.format === 'markdown' &&
      typeof input.text === 'string' &&
      input.text.trim()
        ? 'markdown'
        : undefined)
    const { title, date, type, selfSpeaker, url } = fields
    const file = original && { name: original.name, size: original.size }
    let identity: unknown[] = [title, text, date, type]

    if (chatTurn) {
      identity = ['chatTurn', chatTurn.threadId, chatTurn.turnId]
    } else if (reflectionRoot) {
      identity = ['reflection', reflectionRoot, text, date]
    } else if (folder) {
      identity = [title, date, type, folder.path]
    } else if (original) {
      identity.push(url, original.name, original.digest)
    } else if (url) {
      identity.push(url)
    }

    if (selfSpeaker) {
      identity.push({ selfSpeaker })
    }

    if (format) {
      identity.push(format)
    }

    if (options.articleAttachments?.length) {
      identity.push(options.articleAttachments.map(({ id }) => id))
    }

    if (added.length) {
      identity.push(
        options.images!.images.map(({ bytes, name, mime }) => [
          createHash('sha256').update(bytes).digest('hex'),
          name,
          mime,
        ]),
      )
    }
    const id = sourceId(
      options.captureTurnId
        ? ['assistantCapture', options.captureTurnId]
        : identity,
    )
    const markdown = inlineUploads(text, added)

    if (Buffer.byteLength(markdown) > knowledgeFileBytes) {
      throw new Error('单份资料不能超过 100 KB，请按日期或主题拆分')
    }
    const metadata = {
      id,
      ...fields,
      reflectionRoot,
      file,
      folder,
      chatTurn,
      format,
      images: added.length ? added : undefined,
      bytes: Buffer.byteLength(markdown),
    }
    const destination =
      this.paths.find(id, false) ?? this.paths.destination(metadata)

    if (lstatSync(destination, { throwIfNoEntry: false })?.isDirectory()) {
      this.paths.remember(id, destination)

      if (
        !options.captureTurnId &&
        !added.length &&
        !reflectionRoot &&
        !this.metadata(id).bodyFile
      ) {
        this.storage.save(destination, 'source.json', metadata)
      }

      return { id }
    }

    this.storage.publishDirectory(destination, (staging) => {
      const bodyFile = format === 'markdown' ? 'text.md' : 'text.txt'

      writeFileSync(join(staging, bodyFile), markdown, { mode: 0o600 })

      this.writeImages(staging, added, options.images)

      this.storage.save(staging, 'source.json', metadata)

      if (original) {
        this.originals.move(original, staging)
      }

      if (options.articleAttachments?.length) {
        storeArticleAttachments(staging, options.articleAttachments)
      }
    })

    this.paths.remember(id, destination)

    return { id }
  }

  /** Replace the body and metadata as one visible revision while preserving attachments and references.
   * @param input Existing source ID and edited fields.
   * @param files Newly uploaded inline images.
   */
  edit(input: Record<string, unknown>, files?: KnowledgeNoteImages) {
    if (this.analysisInProgress()) {
      throw new Error('资料正在分析或总结，请完成后再编辑')
    }
    const previous = this.metadata(input.id)
    const type = input.type === undefined ? previous.type : input.type

    if (
      type !== previous.type &&
      (previous.folder || previous.type === 'chatTurn' || type === 'chatTurn')
    ) {
      throw new Error('项目和会话内容的分类由资料来源决定')
    }

    const priorBody = this.bodyPath(previous)
    const directory = this.sourceDirectory(previous.id)
    const { text, ...fields } = sourceFields(
      { ...input, type },
      Boolean(previous.file || previous.folder),
    )
    const format = input.format === 'markdown' ? 'markdown' : previous.format
    const bodyFile = 'text-' + randomUUID() + (format ? '.md' : '.txt')
    const body = join(directory, bodyFile)
    const existing = previous.images ?? []
    const preserved = keepBackgroundImages(
      text,
      existing,
      input.keepImages,
      input.knownImages,
    )
    const retained = preserved.retained

    if (
      retained !== undefined &&
      (!Array.isArray(retained) ||
        retained.some((id) => !existing.some((image) => image.id === id)))
    ) {
      throw new Error('资料图片已变更，请重新打开')
    }
    const keep = existing.filter(
      ({ id }) => retained === undefined || retained.includes(id),
    )
    const added = noteImages(files)
    const images = [...keep, ...added]

    if (
      images.length > attachmentLimits.count ||
      images.reduce((total, { size }) => total + size, 0) >
        attachmentLimits.totalBytes
    ) {
      throw new Error('每份资料最多 8 张图片，总计不超过 50 MB')
    }

    const markdown = inlineUploads(preserved.markdown, added)

    if (Buffer.byteLength(markdown) > knowledgeFileBytes) {
      throw new Error('单份资料不能超过 100 KB，请按日期或主题拆分')
    }

    try {
      writeFileSync(body, markdown, { flag: 'wx', mode: 0o600 })

      this.writeImages(directory, added, files)

      this.storage.save(directory, 'source.json', {
        ...previous,
        ...fields,
        format,
        bodyFile,
        bytes: Buffer.byteLength(markdown),
        images: images.length ? images : undefined,
      })
    } catch (error) {
      rmSync(body, { force: true })

      for (const { id } of added) {
        rmSync(join(directory, id), { force: true })
      }

      throw error
    }

    try {
      rmSync(priorBody, { force: true })

      for (const image of existing.filter((entry) => !keep.includes(entry))) {
        rmSync(join(directory, image.id), { force: true })
      }
    } catch {
      return {
        id: previous.id,
        warning: '资料已更新。旧文件暂时被占用，删除该资料可一并清理。',
      }
    }

    return { id: previous.id }
  }

  /** 写入已登记的正文图片。
   * @param directory 正文所在目录。
   * @param images 本次上传的图片信息。
   * @param files 按相同顺序排列的图片内容。
   */
  private writeImages(
    directory: string,
    images: KnowledgeNoteImage[],
    files?: KnowledgeNoteImages,
  ) {
    images.forEach(({ id }, index) => {
      writeFileSync(join(directory, id), files!.images[index].bytes, {
        flag: 'wx',
        mode: 0o600,
      })
    })
  }

  /** Return saved turn IDs and metadata for imports made before turn linking.
   * @param threadId Conversation whose saved turns are being displayed.
   */
  chatTurnList(threadId: unknown) {
    const thread = knowledgeTextField(threadId, 1024)
    const sources = this.list().filter(({ type }) => type === 'chatTurn')

    return {
      saved: sources.flatMap(({ chatTurn }) =>
        chatTurn?.threadId === thread ? [chatTurn.turnId] : [],
      ),
      legacy: sources
        .filter(legacyChatTurn)
        .map(({ id, title, date }) => ({ id, title, date })),
    }
  }

  /** Set inclusion explicitly so retries never reverse a successful action.
   * @param input Conversation and turn identity, desired state, and the visible material.
   * @param allowLegacy Whether to match imports that were saved before turn linking.
   */
  setChatTurn(input: Record<string, unknown>, allowLegacy: boolean) {
    const chatTurn = {
      threadId: knowledgeTextField(input.threadId, 1024),
      turnId: knowledgeTextField(input.turnId, 1024),
    }

    if (typeof input.saved !== 'boolean') {
      throw new Error('会话资料状态无效')
    }
    const linked = sourceId(['chatTurn', chatTurn.threadId, chatTurn.turnId])
    const metadata = this.find(linked)
    let match =
      metadata?.chatTurn?.threadId === chatTurn.threadId &&
      metadata.chatTurn.turnId === chatTurn.turnId
        ? metadata
        : undefined

    if (!match && (allowLegacy || input.saved)) {
      const title = knowledgeTextField(input.title, 160).replace(
        new RegExp('\\s+', 'g'),
        ' ',
      )
      const date = knowledgeTextField(input.date, 10)
      const text = knowledgeTextField(input.text, knowledgeFileBytes)
      const legacy = allowLegacy
        ? this.find(sourceId([title, text, date, 'chatTurn']))
        : undefined

      if (legacy && legacyChatTurn(legacy)) {
        match = legacy
      }

      if (!match && input.saved) {
        const { id } = this.add(
          {
            title: compactKnowledgeTitle(title),
            date,
            text,
            type: 'chatTurn',
            daily: false,
          },
          { chatTurn },
        )

        return { id, saved: true }
      }
    }

    if (match && !input.saved) {
      const { id } = this.delete(match.id)

      return { id, saved: false }
    }

    return { saved: input.saved }
  }

  /** 删除资料库中的正文、原件及目录副本；不触碰外部文件。
   * @param id 要删除的资料标识。
   */
  delete(id: unknown) {
    if (typeof id !== 'string' || !knowledgeSourceIdPattern.test(id)) {
      throw new Error('资料标识无效')
    }

    if (this.analysisInProgress()) {
      throw new Error('资料正在分析或总结，请完成后再删除')
    }
    const root = this.storage.folder('sources')
    const folder = this.paths.find(id)
    const removal = join(root, '.deleted-' + id)

    if (folder) {
      this.metadata(id)

      if (lstatSync(removal, { throwIfNoEntry: false })) {
        rmSync(removal, { recursive: true, force: true, maxRetries: 2 })
      }

      renameSync(folder, removal)
    }

    rmSync(removal, { recursive: true, force: true, maxRetries: 2 })

    return { id }
  }

  /** Set whether an imported source can be sent to the daily summary model.
   * @param id Source identifier.
   * @param daily Whether this source can be included in that day's summary.
   */
  setDaily(id: unknown, daily: unknown) {
    if (typeof daily !== 'boolean') {
      throw new Error('请选择资料的每日总结状态')
    }

    const metadata = this.metadata(id)
    const sourceId = metadata.id

    if (daily && !metadata.bytes) {
      throw new Error('只有链接的资料需要正文才能纳入总结')
    }

    this.storage.save(this.sourceDirectory(sourceId), 'source.json', {
      ...metadata,
      daily,
    })

    return { id: sourceId, daily }
  }

  /** Refresh the human-readable source index before opening its directory. */
  writeIndex() {
    const root = this.storage.folder('sources', true)
    const sections = new Map<string, string[]>()

    for (const source of this.list()) {
      const category = knowledgeSourceGroups(source).join(' / ')
      const entries = sections.get(category) ?? []
      const directory = this.paths.find(source.id)

      if (directory) {
        const path = relative(root, directory)
          .split(sep)
          .map((part) =>
            encodeURIComponent(part).replace(
              new RegExp('[()]', 'g'),
              (character) => (character === '(' ? '%28' : '%29'),
            ),
          )
          .join('/')
        const title = source.title.replace(
          new RegExp('[[\\]\\\\]', 'g'),
          '\\$&',
        )

        entries.push('- ' + source.date + ' · [' + title + '](./' + path + '/)')

        sections.set(category, entries)
      }
    }
    const markdown = [
      '# 资料索引',
      ...[...sections]
        .sort(([left], [right]) => left.localeCompare(right, 'zh-CN'))
        .map(
          ([heading, entries]) => '## ' + heading + '\n\n' + entries.join('\n'),
        ),
    ].join('\n\n')

    this.storage.write(root, '资料索引.md', markdown + '\n')

    return root
  }

  /** Import a plain source or a dated reflection attached to an existing source.
   * @param input Source fields or a reflection with its original source ID.
   * @param images Images uploaded with the source body.
   */
  import(input: Record<string, unknown>, images?: KnowledgeNoteImages) {
    if (input.reflectionOf === undefined) {
      return this.add(input, { images })
    }
    const source = this.metadata(input.reflectionOf)
    const root = this.find(source.reflectionRoot) ?? source

    return this.add(
      {
        title: compactKnowledgeTitle(
          root.title.slice(0, 100) +
            ' · ' +
            knowledgeTextField(input.text, knowledgeFileBytes).split(
              new RegExp('\\r?\\n'),
              1,
            )[0],
        ),
        type: 'experience',
        date: input.date,
        daily: false,
        text: input.text,
        format: input.format,
      },
      { reflectionRoot: root.id },
    )
  }
}
