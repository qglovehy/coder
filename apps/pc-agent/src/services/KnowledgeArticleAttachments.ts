import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, win32, posix } from 'node:path'
import { attachmentLimits } from '@coder/protocol/attachments'
import { resourceFileType, type ArticleFilePreview } from '@coder/protocol/resources'
import {
  isAttachmentImage,
  readAttachmentChunk,
  resourceTextPreview,
  type StoredAttachment,
} from './AttachmentStore'
import { openChatFolder } from './ChatFiles'
import { readKnowledgeJson, type KnowledgeStorage } from './KnowledgeStorage'
import { readWordText } from './knowledgeWord.mjs'
import { readPresentationText } from './knowledgePresentation.mjs'

type ArticleAttachment = Pick<
  StoredAttachment,
  'id' | 'name' | 'size' | 'mime' | 'kind'
>
const maxImagePreviewBytes = 2 * 1024 * 1024
const attachmentId = new RegExp('^[a-f0-9-]{36}$')

/** Keep hidden originals and Windows device names portable in exported ZIPs.
 * @param name Original attachment filename.
 */
function storedName(name: string) {
  return name.startsWith('.') ||
    new RegExp('^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\\.|$)', 'i').test(
      name,
    )
    ? '附件-' + name
    : name
}

/** Check that metadata uses a portable filename and an owned attachment subdirectory.
 * @param item Stored attachment metadata.
 */
function valid(item: ArticleAttachment) {
  return (
    item &&
    typeof item.id === 'string' &&
    attachmentId.test(item.id) &&
    typeof item.name === 'string' &&
    !!item.name &&
    item.name !== '.' &&
    item.name !== '..' &&
    win32.basename(item.name) === item.name &&
    posix.basename(item.name) === item.name &&
    !new RegExp('[<>:"/\\\\|?*\\p{Cc}]', 'u').test(item.name) &&
    !new RegExp('[. ]$').test(item.name) &&
    Number.isSafeInteger(item.size) &&
    item.size >= 0 &&
    item.size <= attachmentLimits.fileBytes &&
    typeof item.mime === 'string'
  )
}

/** Copy originals and metadata before their article is published.
 * @param staging Private staging directory of the article.
 * @param files Attachments retained by the originating assistant turn.
 */
export function storeArticleAttachments(
  staging: string,
  files: readonly StoredAttachment[],
) {
  if (!files.length) {
    return
  }

  const root = join(staging, 'article-attachments')

  mkdirSync(root, { mode: 0o700 })

  const metadata = files.map((file) => copyOriginal(root, randomUUID(), file))

  writeFileSync(join(root, 'files.json'), JSON.stringify(metadata), {
    mode: 0o600,
  })
}

/** Copy one original into an owned subdirectory.
 * @param root Verified article attachment directory.
 * @param id Identifier for the copied file.
 * @param file Original received by the agent.
 */
function copyOriginal(root: string, id: string, file: StoredAttachment) {
  const { name, size, mime, kind } = file
  const item = { id, name, size, mime, kind }

  if (!valid(item)) {
    throw new Error('附件名称或大小无效')
  }
  const directory = join(root, id)
  const path = join(directory, storedName(name))

  mkdirSync(directory, { mode: 0o700 })

  try {
    copyFileSync(file.path, path)

    if (lstatSync(path).size !== size) {
      throw new Error('原附件已变化，请重新发送')
    }
  } catch (cause) {
    rmSync(directory, { recursive: true, force: true })

    throw cause
  }

  return item
}

/** Apply attachment changes alongside an article edit and restore the list on failure.
 * @param storage Atomic knowledge file writer.
 * @param directory Verified article directory.
 * @param files Originals uploaded by the editing client.
 * @param removeIds Saved originals to remove from the edited article.
 * @param edit Synchronous document update.
 */
export function editWithArticleAttachments<T extends { id: string }>(
  storage: KnowledgeStorage,
  directory: string,
  files: readonly StoredAttachment[],
  removeIds: unknown,
  edit: () => T,
) {
  if (
    removeIds !== undefined &&
    (!Array.isArray(removeIds) ||
      removeIds.length > attachmentLimits.count ||
      removeIds.some((id) => typeof id !== 'string' || !attachmentId.test(id)))
  ) {
    throw new Error('要移除的附件列表无效')
  }
  const removed = new Set(removeIds as string[] | undefined)
  const existing = articleAttachments(directory)
  const kept = existing.filter(({ id }) => !removed.has(id))
  const remaining = files.filter(
    ({ id }) => !existing.some((item) => item.id === id),
  )

  const toRemove = existing.filter(({ id }) => removed.has(id))

  if (!remaining.length && !toRemove.length) {
    return { ...edit(), removedOriginalAttachmentIds: [...removed] }
  }

  if (
    kept.length + remaining.length > attachmentLimits.count ||
    [...kept, ...remaining].reduce((sum, { size }) => sum + size, 0) >
      attachmentLimits.totalBytes
  ) {
    throw new Error('每个条目最多 8 个附件，总计不超过 50 MB')
  }
  const root = join(directory, 'article-attachments')
  const info = lstatSync(root, { throwIfNoEntry: false })

  if (info && !info.isDirectory()) {
    throw new Error('附件目录无效')
  }

  mkdirSync(root, { recursive: true, mode: 0o700 })
  const added: ArticleAttachment[] = []
  const stagedRemovals: { original: string; staged: string }[] = []
  let published = false
  let result: T

  try {
    for (const file of remaining) {
      added.push(copyOriginal(root, file.id, file))
    }

    for (const { id } of toRemove) {
      const original = join(root, id)
      const info = lstatSync(original, { throwIfNoEntry: false })

      if (info && !info.isDirectory()) {
        throw new Error('附件目录无效')
      }

      if (info) {
        const staged = join(root, '.removed-' + randomUUID())

        renameSync(original, staged)

        stagedRemovals.push({ original, staged })
      }
    }

    storage.save(root, 'files.json', [...kept, ...added])

    published = true

    result = edit()
  } catch (cause) {
    for (const { original, staged } of stagedRemovals) {
      renameSync(staged, original)
    }

    if (published) {
      storage.save(root, 'files.json', existing)
    }

    for (const { id } of added) {
      rmSync(join(root, id), { recursive: true, force: true })
    }

    throw cause
  }

  let warning: string | undefined

  for (const { staged } of stagedRemovals) {
    try {
      rmSync(staged, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
    } catch {
      warning = '附件已从条目移除，电脑仍在占用文件，暂存副本未能清理。'
    }
  }

  return {
    ...result,
    ...(warning && { warning }),
    removedOriginalAttachmentIds: [...removed],
  }
}

/** List attachments belonging to a verified article directory.
 * @param directory Directory of the requested knowledge article.
 */
export function articleAttachments(directory: string) {
  const root = join(directory, 'article-attachments')
  const manifest = join(root, 'files.json')

  const info = lstatSync(root, { throwIfNoEntry: false })?.isDirectory()
    ? lstatSync(manifest, { throwIfNoEntry: false })
    : undefined

  if (!info?.isFile() || info.size > 16 * 1024) {
    return []
  }

  const items = readKnowledgeJson<ArticleAttachment[]>(manifest)

  return Array.isArray(items) && items.length <= attachmentLimits.count
    ? items.filter(valid)
    : []
}

/** Remove originals once their owning report is empty.
 * @param directory Verified directory of the deleted report.
 */
export function removeArticleAttachments(directory: string) {
  rmSync(join(directory, 'article-attachments'), {
    recursive: true,
    force: true,
  })
}

/** Resolve an original through its owning article and validated manifest.
 * @param directory Directory of the verified article.
 * @param id Attachment identifier from its manifest.
 */
function ownedOriginal(directory: string, id: unknown) {
  const file = articleAttachments(directory).find((item) => item.id === id)

  if (!file) {
    throw new Error('此条目没有该附件')
  }

  const root = join(directory, 'article-attachments')
  const folder = join(root, file.id)
  const path = join(folder, storedName(file.name))

  if (
    !lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(path, { throwIfNoEntry: false })?.isFile() ||
    lstatSync(path).size !== file.size
  ) {
    throw new Error('附件已移动或发生变化')
  }

  return { file, path }
}

/** Preview safe text or images, or reveal the original in the native file manager.
 * @param directory Directory of the verified article.
 * @param id Attachment identifier from its manifest.
 * @param nativeOpen Whether the agent has a native file manager.
 * @param reveal Select the file without attempting to preview it.
 * @param openFolder Native file-manager launcher.
 */
export async function openArticleAttachment(
  directory: string,
  id: unknown,
  nativeOpen: boolean,
  reveal: boolean,
  openFolder = openChatFolder,
) {
  const { file, path } = ownedOriginal(directory, id)

  if (!reveal && file.size <= maxImagePreviewBytes) {
    const bytes = readFileSync(path)

    if (file.kind === 'image' && isAttachmentImage(bytes, file.mime)) {
      return {
        image: 'data:' + file.mime + ';base64,' + bytes.toString('base64'),
      }
    }

    try {
      const preview = resourceTextPreview(
        '',
        file.name,
        file.mime,
        file.name,
        bytes,
      )

      return { text: preview.text, truncated: preview.truncated }
    } catch {
      // Other formats open in the file manager.
    }
  }

  if (!nativeOpen) {
    throw new Error('该附件无法在线预览，当前代理没有可用的桌面文件管理器')
  }

  await openFolder(path, true)

  return { opened: true }
}

/** Prepare the same content shapes used by conversation file previews.
 * @param directory Directory of the verified article.
 * @param id Attachment identifier from its manifest.
 * @param canReveal Whether the desktop can reveal the original.
 */
export async function previewArticleAttachment(
  directory: string,
  id: unknown,
  canReveal: boolean,
): Promise<ArticleFilePreview> {
  const { file, path } = ownedOriginal(directory, id)
  const { name, mime, size } = file
  const type = resourceFileType(
    name,
    mime === 'application/octet-stream' ? '' : mime,
  )

  if (type.kind === 'image') {
    const header = Buffer.from(readAttachmentChunk(path, size, 0).data, 'base64')

    if (!isAttachmentImage(header, type.mime)) {
      throw new Error('图片内容和文件格式不匹配')
    }

    return { kind: 'image', file: { ...file, mime: type.mime, kind: 'image' }, canReveal }
  }

  if (['text', 'markdown', 'html'].includes(type.kind)) {
    return {
      kind: 'text',
      page: resourceTextPreview('', name, type.mime, name, readFileSync(path)),
      canReveal,
    }
  }

  if (type.extension === 'docx' || type.extension === 'pptx') {
    const text = await (type.extension === 'docx'
      ? readWordText(path)
      : readPresentationText(path))

    return {
      kind: 'text',
      page: {
        url: name,
        title: name,
        format: 'text',
        text: text.slice(0, 60000),
        truncated: text.length > 60000,
      },
      canReveal,
    }
  }

  return {
    kind: 'original',
    file: { ...file, mime: type.mime },
    canReveal,
  }
}

/** Read a verified article attachment in bounded chunks.
 * @param directory Directory of the verified article.
 * @param id Attachment identifier from its manifest.
 * @param offset Requested starting byte.
 */
export function readArticleAttachment(directory: string, id: unknown, offset: unknown) {
  const { file, path } = ownedOriginal(directory, id)

  return readAttachmentChunk(path, file.size, offset)
}
