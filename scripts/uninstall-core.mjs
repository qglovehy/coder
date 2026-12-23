import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { rename, writeFile } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'

/** 原子发布卸载状态，短暂文件占用时等待重试，持续失败时保留真实错误。
 * @param file 本次独立卸载进程的状态文件。
 * @param state 已实际到达的阶段和反馈。
 * @param operations 文件操作及等待实现，测试可模拟瞬时占用。
 */
export async function writeUninstallState(file, state, operations = {}) {
  const { write = writeFile, move = rename, wait = setTimeout } = operations

  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await write(file + '.next', JSON.stringify(state), { mode: 0o600 })

      await move(file + '.next', file)

      return
    } catch (error) {
      if (
        !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) ||
        attempt === 99
      ) {
        throw error
      }
    }

    await wait(50)
  }
}

/** 比较当前平台上的绝对路径，不把相邻的同名前缀目录视作同一目录。
 * @param left 第一条路径。
 * @param right 第二条路径。
 */
export function samePath(left, right) {
  const normalize = (value) =>
    process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value)

  return normalize(left) === normalize(right)
}

/** 判断目标是否严格位于指定目录下。
 * @param parent 允许的父目录。
 * @param target 待检查的目标。
 */
export function inside(parent, target) {
  const part = relative(resolve(parent), resolve(target))

  return (
    Boolean(part) &&
    !isAbsolute(part) &&
    part !== '..' &&
    !part.startsWith('..' + sep)
  )
}

/** 拒绝磁盘、用户目录、常用容器和目录链接，并捕获删除前必须复核的文件身份。
 * @param path 用户即将在卸载页确认的完整目录。
 * @param home 当前用户目录，测试可提供独立目录。
 */
export function targetIdentity(path, home = homedir()) {
  const target = resolve(path)
  const containers = [
    home,
    tmpdir(),
    ...['Desktop', 'Documents', 'Downloads', 'Library', 'AppData'].map((name) =>
      join(home, name),
    ),
  ]

  if (
    dirname(target) === target ||
    containers.some((item) => samePath(item, target)) ||
    inside(target, home)
  ) {
    throw new Error('拒绝卸载磁盘根目录、用户目录或公共文件夹。')
  }

  if (!existsSync(target)) {
    return { path: target, missing: true }
  }
  const stat = lstatSync(target)

  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    !samePath(target, realpathSync(target))
  ) {
    throw new Error('卸载目录不能是文件、符号链接或重定向目录。')
  }

  return {
    path: target,
    dev: String(stat.dev),
    ino: String(stat.ino),
    birth: stat.birthtimeMs,
  }
}

/** 仅允许删除启动时已确认的同一个目录，拒绝运行期间的目录替换。
 * @param identity 启动卸载页时捕获的身份。
 * @param home 当前用户目录。
 */
export function verifyTarget(identity, home) {
  const current = targetIdentity(identity.path, home)

  if (current.missing) {
    return false
  }

  if (
    identity.missing ||
    current.dev !== identity.dev ||
    current.ino !== identity.ino ||
    current.birth !== identity.birth
  ) {
    throw new Error('待删除目录已被替换，请关闭卸载页后重新打开。')
  }

  return true
}

/** 从固定安装入口创建卸载计划；网页不能提交或修改删除路径。
 * @param workspace 当前安装目录。
 * @param directory 当前私有配置目录。
 * @param home 当前用户目录。
 * @param configurationPointer 独立迁移指向的管理位置和事务标识。
 */
export function createUninstallPlan(
  workspace,
  directory,
  home = homedir(),
  configurationPointer,
) {
  const installation = targetIdentity(workspace, home)
  const configuredPath = resolve(directory)
  const link = existsSync(configuredPath)
    ? lstatSync(configuredPath)
    : undefined
  const location = link?.isSymbolicLink()
    ? realpathSync(configuredPath)
    : configuredPath
  let configurationAlias

  if (link?.isSymbolicLink()) {
    const marker = join(location, '.coder-migration-origin.json')
    const origin =
      existsSync(marker) && lstatSync(marker).isFile()
        ? JSON.parse(readFileSync(marker, 'utf8'))
        : null

    if (
      basename(location).toLowerCase() !== '.coder' ||
      typeof origin?.source !== 'string' ||
      typeof origin?.target !== 'string' ||
      !samePath(origin.source, configuredPath) ||
      !samePath(origin.target, location)
    ) {
      throw new Error(
        '卸载目录不能是文件、符号链接或未经 CodeR 迁移的重定向目录。',
      )
    }

    configurationAlias = {
      path: configuredPath,
      dev: String(link.dev),
      ino: String(link.ino),
    }
  }

  const configuration = targetIdentity(location, home)

  if (
    installation.missing ||
    [configuredPath, location].some(
      (path) =>
        samePath(workspace, path) ||
        inside(workspace, path) ||
        inside(path, workspace),
    )
  ) {
    throw new Error('安装目录与私有配置目录必须存在明确且互不重叠的边界。')
  }
  const metadata = JSON.parse(
    readFileSync(join(workspace, 'package.json'), 'utf8'),
  )

  if (
    !['coder', 'coder-release'].includes(metadata.name) ||
    !existsSync(join(workspace, 'scripts/delivery-files.json')) ||
    !existsSync(join(workspace, 'Start-CodeR.command'))
  ) {
    throw new Error('当前目录不是完整的 CodeR 安装目录，未执行卸载。')
  }

  const cliTools = ['clis', 'cli-versions'].map((name) =>
    targetIdentity(join(location, 'tools', name), home),
  )

  const plan = {
    version: 1,
    home: resolve(home),
    installation,
    configuration,
    configurationAlias,
    configurationPointer,
    cliTools,
  }

  verifyConfigurationPointer(plan)

  return plan
}

/** 确认卸载只会清理指向当前数据目录的迁移配置。
 * @param plan 已确认的卸载目标及迁移指向。
 */
function verifyConfigurationPointer(plan) {
  const pointer = plan.configurationPointer

  if (!pointer) {
    return
  }

  if (
    pointer.path !== pointer.anchor + '.location.json' ||
    !lstatSync(pointer.path).isFile()
  ) {
    throw new Error('迁移目录指向已变化，请重新打开卸载页。')
  }

  const value = JSON.parse(readFileSync(pointer.path, 'utf8'))

  if (
    value.id !== pointer.id ||
    !samePath(value.target, plan.configuration.path)
  ) {
    throw new Error('迁移目录指向已变化，请重新打开卸载页。')
  }
}

/** 复核并执行网页确认的卸载，先停止服务和清理系统入口，再删除用户确认的目录。
 * @param plan 只在本机生成的固定计划。
 * @param keepConfig 用户是否明确选择保留私有目录。
 * @param platform 当前平台的服务和快捷方式清理实现。
 * @param update 向网页报告真实阶段。
 */
export async function uninstallInstallation(
  plan,
  keepConfig,
  platform,
  update = () => {},
) {
  if (typeof keepConfig !== 'boolean' || plan.version !== 1) {
    throw new Error('请明确选择是否保留 .coder。')
  }
  const workspace = plan.installation.path

  verifyTarget(plan.installation, plan.home)

  verifyTarget(plan.configuration, plan.home)

  verifyConfigurationAlias(plan)

  verifyConfigurationPointer(plan)
  const cliTools =
    plan.cliTools ||
    ['clis', 'cli-versions'].map((name) =>
      targetIdentity(join(plan.configuration.path, 'tools', name), plan.home),
    )

  if (!Array.isArray(cliTools) || cliTools.length !== 2) {
    throw new Error('CLI 卸载计划无效，未执行卸载。')
  }

  for (const [index, tool] of cliTools.entries()) {
    if (
      !['clis', 'cli-versions'][index] ||
      !samePath(
        tool.path,
        join(plan.configuration.path, 'tools', ['clis', 'cli-versions'][index]),
      )
    ) {
      throw new Error('CLI 卸载目录不匹配，未执行卸载。')
    }

    verifyTarget(tool, plan.home)
  }
  const lock = join(workspace, '.coder-uninstall.lock')
  const owner = JSON.stringify({ pid: process.pid })

  if (existsSync(workspace)) {
    if (existsSync(lock)) {
      const previous = JSON.parse(readFileSync(lock, 'utf8'))

      if (!Number.isInteger(previous.pid) || previous.pid <= 0) {
        throw new Error('卸载锁无效，请关闭卸载页面并检查安装目录。')
      }

      try {
        process.kill(previous.pid, 0)

        throw new Error('另一个卸载正在进行，请使用已打开的卸载页面。')
      } catch (error) {
        if (error.code !== 'ESRCH') {
          throw error
        }
      }

      rmSync(lock)
    }

    writeFileSync(lock, owner, { flag: 'wx', mode: 0o600 })
  }

  try {
    await update('stopping', '正在关闭电脑代理和网页服务…')

    await platform.stopAndClean(plan, keepConfig)

    await update('removing', '正在删除安装目录和 CLI 程序…')

    if (verifyTarget(plan.configuration, plan.home)) {
      for (const tool of cliTools) {
        if (verifyTarget(tool, plan.home)) {
          rmSync(tool.path, {
            recursive: true,
            force: false,
            maxRetries: 20,
            retryDelay: 150,
          })
        }
      }

      for (const script of [
        'login-claude.ps1',
        'login-claude.command',
        'login-gemini.ps1',
        'login-gemini.command',
      ]) {
        rmSync(join(plan.configuration.path, script), { force: true })
      }
    }

    if (verifyTarget(plan.installation, plan.home)) {
      rmSync(workspace, {
        recursive: true,
        force: false,
        maxRetries: 20,
        retryDelay: 150,
      })
    }

    if (!keepConfig) {
      await update('configuration', '正在删除账号、配置和记录…')

      verifyConfigurationAlias(plan)

      verifyConfigurationPointer(plan)

      if (verifyTarget(plan.configuration, plan.home)) {
        rmSync(plan.configuration.path, {
          recursive: true,
          force: false,
          maxRetries: 20,
          retryDelay: 150,
        })
      }

      if (plan.configurationAlias) {
        verifyConfigurationAlias(plan, true)

        unlinkSync(plan.configurationAlias.path)
      }

      if (plan.configurationPointer) {
        verifyConfigurationPointer(plan)

        unlinkSync(plan.configurationPointer.path)
      }
    }

    if (
      existsSync(workspace) ||
      (!keepConfig && existsSync(plan.configuration.path))
    ) {
      throw new Error('仍有文件未能删除，请关闭占用文件的程序后重试。')
    }

    await update(
      'completed',
      keepConfig
        ? '卸载完成，.coder 已保留。'
        : '卸载完成，安装目录和 .coder 均已删除。',
    )
  } finally {
    if (existsSync(lock) && readFileSync(lock, 'utf8') === owner) {
      rmSync(lock)
    }
  }
}

/** Ensure a previously approved compatibility link still points to the same data directory.
 * @param plan Previously verified uninstall plan.
 * @param removed Whether the physical directory has already been deleted.
 */
function verifyConfigurationAlias(plan, removed = false) {
  const alias = plan.configurationAlias

  if (!alias) {
    return
  }

  const stat = lstatSync(alias.path)

  if (
    !stat.isSymbolicLink() ||
    String(stat.dev) !== alias.dev ||
    String(stat.ino) !== alias.ino ||
    (!removed && !samePath(realpathSync(alias.path), plan.configuration.path))
  ) {
    throw new Error('CodeR 数据目录联接已变化，请重新打开卸载页面。')
  }
}

/** 只接受卸载器自己创建的普通临时目录，防止自清理越界。
 * @param directory 本次卸载器的临时目录。
 */
export function verifyUninstallStaging(directory) {
  const target = resolve(directory)

  if (
    !samePath(dirname(target), realpathSync(tmpdir())) ||
    !new RegExp('^coder-uninstall-[\\da-f-]{36}$').test(basename(target)) ||
    lstatSync(target).isSymbolicLink() ||
    !samePath(realpathSync(target), target)
  ) {
    throw new Error('卸载程序临时目录边界不匹配。')
  }

  return target
}
