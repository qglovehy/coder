import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const renameWait = new Int32Array(new SharedArrayBuffer(4))

/** 判断文件是否可能被占用或拒绝写入。
 * @param error 文件系统返回的异常。
 */
export function knowledgeFileWriteBlocked(error: unknown) {
  const code = (error as NodeJS.ErrnoException | null)?.code

  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
}

/** 清理未发布或已不再引用的文件，保留原始保存结果。
 * @param path 已知且不再需要的文件路径。
 */
export function cleanKnowledgeWriteFile(path: string) {
  try {
    rmSync(path, { force: true })
  } catch (error) {
    console.warn(
      '未能清理知识库保存文件',
      (error as NodeJS.ErrnoException).code,
    )
  }
}

/** Read an optional data file and surface malformed data or disk errors.
 * @param file Owned path within the library.
 */
export function readKnowledgeJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }

    throw error
  }
}

/** List matching files or directories, ignoring links and unpublished writes.
 * @param directory Owned library directory.
 * @param pattern Managed names.
 * @param folders Whether to return directories.
 */
export function knowledgeFileNames(
  directory: string,
  pattern: RegExp,
  folders = false,
) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter(
        (item) =>
          (folders ? item.isDirectory() : item.isFile()) &&
          pattern.test(item.name),
      )
      .map((item) => item.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return []
    }

    throw error
  }
}

/** Validate and normalize a user-provided text field.
 * @param value Input field.
 * @param max Maximum allowed characters.
 */
export function knowledgeTextField(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max || !value.trim()) {
    throw new Error('请检查必填内容与长度')
  }

  return value.trim()
}

/** Resolve persistent paths and replace records within the private knowledge directory. */
export class KnowledgeStorage {
  /** Store the path without touching the filesystem.
   * @param directory Root of the private knowledge library.
   */
  constructor(private directory: string) {}

  /** Resolve and verify a managed directory, creating it only when requested.
   * @param name Fixed child directory name.
   * @param create Whether writes need the directory.
   */
  folder(
    name: 'sources' | 'reports' | 'profile-chats' | 'root',
    create = false,
  ) {
    const path = name === 'root' ? this.directory : join(this.directory, name)

    if (name !== 'root') {
      this.folder('root', create)
    }

    if (create) {
      mkdirSync(path, { recursive: true, mode: 0o700 })
    }

    try {
      if (!lstatSync(path).isDirectory()) {
        throw new Error('知识库目录不可用')
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }

    return path
  }

  /** Replace a single JSON record after its new contents are written completely.
   * @param directory Validated destination directory.
   * @param filename Fixed record name.
   * @param value Record to write.
   */
  save(directory: string, filename: string, value: unknown) {
    this.write(directory, filename, JSON.stringify(value))
  }

  /** Atomically replace a local text document.
   * @param directory Validated destination directory.
   * @param filename Fixed record name.
   * @param text UTF-8 text to save.
   */
  write(directory: string, filename: string, text: string) {
    const temporary = join(directory, '.' + randomUUID())
    const target = join(directory, filename)

    try {
      writeFileSync(temporary, text, {
        mode: 0o600,
        flag: 'wx',
      })

      for (let attempt = 0; ; attempt++) {
        try {
          renameSync(temporary, target)

          return
        } catch (error) {
          if (
            process.platform !== 'win32' ||
            attempt === 3 ||
            !knowledgeFileWriteBlocked(error)
          ) {
            throw error
          }

          // 保持现有同步写入顺序，仅给 Windows 文件短暂占用留出 150 ms。
          Atomics.wait(renameWait, 0, 0, 25 * (attempt + 1))
        }
      }
    } catch (error) {
      cleanKnowledgeWriteFile(temporary)

      throw error
    }
  }

  /** Publish a complete directory in a single rename and clean up failed writes.
   * @param destination Owned directory that will receive the completed record.
   * @param write Populate the temporary sibling directory before publishing.
   */
  publishDirectory(destination: string, write: (staging: string) => void) {
    const staging = join(dirname(destination), '.' + randomUUID())

    mkdirSync(staging, { mode: 0o700 })

    try {
      write(staging)

      renameSync(staging, destination)
    } finally {
      rmSync(staging, { force: true, recursive: true })
    }
  }
}

/** Read UTF-8 material, allowing concurrent removal during searches and retrieval.
 * @param file Managed material path.
 */
export async function readKnowledgeText(file: string) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }

    throw error
  }
}
