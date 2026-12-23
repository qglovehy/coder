import { execFile } from 'node:child_process'
import { open, opendir, readdir, realpath, stat } from 'node:fs/promises'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path'
import { promisify } from 'node:util'
import {
  knowledgeFileBytes,
  type KnowledgeFolderListing,
} from '@coder/protocol/personalKnowledge'
import { launchWindowsDesktop } from './DesktopLauncher'
import { readWordText } from './knowledgeWord.mjs'

const run = promisify(execFile)

const ignoredDirectories = new Set([
  '.git',
  '.svn',
  '.coder',
  '.codex',
  'node_modules',
  '.venv',
  '.next',
  '.cache',
  'dist',
  'build',
  'vendor',
])
const indexedExtension = new RegExp(
  '\\.(?:txt|md|markdown|csv|tsv|json|log|xml|yaml|yml|ini|toml|docx)$',
  'i',
)
const desktopExtension = new RegExp(
  '\\.(?:docx?|dotx|xlsx?|pptx?|pdf|odt|ods|odp|rtf|txt|md|markdown|csv|tsv|json|png|jpe?g|gif|webp|bmp|tiff?|ico|mp[34]|m4[av]|wav|flac|ogg|mov|webm|avi|mkv|zip|7z|rar)$',
  'i',
)

/** Decode a text export, accepting UTF-8 and BOM-marked UTF-16.
 * @param data Bytes read from the selected file.
 * @param partial Whether the final character can cross the read boundary.
 */
export function decodeKnowledgeText(data: Buffer, partial = false) {
  const encoding =
    data[0] === 0xff && data[1] === 0xfe
      ? 'utf-16le'
      : data[0] === 0xfe && data[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'

  return new TextDecoder(encoding, { fatal: true })
    .decode(data, { stream: partial })
    .replace(new RegExp('\\0', 'g'), '')
    .trim()
}

/** Validate an existing registered root or a user-selected local directory.
 * @param path Absolute path selected on the computer.
 */
export async function knowledgeFolder(path: unknown) {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    path.length > 2048 ||
    path.includes('\0')
  ) {
    throw new Error('请选择有效的电脑文件夹')
  }

  const folder = await realpath(path).catch(() => '')

  if (!folder || !(await stat(folder)).isDirectory()) {
    throw new Error('项目文件夹暂不可访问，请检查磁盘或文件夹位置')
  }

  return folder
}

/** Resolve only a registered folder descendant and prevent escape through links.
 * @param root Registered absolute folder.
 * @param entry Optional relative file or directory path.
 */
export async function resolveKnowledgeEntry(root: string, entry: unknown) {
  const folder = await knowledgeFolder(root)

  if (
    relative(root, folder) ||
    typeof entry !== 'string' ||
    isAbsolute(entry) ||
    entry.length > 2048 ||
    entry.includes('\0') ||
    entry.split(new RegExp('[/\\\\]')).includes('..')
  ) {
    throw new Error('项目库路径无效')
  }

  const path = await realpath(resolve(folder, entry))
  const location = relative(folder, path)

  if (
    isAbsolute(location) ||
    location === '..' ||
    location.startsWith('..' + sep)
  ) {
    throw new Error('该文件不在已登记的项目文件夹内')
  }

  return { path, location, info: await stat(path) }
}

/** Page through a single registered directory without recursively loading its contents.
 * @param root Registered project folder.
 * @param entry Relative directory inside the folder.
 * @param offset Result offset from the previous page.
 */
export async function listKnowledgeFolder(
  root: string,
  entry: unknown,
  offset: unknown,
): Promise<KnowledgeFolderListing> {
  const directory = await resolveKnowledgeEntry(root, entry)
  const start = offset === undefined ? 0 : offset

  if (
    !directory.info.isDirectory() ||
    typeof start !== 'number' ||
    !Number.isSafeInteger(start) ||
    start < 0
  ) {
    throw new Error('项目库目录或分页位置无效')
  }

  const entries = (await readdir(directory.path, { withFileTypes: true }))
    .filter((item) => item.isFile() || item.isDirectory())
    .sort(
      (left, right) =>
        Number(right.isDirectory()) - Number(left.isDirectory()) ||
        left.name.localeCompare(right.name, 'zh-CN', { numeric: true }),
    )

  return {
    path: directory.location,
    entries: entries.slice(start, start + 100).map((item) => ({
      name: item.name,
      path: [directory.location, item.name].filter(Boolean).join(sep),
      directory: item.isDirectory(),
    })),
    next: entries.length > start + 100 ? start + 100 : null,
  }
}

/** Open a known document in the associated desktop app, and reveal other files in a folder.
 * @param path Validated existing absolute file or directory.
 * @param directory Whether the registered entry is a directory.
 * @param name Original file name when the stored path uses a generated name.
 */
export async function openKnowledgeResource(
  path: string,
  directory: boolean,
  name = basename(path),
) {
  const target = directory || desktopExtension.test(name) ? path : dirname(path)

  if (process.platform === 'win32') {
    try {
      await launchWindowsDesktop('knowledgeResource', target)
    } catch (cause) {
      if (directory || target !== path) {
        throw cause
      }

      await launchWindowsDesktop('knowledgeResource', dirname(path))
    }
  } else if (process.platform === 'darwin') {
    await run('/usr/bin/open', [target], { timeout: 10_000 })
  } else {
    throw new Error('此代理没有桌面文件查看器，请下载文件')
  }

  return { opened: true }
}

/** Read locally searchable text without opening native apps or executing the file.
 * @param path Validated file in a registered project folder.
 * @param plainText Whether an uploaded attachment declares a text MIME type.
 */
export async function folderText(path: string, plainText = false) {
  if (!plainText && !indexedExtension.test(path)) {
    return ''
  }

  if (extname(path).toLowerCase() === '.docx') {
    return (await readWordText(path).catch(() => '')).slice(
      0,
      knowledgeFileBytes,
    )
  }

  const file = await open(path, 'r')

  try {
    const buffer = Buffer.alloc(knowledgeFileBytes)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)

    return decodeKnowledgeText(
      buffer.subarray(0, bytesRead),
      bytesRead === buffer.length,
    )
  } finally {
    await file.close()
  }
}

/** Search the registered tree within a bounded per-question window and ignore generated data.
 * @param root Registered project folder.
 * @param limit Maximum number of recognized documents to read in one question.
 * @param deadline Optional shared monotonic time limit across multiple folders.
 */
export async function* folderMaterials(
  root: string,
  limit = 500,
  deadline = Infinity,
) {
  const start = await knowledgeFolder(root).catch(() => '')

  if (!start || relative(root, start)) {
    return
  }

  const queue = [start]

  deadline = Math.min(deadline, performance.now() + 4500)
  let read = 0

  for (
    let position = 0;
    position < queue.length && performance.now() < deadline && read < limit;
    position++
  ) {
    const location = await resolveKnowledgeEntry(
      start,
      relative(start, queue[position]),
    ).catch(() => undefined)
    const directory = location?.info.isDirectory()
      ? await opendir(location.path).catch(() => undefined)
      : undefined

    if (!directory) {
      continue
    }

    for await (const entry of directory) {
      if (performance.now() >= deadline || read >= limit) {
        break
      }

      const path = resolve(queue[position], entry.name)

      if (
        entry.isDirectory() &&
        !ignoredDirectories.has(entry.name.toLowerCase())
      ) {
        queue.push(path)
      } else if (entry.isFile() && indexedExtension.test(entry.name)) {
        read++
        const resolved = await resolveKnowledgeEntry(
          start,
          relative(start, path),
        ).catch(() => undefined)
        const text = resolved?.info.isFile()
          ? await folderText(resolved.path).catch(() => '')
          : ''

        if (resolved && text) {
          yield {
            path: resolved.location,
            title: entry.name,
            date: resolved.info.mtime.toISOString().slice(0, 10),
            text,
          }
        }
      }
    }
  }
}
