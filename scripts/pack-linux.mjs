import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cachedNodeArchive } from './node-runtime-cache.mjs'
import { bundleCodex } from './bundle-codex.mjs'
import { bundleRuntimeDependencies } from './bundle-runtime-dependencies.mjs'
import { prepareRelease, verifyRelease } from './prepare-release.mjs'
import {
  desktopDirectory,
  releasePackageName,
  stageReleasePlatform,
  writeReleaseZip,
} from './pack-release.mjs'
import { consolePackageProgress } from './package-progress.mjs'

const execute = promisify(execFile)
const targets = {
  amd64: { target: 'linux-x64', system: 'linux' },
  arm64: { target: 'linux-arm64', system: 'linux-arm64' },
}

/** 一次编译、按架构交付原生 Linux 混淆安装包。
 * @param options 目标架构和输出目录，默认生成双架构并输出到桌面。
 * @param dependencies 测试可替换的编译、运行包缓存及依赖下载边界。
 */
export async function packLinux(options = {}, dependencies = {}) {
  const architectures = options.arch ? [options.arch] : Object.keys(targets)

  if (architectures.some((arch) => !Object.hasOwn(targets, arch))) {
    throw new Error('Linux 架构必须是 amd64 或 arm64')
  }

  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('Linux 打包需要 Node.js 24 或更新版本')
  }
  const output = resolve(options.outputDirectory || (await desktopDirectory()))
  const cache = dependencies.cachedNodeArchive || cachedNodeArchive
  const prepare = dependencies.prepareRelease || prepareRelease
  const addCodex = dependencies.bundleCodex || bundleCodex
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot, 'System32/tar.exe')
      : 'tar'
  const now = new Date()
  const buildId = randomUUID().slice(0, 8)
  const staging = mkdtempSync(join(tmpdir(), 'coder-native-linux-'))
  const source = join(staging, 'prepared')
  const files = []

  try {
    mkdirSync(output, { recursive: true })

    await prepare(source, {
      ...(options.root ? { root: options.root } : {}),
      runtimeDirectory: false,
      windowsDesktop: false,
    })

    for (const arch of architectures) {
      const { target, system } = targets[arch]
      const name = 'node-' + process.version + '-' + target
      const runtime = join(source, 'runtime/node-' + target)
      const archive = await cache(process.version, name + '.tar.gz', {
        offline: true,
      })

      mkdirSync(runtime, { recursive: true })

      await execute(tar, [
        '-xzf',
        archive,
        '-C',
        runtime,
        '--strip-components',
        '1',
        name + '/bin/node',
        name + '/LICENSE',
        name + '/lib/node_modules/npm',
      ])
      const destination = join(staging, arch)

      stageReleasePlatform(source, destination, system)

      await addCodex(destination, [target])

      await (dependencies.bundleDependencies || bundleRuntimeDependencies)(
        destination,
        target,
      )

      verifyRelease(destination)
      const file = join(
        output,
        releasePackageName(system, now).replace(
          '-Linux-',
          '-' + buildId + '-Linux-Native-',
        ),
      )
      const fd = openSync(file, 'wx')

      try {
        await writeReleaseZip(destination, file, {
          fd,
          onProgress: consolePackageProgress(),
        })
      } catch (error) {
        try {
          closeSync(fd)
        } catch (closeError) {
          if (closeError.code !== 'EBADF') {
            throw closeError
          }
        }

        rmSync(file, { force: true })

        throw error
      }

      files.push(file)

      console.log('已生成 Linux 原生安装包：' + file)
    }

    return files
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** 读取独立 Linux 打包命令的可选参数。
 * @param args 用户传给 npm 打包入口的参数。
 */
function parseOptions(args) {
  const keys = { '--arch': 'arch', '--output-directory': 'outputDirectory' }
  const options = {}

  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]
    const value = args[index + 1]

    if (!Object.hasOwn(keys, flag) || !value || value.startsWith('--')) {
      throw new Error(
        '用法：npm run pack:linux -- [--arch amd64|arm64] [--output-directory 路径]',
      )
    }

    options[keys[flag]] = value
  }

  return options
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await packLinux(parseOptions(process.argv.slice(2)))
  } catch (error) {
    console.error('Linux 打包失败：' + error.message)

    process.exitCode = 1
  }
}
