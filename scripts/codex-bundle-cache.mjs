import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const manifestName = 'bundle-manifest.json'

/** 记录普通文件的内容和权限，避免把链接或损坏的文件打包。
 * @param directory 单个版本和平台的准备目录。
 */
function bundleFiles(directory) {
  if (!lstatSync(directory).isDirectory()) {
    throw new Error('Codex CLI 缓存目录无效')
  }
  const files = {}

  for (const entry of readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) {
      continue
    }
    const file = join(entry.parentPath, entry.name)
    const name = relative(directory, file).replaceAll('\\', '/')

    if (!entry.isFile()) {
      throw new Error('Codex CLI 缓存中包含非普通文件：' + name)
    }

    if (name !== manifestName) {
      files[name] = {
        mode: lstatSync(file).mode & 0o777,
        sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
      }
    }
  }

  return files
}

/** 校验缓存内所有文件，包括程序、辅助程序及许可证。
 * @param directory 指定版本和平台的缓存目录。
 * @param key 版本和平台标识。
 */
function readBundle(directory, key) {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, manifestName)))
    const files = bundleFiles(directory)

    if (
      manifest.key !== key ||
      !Object.hasOwn(files, manifest.binary) ||
      !isDeepStrictEqual(files, manifest.files)
    ) {
      return
    }

    return { directory, binary: manifest.binary }
  } catch {
    return undefined
  }
}

/** 下载并缓存完整的目标平台文件，校验通过的缓存可以离线复用。
 * @param root 项目缓存目录。
 * @param key 已校验的版本和目标平台标识。
 * @param prepare 准备程序文件和许可证，返回相对可执行文件路径。
 * @param log 打包进度输出。
 */
export async function cacheCodexBundle(root, key, prepare, log = console.log) {
  const directory = join(root, key)
  const cached = readBundle(directory, key)

  if (cached) {
    log('  复用已校验的 Codex CLI 缓存：' + key)

    return cached
  }

  mkdirSync(root, { recursive: true })
  const temporary = mkdtempSync(join(root, '.codex-'))
  const bundle = join(temporary, 'bundle')

  try {
    log('  准备 Codex CLI 并写入缓存：' + key)
    const binary = await prepare(bundle)
    const files = bundleFiles(bundle)

    writeFileSync(
      join(bundle, manifestName),
      JSON.stringify({ key, binary, files }),
    )

    // 其他进程可能已在本次下载期间写入了有效缓存。
    const existing = readBundle(directory, key)

    if (existing) {
      return existing
    }

    try {
      renameSync(directory, join(temporary, 'previous'))
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error
      }
    }

    try {
      renameSync(bundle, directory)
    } catch (error) {
      const concurrent = readBundle(directory, key)

      if (!concurrent) {
        throw error
      }

      return concurrent
    }

    return { directory, binary }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}
