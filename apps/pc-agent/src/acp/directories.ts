import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Resolve existing parents so symlinks cannot disguise overlapping data directories.
 * @param path Absolute configured directory.
 */
function canonicalPath(path: string): string {
  if (existsSync(path)) {
    return realpathSync(path)
  }

  const parent = dirname(path)

  return parent === path
    ? path
    : resolve(canonicalPath(parent), relative(parent, path))
}

/** Check equality and nesting using the filesystem's path casing rules.
 * @param first First absolute directory.
 * @param second Second absolute directory.
 */
function overlaps(first: string, second: string) {
  const paths = [first, second].map((path) => {
    const canonical = canonicalPath(path)

    const normalized =
      process.platform === 'win32' ? canonical.toLowerCase() : canonical

    return normalized.endsWith(sep) ? normalized : normalized + sep
  })

  return (
    paths[0] === paths[1] ||
    paths[0].startsWith(paths[1]) ||
    paths[1].startsWith(paths[0])
  )
}

/** Require private, non-nested directories separate from existing CLI accounts.
 * @param dataDirectory Proxy history and attachments directory.
 * @param cliDirectory CLI configuration and credential directory.
 * @param protectedDirectories Existing CLI and desktop directories.
 */
export function assertAcpDirectories(
  dataDirectory: string,
  cliDirectory: string,
  protectedDirectories: string[],
) {
  if (!isAbsolute(dataDirectory) || !isAbsolute(cliDirectory)) {
    throw new Error('代理数据和 CLI 配置目录必须使用绝对路径')
  }

  if (
    overlaps(dataDirectory, cliDirectory) ||
    protectedDirectories.some(
      (path) => overlaps(dataDirectory, path) || overlaps(cliDirectory, path),
    )
  ) {
    throw new Error('代理、CLI 与已有账号目录必须独立且不能嵌套')
  }
}
