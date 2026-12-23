import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { platformDependencyDirectory } from './platform-runtime.mjs'

const execute = promisify(execFile)

/** 获取安装包内与当前平台和锁文件匹配的依赖归档。
 * @param workspace CodeR 安装目录。
 * @param platform 当前平台和架构标识。
 */
export function bundledDependencyArchive(
  workspace,
  platform = process.platform + '-' + process.arch,
) {
  if (
    !new RegExp('^(?:(?:darwin|linux)-(?:arm64|x64)|win32-x64)$').test(platform)
  ) {
    return
  }

  return matchingDependencyArchive(
    workspace,
    platformDependencyDirectory(workspace, platform),
  )
}

/** 验证依赖归档及其对应的锁文件，支持旧版 Mac 的单摘要记录。
 * @param workspace 当前安装目录。
 * @param runtime 目标平台归档目录。
 */
function matchingDependencyArchive(workspace, runtime) {
  const metadata = join(runtime, 'dependencies.sha256')
  const archive = join(runtime, 'dependencies.tar.gz')

  if (!existsSync(metadata)) {
    if (existsSync(archive)) {
      throw new Error('包内运行依赖缺少校验记录，请重新解压完整安装包。')
    }

    return
  }

  const lock = createHash('sha256')
    .update(readFileSync(join(workspace, 'package-lock.json')))
    .digest('hex')

  const [expectedLock, expectedArchive] = readFileSync(metadata, 'utf8')
    .trim()
    .split(new RegExp('\\s+'))

  if (expectedLock !== lock) {
    return
  }

  if (
    !existsSync(archive) ||
    (expectedArchive &&
      createHash('sha256').update(readFileSync(archive)).digest('hex') !==
        expectedArchive)
  ) {
    throw new Error('包内运行依赖缺失或校验失败，请重新解压完整安装包。')
  }

  return archive
}

/** 从包内归档恢复运行依赖，验证完成后再替换原目录。
 * @param workspace CodeR 安装目录。
 * @param archive 已匹配当前平台和锁文件的依赖归档。
 * @param command 解压命令执行器。
 */
export async function unpackBundledDependencies(
  workspace,
  archive,
  command = execute,
) {
  const staging = mkdtempSync(join(workspace, '.coder-offline-deps-'))
  const installed = join(workspace, 'node_modules')
  const prepared = join(staging, 'node_modules')
  const previous = join(staging, 'previous')

  try {
    const windows = process.platform === 'win32'
    const tar = windows
      ? join(process.env.SystemRoot, 'System32/tar.exe')
      : 'tar'

    await command(tar, ['-xzf', archive, '-C', staging], {
      timeout: 5 * 60 * 1000,
    })

    if (!existsSync(join(prepared, 'tsx/dist/loader.mjs'))) {
      throw new Error('缺少 tsx 运行入口')
    }

    const esbuild = join(
      prepared,
      '@esbuild',
      process.platform + '-' + process.arch,
      windows ? 'esbuild.exe' : 'bin/esbuild',
    )

    if (!existsSync(esbuild)) {
      throw new Error('缺少当前平台的 esbuild')
    }

    if (!windows) {
      chmodSync(esbuild, 0o755)
    }

    // 链接到安装目录中的协议代码，避免依赖包内残留旧副本。
    const protocol = resolve(workspace, 'packages/protocol')

    if (!existsSync(join(protocol, 'package.json'))) {
      throw new Error('安装包缺少共享协议文件')
    }

    mkdirSync(join(prepared, '@coder'), { recursive: true })

    symlinkSync(
      windows ? protocol : '../../packages/protocol',
      join(prepared, '@coder/protocol'),
      windows ? 'junction' : 'dir',
    )

    if (existsSync(installed)) {
      renameSync(installed, previous)
    }

    renameSync(prepared, installed)
  } catch (error) {
    if (existsSync(previous)) {
      renameSync(previous, installed)
    }

    throw new Error('无法恢复包内运行依赖：' + error.message, {
      cause: error,
    })
  } finally {
    if (!existsSync(previous) || existsSync(installed)) {
      rmSync(staging, { recursive: true, force: true })
    }
  }
}
