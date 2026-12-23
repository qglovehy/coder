import archiver from 'archiver'
import { constants, createWriteStream } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  mkdtemp,
  readdir,
  realpath,
  rm,
  rmdir,
} from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** 收集知识库已发布的普通文件及其版本信息。
 * @param directory 当前知识库根目录。
 */
async function inventory(directory) {
  const files = new Map()

  /** 遍历已发布目录，跳过链接及以点开头的上传、写入和删除暂存项。
   * @param prefix 相对于知识库根目录的路径。
   */
  async function visit(prefix) {
    const entries = await readdir(join(directory, prefix))

    for (const entry of entries) {
      if (
        entry.startsWith('.') ||
        (!prefix &&
          new RegExp('^index\\.sqlite(?:-(?:journal|shm|wal))?$').test(entry))
      ) {
        continue
      }
      const name = prefix + entry
      const stats = await lstat(join(directory, name))

      if (stats.isDirectory()) {
        await visit(name + '/')
      } else if (stats.isFile()) {
        files.set(name, stats)
      }
    }
  }

  const root = await lstat(directory).catch((error) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
  })

  if (root) {
    if (!root.isDirectory()) {
      throw new Error('知识库目录不可用')
    }

    await visit('')
  }

  return files
}

/** 保存已完成的压缩包，为重复导出分配独立文件名。
 * @param archive 已写完的临时 ZIP。
 * @param desktop 电脑桌面目录。
 * @param base 导出的 ZIP 文件名主体。
 */
async function publish(archive, desktop, base) {
  for (let version = 1; ; version++) {
    const name = base + (version === 1 ? '' : ' (' + version + ')') + '.zip'
    const target = join(desktop, name)

    try {
      await link(archive, target).catch((error) => {
        if (!['ENOTSUP', 'ENOSYS', 'EPERM', 'EXDEV'].includes(error.code)) {
          throw error
        }

        return copyFile(archive, target, constants.COPYFILE_EXCL)
      })

      return { name }
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
  }
}

/** 流式导出个人知识库，确认归档期间文件未发生变化后发布 ZIP。
 * @param directory 当前知识库根目录。
 * @param desktop 已解析的电脑桌面路径。
 * @param label 桌面压缩包的名称前缀。
 */
export async function exportKnowledgeZip(
  directory,
  desktop,
  label = '个人知识库',
) {
  if (!desktop || !isAbsolute(desktop)) {
    throw new Error('找不到电脑桌面目录')
  }
  const destination = await realpath(desktop).catch(() => {
    throw new Error('电脑桌面目录不可用')
  })

  if (!(await lstat(destination)).isDirectory()) {
    throw new Error('电脑桌面目录不可用')
  }
  const root = await realpath(directory).catch((error) => {
    if (error.code !== 'ENOENT') {
      throw error
    }

    return directory
  })
  const withinLibrary = relative(root, destination)

  if (
    withinLibrary === '' ||
    (!isAbsolute(withinLibrary) &&
      withinLibrary !== '..' &&
      !withinLibrary.startsWith('..' + sep))
  ) {
    throw new Error('电脑桌面不能位于知识库目录内')
  }
  const files = await inventory(directory)
  const staging = await mkdtemp(join(destination, '.coder-knowledge-export-'))
  const temporary = join(staging, 'knowledge.zip')

  try {
    const archive = archiver('zip', { zlib: { level: 3 } })

    archive.on('warning', (error) => archive.destroy(error))

    archive.append(Buffer.alloc(0), {
      name: '个人知识库/',
      type: 'directory',
    })

    for (const [name, stats] of files) {
      archive.file(join(directory, name), {
        name: '个人知识库/' + name,
        stats,
        mode: 0o600,
      })
    }
    const writing = pipeline(
      archive,
      createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
    )

    try {
      await Promise.all([writing, archive.finalize()])
    } catch (error) {
      archive.destroy()

      await writing.catch(() => undefined)

      throw error
    }
    const current = await inventory(directory)

    if (
      current.size !== files.size ||
      [...files].some(([name, before]) => {
        const after = current.get(name)

        return (
          !after ||
          before.ino !== after.ino ||
          before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs ||
          before.ctimeMs !== after.ctimeMs
        )
      })
    ) {
      throw new Error('导出期间知识库内容发生变化，请重新导出')
    }
    const now = new Date()
    const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ')
      .replaceAll(':', '-')

    return await publish(temporary, destination, label + ' ' + stamp)
  } finally {
    await rm(temporary, { force: true })

    await rmdir(staging)
  }
}
