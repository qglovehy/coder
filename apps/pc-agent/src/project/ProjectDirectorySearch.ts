import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from 'node:path'
import { browseDirectories } from './DirectoryBrowser'

const ellipsis = new RegExp('(?:[.．]{2,}|…+)$', 'u')
const key = (name: string) =>
  name.toLowerCase().replace(new RegExp('[\\s_.-]+', 'gu'), '')

/** 只在用户给出的位置、用户目录或已有项目附近查找文件夹。
 * @param location 用户提供的盘符、目录片段或关键词。
 * @param projectPaths 已登记的项目目录，用于补充无盘符的搜索位置。
 * @param signal 小 R 当前回复的取消信号。
 */
export async function findProjectDirectories(
  location: string,
  projectPaths: string[],
  signal: AbortSignal,
) {
  const input = location.trim()
  const win = process.platform === 'win32'
  const path = win
    ? input
        .replace(new RegExp('^([a-z])\\s*(?:盘|[:：])\\s*', 'iu'), '$1:\\')
        .replaceAll('/', '\\')
        .replace(new RegExp('^([a-z]:)\\\\+', 'iu'), '$1\\')
    : input
  const absolute = isAbsolute(path)
  const root = parse(path).root
  const fragments = path
    .slice(root.length)
    .split(new RegExp(win ? '\\\\+' : '/+', 'u'))
    .map((part) => part.trim())
    .filter(Boolean)

  if (
    !fragments.length ||
    fragments.length > 20 ||
    [...path].some((character) => character.charCodeAt(0) < 32) ||
    fragments.some((part) => part === '.' || part === '..') ||
    (!win && new RegExp('^(?:[a-z]\\s*(?:盘|[:：])|\\\\\\\\)', 'iu').test(path))
  ) {
    return []
  }
  const docker = process.env.CODER_DOCKER === '1'
  const allowedRoots = docker
    ? (await browseDirectories('')).entries.map(({ path }) => path)
    : []
  const searchRoot =
    absolute && docker
      ? allowedRoots.find(
          (allowed) => path === allowed || path.startsWith(allowed + sep),
        )
      : root

  if (absolute && searchRoot === undefined) {
    return []
  }

  if (searchRoot && searchRoot !== root) {
    fragments.splice(0, relative(root, searchRoot).split(sep).length)
  }
  const directories = new Map<string, string>()
  const exists = async (folder: string) => {
    signal.throwIfAborted()

    return (await stat(folder).catch(() => undefined))?.isDirectory() ?? false
  }
  const inScope = (folder: string) =>
    !docker ||
    allowedRoots.some((allowed) => {
      const subpath = relative(allowed, folder)

      return (
        !isAbsolute(subpath) &&
        subpath !== '..' &&
        !subpath.startsWith('..' + sep)
      )
    })
  const add = async (folder: string) => {
    const name = basename(folder)
    const physical = await realpath(folder).catch(() => undefined)

    if (physical && inScope(physical) && name.trim()) {
      directories.set(physical, folder)
    }
  }

  if (
    absolute &&
    !ellipsis.test(path) &&
    inScope(path) &&
    (await exists(path))
  ) {
    await add(resolve(path))

    return [...directories.values()].map((path) => ({
      path,
      name: basename(path),
    }))
  }

  let roots: string[]

  if (absolute) {
    let parent = searchRoot!

    // 先沿已确定的目录往下走，最后的片段始终参与匹配。
    while (fragments.length > 1 && (await exists(join(parent, fragments[0])))) {
      parent = join(parent, fragments.shift()!)
    }

    roots = inScope(parent) ? [parent] : []
  } else {
    roots = docker
      ? allowedRoots
      : [
          homedir(),
          ...projectPaths
            .filter((path) => isAbsolute(path))
            .map((path) => dirname(path)),
        ]
  }

  const tokens = (
    fragments.length === 1
      ? fragments[0].split(new RegExp('\\s+', 'u'))
      : fragments
  )
    .map((part) => key(part.replace(ellipsis, '')))
    .filter(Boolean)

  if (!tokens.length || tokens.length > 20) {
    return []
  }

  // 先尝试相邻的目录层级，再在同一范围内补找中间省略了一层的位置。
  const queue = [...new Set(roots)]
    .slice(0, 32)
    .map((path) => ({ path, index: 0 }))
  const skipped: typeof queue = []
  const visited = new Set<string>()

  for (let checked = 0; checked < 96 && directories.size < 8; checked++) {
    if (!queue.length && !directories.size) {
      queue.push(...skipped.splice(0))
    }
    const next = queue.shift()

    if (!next) {
      break
    }
    const { path: parent, index } = next
    const visit = parent + '\0' + index

    if (visited.has(visit)) {
      continue
    }

    visited.add(visit)

    signal.throwIfAborted()
    const entries = await readdir(parent, { withFileTypes: true }).catch(
      () => [],
    )
    const folders = entries
      .filter((entry) => entry.isDirectory())
      .sort((left, right) =>
        left.name.localeCompare(right.name, 'zh-CN', { numeric: true }),
      )

    for (const folder of folders) {
      const name = key(folder.name)
      const target = join(parent, folder.name)
      let end = index
      let prefix = ''

      while (end < tokens.length && name.includes(prefix + tokens[end])) {
        prefix += tokens[end++]
      }

      if (end === tokens.length) {
        await add(target)

        if (directories.size >= 8) {
          break
        }
      } else if (end > index) {
        if (queue.length < 96) {
          queue.push({ path: target, index: end })
        }
      } else if (skipped.length < 32 && roots.includes(parent)) {
        skipped.push({ path: target, index })
      }
    }
  }

  return [...directories.values()].map((path) => ({
    path,
    name: basename(path),
  }))
}
