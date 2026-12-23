import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, posix, relative, sep } from 'node:path'
import { writeDockerJson } from '../../../../scripts/docker-data.mjs'
import type { ServerProjectDirectoryStatus } from '@coder/protocol/remote'

const deployment = { environment: process.env, home: homedir() }

/** 读取 Compose 授权挂载的服务器项目根目录。
 * @param options 容器环境变量与用户目录。
 */
export function serverProjectMount(options = deployment) {
  const source = options.environment.CODER_HOST_PROJECTS

  if (
    options.environment.CODER_DOCKER !== '1' ||
    !source ||
    !posix.isAbsolute(source)
  ) {
    return
  }

  return {
    source: posix.resolve(source),
    target: join(options.home, 'server-projects', ...source.split('/')),
  }
}

/** 将服务器目录映射到已授权挂载内，检查路径与实际目录均在范围内。
 * @param mount 当前容器的绑定挂载。
 * @param path 用户输入或上一次保存的服务器绝对目录。
 */
function projectDirectory(
  mount: NonNullable<ReturnType<typeof serverProjectMount>>,
  path: unknown,
) {
  if (
    typeof path !== 'string' ||
    path.length > 2048 ||
    path.includes('\0') ||
    !posix.isAbsolute(path)
  ) {
    throw new Error('请输入服务器上的绝对目录')
  }
  const displayPath = posix.resolve(path)
  const parts = posix.relative(mount.source, displayPath).split('/')

  if (parts[0] === '..') {
    throw new Error('请选择已挂载的服务器项目目录或其子目录')
  }
  const target = join(mount.target, ...parts)
  let linkPath: string

  try {
    linkPath = relative(realpathSync(mount.target), realpathSync(target))

    if (!statSync(target).isDirectory()) {
      throw new Error('不是目录')
    }

    accessSync(target, constants.R_OK | constants.X_OK)
  } catch {
    throw new Error('服务器目录不存在或容器无权读取')
  }

  if (isAbsolute(linkPath) || linkPath.split(sep)[0] === '..') {
    throw new Error('目录链接指向已挂载的服务器项目范围之外')
  }

  return { displayPath, target }
}

/** 获取目录选择器的起始目录，保存的子目录失效后回到挂载根目录。
 * @param options 容器环境变量与用户目录。
 */
export function serverProjectDirectory(options = deployment) {
  const mount = serverProjectMount(options)

  if (!mount) {
    return
  }
  const directory = options.environment.CODER_CONFIG_DIR

  if (directory) {
    try {
      const saved = JSON.parse(
        readFileSync(join(directory, 'server-project-directory.json'), 'utf8'),
      )

      if (saved.root === mount.source) {
        return projectDirectory(mount, saved.path)
      }
    } catch {
      // 已删除的目录和旧挂载中的路径均回到当前根目录。
    }
  }

  return { displayPath: mount.source, target: mount.target }
}

/** 返回设置页可用的服务器挂载范围以及起始目录。 */
export function serverProjectDirectoryStatus(): ServerProjectDirectoryStatus {
  return {
    root: serverProjectMount()?.source || '',
    path: serverProjectDirectory()?.displayPath || '',
  }
}

/** 保存默认浏览目录，下一次进入目录选择器时立即使用。
 * @param path 用户输入的服务器绝对目录。
 * @param options 容器环境变量与用户目录。
 */
export function setServerProjectDirectory(
  path: unknown,
  options = deployment,
): ServerProjectDirectoryStatus {
  const mount = serverProjectMount(options)
  const directory = options.environment.CODER_CONFIG_DIR

  if (!mount || !directory) {
    throw new Error('当前部署没有挂载服务器项目目录')
  }
  const selected = projectDirectory(
    mount,
    typeof path === 'string' ? path.trim() : path,
  )

  writeDockerJson(join(directory, 'server-project-directory.json'), {
    root: mount.source,
    path: selected.displayPath,
  })

  return { root: mount.source, path: selected.displayPath }
}
