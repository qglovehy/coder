import { mkdir, readdir, realpath, stat } from 'node:fs/promises'
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  posix,
  sep,
} from 'node:path'
import { homedir } from 'node:os'
import type { RemoteDirectoryPage } from '@coder/protocol/remote'
import {
  serverProjectDirectory,
  serverProjectMount,
} from './ServerProjectDirectory'

/** 在有效父目录内创建单层文件夹，不覆盖已有目录或接受路径穿越。
 * @param path 父目录的电脑绝对路径。
 * @param name 用户输入的单个文件夹名称。
 */
export async function createDirectory(path: string, name: string) {
  if (!isAbsolute(path) || path.length > 2048 || path.includes('\0')) {
    throw new Error('请先选择有效的电脑父目录')
  }
  const folder = name.trim()

  if (
    !folder ||
    folder.length > 100 ||
    folder === '.' ||
    folder === '..' ||
    new RegExp('[\\\\/:*?"<>|]').test(folder) ||
    new RegExp('[. ]$').test(folder) ||
    [...folder].some((character) => {
      const code = character.charCodeAt(0)

      return code < 32 || (code >= 127 && code <= 159)
    }) ||
    new RegExp('^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\.|$)', 'i').test(
      folder,
    )
  ) {
    throw new Error('请输入有效的文件夹名称，不能包含路径或特殊字符')
  }
  const parent = resolve(path)
  const target = join(parent, folder)

  try {
    if (!(await stat(parent)).isDirectory()) {
      throw new Error('父目录不是文件夹')
    }

    await mkdir(target)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('同名文件或目录已存在，请换一个名称')
    }

    throw new Error('无法新建电脑目录，请检查父目录及写入权限')
  }

  return browseDirectories(target)
}

/** 去除指向同一真实目录的磁盘入口，保留名称相同的独立磁盘。
 * @param roots 候选磁盘与用户目录入口。
 */
export async function accessibleDirectoryRoots(
  roots: { name: string; path: string }[],
) {
  const resolved = await Promise.all(
    roots.map(async (root) => {
      try {
        return { root, identity: await realpath(root.path) }
      } catch {
        return null
      }
    }),
  )
  const seen = new Set<string>()

  return resolved.flatMap((entry) => {
    if (!entry || seen.has(entry.identity)) {
      return []
    }

    seen.add(entry.identity)

    return [entry.root]
  })
}

/** 分页浏览电脑的一层目录，不递归扫描磁盘。
 * @param path 电脑绝对路径，空字符串代表磁盘列表。
 * @param cursor 上一次返回的目录分页游标。
 * @param platform 远端系统标识，测试时可模拟 Mac 根目录。
 * @param options 部署环境与用户目录，用于解析 Docker 项目挂载点。
 */
export async function browseDirectories(
  path = '',
  cursor?: string,
  platform = process.platform,
  options = { environment: process.env, home: homedir() },
): Promise<RemoteDirectoryPage> {
  const docker = options.environment.CODER_DOCKER === '1'
  const mount = serverProjectMount(options)
  const hostProjects = mount?.source
  const serverProjects = mount?.target
  const containerProjects = join(options.home, 'projects')
  const scope = docker ? { directoryScope: 'docker' as const } : {}

  if (!path) {
    const roots = docker
      ? [
          ...(serverProjects
            ? [{ name: '服务器项目 · ' + hostProjects, path: serverProjects }]
            : []),
          { name: '容器项目', path: containerProjects },
        ]
      : platform === 'win32'
        ? Array.from({ length: 26 }, (_, index) => ({
            name: String.fromCharCode(65 + index) + ':\\',
            path: String.fromCharCode(65 + index) + ':\\',
          }))
        : [
            {
              name: platform === 'darwin' ? 'Macintosh HD' : '根目录',
              path: '/',
            },
            { name: '用户目录', path: options.home },
            ...(platform === 'darwin'
              ? await readdir('/Volumes', { withFileTypes: true }).catch(
                  () => [],
                )
              : []
            )
              .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
              .map((entry) => ({
                name: entry.name,
                path: join('/Volumes', entry.name),
              })),
          ]
    const accessible = await accessibleDirectoryRoots(roots)

    return {
      path: '',
      parentPath: null,
      ...scope,
      platform:
        platform === 'win32'
          ? 'win32'
          : platform === 'linux'
            ? 'linux'
            : 'darwin',
      entries: accessible,
      nextCursor: null,
    }
  }

  if (path === '~') {
    path = docker
      ? serverProjectDirectory(options)?.target || containerProjects
      : options.home
  }

  if (!isAbsolute(path) || path.length > 2048 || path.includes('\0')) {
    throw new Error('请输入电脑上的有效绝对目录')
  }
  const offset = cursor ? Number(cursor) : 0

  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('目录分页游标无效')
  }
  const absolute = resolve(path)

  try {
    if (!(await stat(absolute)).isDirectory()) {
      throw new Error('目标不是文件夹')
    }
    const candidates = (
      await readdir(absolute, { withFileTypes: true })
    ).filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    const entries = (
      await Promise.all(
        candidates.map(async (entry) => {
          if (entry.isDirectory()) {
            return entry
          }

          try {
            return (await stat(join(absolute, entry.name))).isDirectory()
              ? entry
              : null
          } catch {
            // 失效或无权读取的链接不应阻止其他目录展示。
            return null
          }
        }),
      )
    )
      .filter((entry) => entry !== null)
      .sort((left, right) =>
        left.name.localeCompare(right.name, 'zh-CN', { numeric: true }),
      )
    const parent = dirname(absolute)
    const serverRelative = serverProjects
      ? relative(serverProjects, absolute)
      : undefined
    const segments = serverRelative?.split(sep)
    const displayPath =
      hostProjects &&
      segments &&
      serverRelative !== undefined &&
      !isAbsolute(serverRelative) &&
      segments[0] !== '..'
        ? posix.join(hostProjects, ...segments)
        : undefined

    return {
      path: absolute,
      parentPath:
        parent === absolute ||
        (docker &&
          (absolute === containerProjects || absolute === serverProjects))
          ? ''
          : parent,
      ...scope,
      ...(displayPath ? { displayPath } : {}),
      platform:
        platform === 'win32'
          ? 'win32'
          : platform === 'linux'
            ? 'linux'
            : 'darwin',
      entries: entries.slice(offset, offset + 100).map((entry) => ({
        name: entry.name,
        path: join(absolute, entry.name),
      })),
      nextCursor: offset + 100 < entries.length ? String(offset + 100) : null,
    }
  } catch {
    throw new Error('电脑目录不存在或无权读取，请检查路径')
  }
}
