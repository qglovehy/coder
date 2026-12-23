import { lstatSync, renameSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  statfs,
} from 'node:fs/promises'
import { attachmentLimits } from '@coder/protocol/attachments'
import { isAttachmentImage } from './AttachmentStore'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import {
  isKnowledgeEntryCategory,
  knowledgeCategories,
  knowledgeFileBytes,
  type KnowledgeNoteImage,
  knowledgeSourceTypes,
  type KnowledgeAnalysis,
  type KnowledgeBackupRestore,
  type KnowledgeProfileChat,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import { extractArchive } from '../../../../scripts/archive.mjs'
import { projectRoot } from '../../../../config/local.mjs'
import { KnowledgeStorage, readKnowledgeJson } from './KnowledgeStorage'
import { KnowledgeSourcePaths } from './KnowledgeSourcePaths'
import type { KnowledgeReport } from './KnowledgeReports'
import { knowledgeOriginalPath } from './KnowledgeOriginals'
import { exportKnowledgeZip } from './knowledgeExport.mjs'

const uuid = new RegExp('^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
const bodyName = new RegExp('^text(?:-[0-9a-f-]{36})?\\.(?:txt|md)$')
const invalidBackup = '知识库备份内容不完整或格式无效'

/** Verify the files referenced by stored Markdown images.
 * @param directory Parent record directory.
 * @param images Registered image identifiers and sizes.
 */
function validateImages(
  directory: string,
  images: { id: string; size: number }[] = [],
) {
  if (!Array.isArray(images)) {
    throw new Error(invalidBackup)
  }

  for (const image of images) {
    const original =
      typeof image?.id === 'string' &&
      uuid.test(image.id) &&
      lstatSync(join(directory, image.id), { throwIfNoEntry: false })

    if (!original || !original.isFile() || original.size !== image.size) {
      throw new Error(invalidBackup)
    }
  }
}

/** 补登记旧备份中正文引用且仍保存在同目录的截图。
 * @param directory 已隔离的资料或笔记目录。
 * @param body 已校验的正文文件名。
 * @param images 已通过文件校验的图片清单。
 */
async function recoverImages(
  directory: string,
  body: string,
  images: KnowledgeNoteImage[] = [],
) {
  const path = join(directory, body)

  if (
    images.length >= attachmentLimits.count ||
    lstatSync(path).size > knowledgeFileBytes
  ) {
    return
  }
  const markdown = await readFile(path, 'utf8')
  const known = new Set(images.map(({ id }) => id))
  const recovered = [...images]
  let total = images.reduce((sum, image) => sum + image.size, 0)
  const references = new RegExp(
    '(?<!\\\\)!\\[截图\\]\\(\\.\\/([a-f0-9-]{36})(?: "(?:\\\\.|[^"\\\\\\r\\n])*")?\\)',
    'g',
  )

  for (const [, id] of markdown.matchAll(references)) {
    if (!uuid.test(id) || known.has(id)) {
      continue
    }

    known.add(id)
    const file = join(directory, id)
    const stat = lstatSync(file, { throwIfNoEntry: false })

    if (
      !stat?.isFile() ||
      stat.size > attachmentLimits.fileBytes ||
      total + stat.size > attachmentLimits.totalBytes
    ) {
      continue
    }
    const handle = await open(file, 'r')

    try {
      const header = Buffer.alloc(12)
      const { bytesRead } = await handle.read(header)
      const mime = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].find(
        (type) => isAttachmentImage(header.subarray(0, bytesRead), type),
      )

      if (mime) {
        recovered.push({ id, mime, size: stat.size, name: '截图' })

        total += stat.size

        if (recovered.length === attachmentLimits.count) {
          break
        }
      }
    } finally {
      await handle.close()
    }
  }

  return recovered.length > images.length ? recovered : undefined
}

/** Parse library metadata before activating the archive, including optional legacy records.
 * @param file 解压目录内的元数据文件。
 */
function readBackupRecord<T extends object>(file: string) {
  let value: T | null

  try {
    value = readKnowledgeJson<T>(file)
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(invalidBackup)
    }

    throw error
  }

  if ((value !== null && typeof value !== 'object') || Array.isArray(value)) {
    throw new Error(invalidBackup)
  }

  return value
}

/** Verify references used by readers and writers before activating the restored library.
 * @param root 校验后的 ZIP 隔离解压目录。
 */
async function validateBackup(root: string) {
  const storage = new KnowledgeStorage(root)
  const paths = new KnowledgeSourcePaths(storage)
  const imageDirectories = new Set<string>()
  let detachedFolders = 0

  for (const entry of await readdir(root, { recursive: true })) {
    if (uuid.test(basename(entry))) {
      imageDirectories.add(dirname(join(root, entry)))
    }

    if (
      entry.split(sep).some((part) => part.startsWith('.')) ||
      new RegExp('^index\\.sqlite(?:-(?:journal|shm|wal))?$').test(entry)
    ) {
      throw new Error(invalidBackup)
    }
  }

  for (const [id, directory] of paths.list()) {
    const file = join(directory, 'source.json')
    const source = readBackupRecord<
      KnowledgeSource & {
        bodyFile?: string
        archivedFolder?: KnowledgeSource['folder']
      }
    >(file)
    const body =
      source?.bodyFile ??
      (source?.format === 'markdown' ? 'text.md' : 'text.txt')

    if (
      !source ||
      source.id !== id ||
      typeof source.title !== 'string' ||
      typeof source.date !== 'string' ||
      !new RegExp('^\\d{4}-\\d{2}-\\d{2}$').test(source.date) ||
      !Object.hasOwn(knowledgeSourceTypes, source.type) ||
      typeof body !== 'string' ||
      !bodyName.test(body) ||
      !lstatSync(join(directory, body), { throwIfNoEntry: false })?.isFile()
    ) {
      throw new Error(invalidBackup)
    }

    validateImages(directory, source.images)
    const recovered =
      imageDirectories.has(directory) &&
      (await recoverImages(directory, body, source.images))

    if (recovered) {
      source.images = recovered

      storage.save(directory, 'source.json', source)
    }

    if (source.file) {
      const { name, size } = source.file
      const original =
        typeof name === 'string' &&
        lstatSync(
          knowledgeOriginalPath(directory, name, paths.classified(directory)),
          { throwIfNoEntry: false },
        )

      if (!original || !original.isFile() || original.size !== size) {
        throw new Error(invalidBackup)
      }
    }
    const archivedFolder = source.folder ?? source.archivedFolder

    if (archivedFolder) {
      if (typeof archivedFolder.path !== 'string' || !archivedFolder.path) {
        throw new Error(invalidBackup)
      }

      // An imported ZIP cannot grant access to an arbitrary path on this computer.
      if (source.folder) {
        storage.save(directory, 'source.json', {
          ...source,
          folder: undefined,
          archivedFolder,
        })
      }

      detachedFolders++
    }
  }

  const reports = join(root, 'reports')

  if (lstatSync(reports, { throwIfNoEntry: false })) {
    for (const entry of await readdir(reports, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const directory = join(reports, entry.name)
      const report = readBackupRecord<KnowledgeReport>(
        join(directory, 'report.json'),
      )

      if (
        !report ||
        !Array.isArray(report.categories) ||
        typeof report.date !== 'string'
      ) {
        throw new Error(invalidBackup)
      }

      const categories: KnowledgeReport['categories'] = []
      let repaired = false

      for (const category of report.categories) {
        if (
          typeof category !== 'string' ||
          (category !== 'daily' &&
            !Object.hasOwn(knowledgeCategories, category))
        ) {
          throw new Error(invalidBackup)
        }
        const body = lstatSync(join(directory, category + '.md'), {
          throwIfNoEntry: false,
        })

        // Older releases removed a deleted note's files and metadata, but left its category.
        if (
          !body &&
          isKnowledgeEntryCategory(category) &&
          report.titles?.[category] === undefined &&
          report.sections?.[category] === undefined &&
          report.images?.[category] === undefined &&
          report.formattedMarkdown?.[category] === undefined
        ) {
          continue
        }

        if (!body?.isFile()) {
          throw new Error(invalidBackup)
        }

        validateImages(directory, report.images?.[category])
        const recovered =
          imageDirectories.has(directory) &&
          (await recoverImages(
            directory,
            category + '.md',
            report.images?.[category],
          ))

        if (recovered) {
          report.images = { ...report.images, [category]: recovered }

          repaired = true
        }

        categories.push(category)
      }

      if (repaired || categories.length !== report.categories.length) {
        storage.save(directory, 'report.json', { ...report, categories })
      }
    }
  }

  for (const name of [
    'settings.json',
    'daily-status.json',
    'soul-record-date.json',
  ]) {
    readBackupRecord(join(root, name))
  }

  const profileChats = storage.folder('profile-chats')

  if (lstatSync(profileChats, { throwIfNoEntry: false })) {
    for (const name of await readdir(profileChats)) {
      const chat = readBackupRecord<KnowledgeProfileChat>(
        join(profileChats, name),
      )

      if (
        !chat ||
        !name.endsWith('.json') ||
        !uuid.test(name.slice(0, -5)) ||
        !Array.isArray(chat.messages)
      ) {
        throw new Error(invalidBackup)
      }
    }
  }

  const analysis = readBackupRecord<KnowledgeAnalysis>(
    join(root, 'analysis.json'),
  )

  if (analysis) {
    if (
      !uuid.test(analysis.id) ||
      !Array.isArray(analysis.questions) ||
      !Array.isArray(analysis.findings)
    ) {
      throw new Error(invalidBackup)
    }
  }

  return detachedFolders
}

/** Check whether the backup location could be removed during uninstall.
 * @param root CodeR 安装或数据目录。
 * @param path 桌面实际目录。
 */
function contains(root: string, path: string) {
  const child = relative(root, path)

  return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)
}

/** Restore the selected ZIP, preserving a portable copy of the current library before switching.
 * @param archive 已接收的知识库 ZIP。
 * @param root 当前知识库目录。
 * @param desktop 解析电脑桌面目录的回调。
 * @param beforeSwitch 等待索引停止写入。
 * @param serverBackupDirectory 无桌面部署中用于保存旧库 ZIP 的独立目录。
 */
export async function restoreKnowledgeBackup(
  archive: string,
  root: string,
  desktop: () => Promise<string>,
  beforeSwitch: () => Promise<void>,
  serverBackupDirectory?: string,
): Promise<KnowledgeBackupRestore> {
  const parent = dirname(root)
  const stage = await mkdtemp(join(parent, '.knowledge-restore-'))
  const next = join(stage, 'next')
  const previous = join(stage, 'previous')
  let keepStage = false

  try {
    const { bavail, bsize } = await statfs(parent)

    await extractArchive(archive, next, {
      prefix: '个人知识库/',
      privateFiles: true,
      maxFiles: 100_000,
      maxEntries: 200_000,
      maxBytes: Math.max(0, bavail * bsize - 1024 ** 2),
    })
    const detachedFolders = await validateBackup(next)

    await beforeSwitch()

    const exists = Boolean(lstatSync(root, { throwIfNoEntry: false }))
    let previousBackup: string | undefined

    if (
      exists &&
      (await readdir(root)).some(
        (name) =>
          !name.startsWith('.') &&
          !new RegExp('^index\\.sqlite(?:-(?:journal|shm|wal))?$').test(name),
      )
    ) {
      if (serverBackupDirectory) {
        await mkdir(serverBackupDirectory, { recursive: true, mode: 0o700 })
      }
      const target = await realpath(serverBackupDirectory ?? (await desktop()))
      const insideInstallation = contains(await realpath(projectRoot), target)

      if (serverBackupDirectory && insideInstallation) {
        throw new Error('知识库备份目录位于 CodeR 安装目录内，无法保存独立备份')
      }

      if (
        !serverBackupDirectory &&
        (insideInstallation || contains(await realpath(parent), target))
      ) {
        throw new Error('电脑桌面位于 CodeR 安装或数据目录内，无法保存独立备份')
      }
      const backup = await exportKnowledgeZip(root, target, '导入前知识库备份')

      previousBackup = backup.name
    }

    if (exists) {
      renameSync(root, previous)
    }

    try {
      renameSync(next, root)
    } catch (error) {
      if (exists) {
        keepStage = true

        renameSync(previous, root)

        keepStage = false
      }

      throw error
    }

    return {
      previousBackup,
      detachedFolders,
      ...(previousBackup && serverBackupDirectory
        ? { previousBackupDirectory: serverBackupDirectory }
        : {}),
    }
  } finally {
    if (!keepStage) {
      await rm(stage, { recursive: true, force: true }).catch(() => {})
    }
  }
}
