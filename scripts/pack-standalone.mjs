import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  openSync,
  closeSync,
} from 'node:fs'
import { join, resolve, dirname, basename, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { projectRoot } from '../config/local.mjs'
import { consolePackageProgress } from './package-progress.mjs'
import { bundleRuntimeDependencies } from './bundle-runtime-dependencies.mjs'
import { bundleCodex } from './bundle-codex.mjs'

/** 校验独立交付目录中的必需文件。
 * @param directory 已准备的混淆运行目录。
 */
export function finalizeStandalone(directory) {
  const file = join(directory, 'scripts/delivery-files.json')
  const required = JSON.parse(readFileSync(file, 'utf8'))

  for (const name of required) {
    if (!existsSync(join(directory, name))) {
      throw new Error('普通交付包缺少文件：' + name)
    }
  }
}

/** 生成包含程序和运行环境的独立完整安装 ZIP。
 * @param options 形式、输出目录、源码位置和平台范围。
 * @param dependencies 测试可替换昂贵编译与运行环境准备，默认使用实际实现。
 */
export async function packStandalone(options = {}, dependencies = {}) {
  const flavor = options.flavor || 'release'

  if (flavor !== 'release') {
    throw new Error('源码打包已移除，仅支持 release 正式包')
  }

  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('普通交付包需要 Node.js 24 或更新版本')
  }
  const release = await import('./pack-release.mjs')
  const output = resolve(options.output || (await release.desktopDirectory()))
  const root = options.root || projectRoot
  const staging = mkdtempSync(join(tmpdir(), 'coder-standalone-'))
  const directory = join(staging, 'CodeR')
  const stamp = new Date().toISOString().replace(new RegExp('[^0-9]', 'g'), '')
  const file = join(output, 'CodeR-' + flavor + '-standalone-' + stamp + '.zip')
  const progress = options.onProgress || consolePackageProgress()
  let descriptor

  try {
    mkdirSync(output, { recursive: true })

    progress('正在准备压缩混淆交付包…')
    const prepare =
      dependencies.prepareRelease ||
      (await import('./prepare-release.mjs')).prepareRelease

    await prepare(directory, {
      root,
      privateDirectory: options.privateDirectory,
      runtimeDirectory: false,
    })

    finalizeStandalone(directory)

    progress('正在准备 Windows/macOS/Linux Node 与 npm 运行环境…')

    await (dependencies.addRuntimes || release.addReleaseRuntimes)(
      directory,
      staging,
      Boolean(options.windowsOnly),
    )
    const targets = options.windowsOnly
      ? ['win32-x64']
      : ['win32-x64', 'darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']

    for (const target of targets) {
      await (dependencies.bundleDependencies || bundleRuntimeDependencies)(
        directory,
        target,
      )
    }

    await (dependencies.bundleCodex || bundleCodex)(directory, targets)

    // 先独占创建输出文件，失败只清理本次拥有的 ZIP，避免覆盖并发打包结果。
    descriptor = openSync(file, 'wx')

    progress('正在压缩 ZIP…')
    const summary = await (dependencies.writeZip || release.writeReleaseZip)(
      directory,
      file,
      { fd: descriptor, onProgress: progress },
    )

    progress('普通交付包已生成：' + file)

    return { ...summary, file, flavor }
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor)
      } catch (closeError) {
        if (closeError.code !== 'EBADF') {
          throw closeError
        }
      }

      rmSync(file, { force: true })
    }

    throw error
  } finally {
    if (
      dirname(staging) === tmpdir() &&
      basename(staging).startsWith('coder-standalone-') &&
      resolve(directory).startsWith(resolve(staging) + sep)
    ) {
      rmSync(staging, { recursive: true, force: true })
    }
  }
}

/** 校验独立交付包的形式、输出目录和平台参数。
 * @param args 命令行参数。
 */
export function parseStandaloneOptions(args) {
  const options = {}

  for (let index = 0; index < args.length; index++) {
    const name = args[index]

    if (name === '--windows-only') {
      options.windowsOnly = true
    } else if (['--flavor', '--output', '--output-directory'].includes(name)) {
      const value = args[++index]

      if (!value || value.startsWith('-')) {
        throw new Error('缺少参数值：' + name)
      }

      options[name === '--flavor' ? 'flavor' : 'output'] = value
    } else {
      throw new Error('普通交付包不支持参数：' + name)
    }
  }

  if (options.flavor && options.flavor !== 'release') {
    throw new Error('源码打包已移除，仅支持 release 正式包')
  }

  return options
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2)

  if (args.includes('--help')) {
    console.log('独立交付包：[--output-directory 路径] [--windows-only]。')
  } else {
    try {
      const options = parseStandaloneOptions(args)

      await packStandalone(options)
    } catch (error) {
      console.error(error.message)

      process.exitCode = 1
    }
  }
}
