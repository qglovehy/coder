import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import archiver from 'archiver'
import { embeddingInstallAsset, inventoryFiles } from './package-files.mjs'
import { platformDependencyDirectory } from './platform-runtime.mjs'

const execute = promisify(execFile)

/** 下载锁定的目标平台运行依赖，归档前验证 esbuild 架构及共享协议结构。
 * @param directory 已混淆的交付目录，包含正式包的 npm 锁文件。
 * @param target 目标平台和 CPU 架构。
 * @param options 可替换的命令执行器。
 */
export async function bundleRuntimeDependencies(
  directory,
  target,
  options = {},
) {
  const [platform, arch] = target.split('-')
  const windows = platform === 'win32'

  if (
    !new RegExp('^(?:(?:darwin|linux)-(?:arm64|x64)|win32-x64)$').test(target)
  ) {
    throw new Error('运行依赖目标平台无效：' + target)
  }
  const run = options.execute || execute
  const npm = [
    process.env.npm_execpath,
    join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
  ].find((file) => file && existsSync(file))

  if (!npm) {
    throw new Error('未找到 npm，无法准备离线运行依赖')
  }
  const runtime = platformDependencyDirectory(directory, target)
  const staging = mkdtempSync(join(directory, '.coder-bundle-deps-'))
  const archive = join(runtime, 'dependencies.tar.gz')

  try {
    for (const name of [
      'package.json',
      'package-lock.json',
      'packages/protocol',
    ]) {
      cpSync(join(directory, name), join(staging, name), { recursive: true })
    }

    console.log('准备 ' + target + ' 离线运行依赖…')

    await run(
      process.execPath,
      [
        npm,
        'ci',
        '--omit=dev',
        '--os=' + platform,
        '--cpu=' + arch,
        '--libc=glibc',
        '--ignore-scripts',
        '--no-bin-links',
        '--no-install-links',
        '--no-audit',
        '--no-fund',
      ],
      {
        cwd: staging,
        timeout: 10 * 60 * 1000,
        windowsHide: true,
      },
    )
    const modules = join(staging, 'node_modules')
    const protocol = join(modules, '@coder/protocol')
    const executable = readFileSync(
      join(
        modules,
        '@esbuild',
        target,
        windows ? 'esbuild.exe' : 'bin/esbuild',
      ),
    )
    const cpu = arch === 'arm64' ? 183 : 62
    const valid = windows
      ? executable.toString('ascii', 0, 2) === 'MZ' &&
        executable.readUInt16LE(executable.readUInt32LE(60) + 4) === 0x8664
      : platform === 'linux'
        ? executable.subarray(0, 4).equals(Buffer.from([127, 69, 76, 70])) &&
          executable.readUInt16LE(18) === cpu
        : executable.readUInt32LE(4) ===
          (arch === 'arm64' ? 0x0100000c : 0x01000007)

    if (
      !valid ||
      !existsSync(join(modules, 'tsx/dist/loader.mjs')) ||
      !lstatSync(protocol).isSymbolicLink()
    ) {
      throw new Error('离线运行依赖不完整或架构错误：' + target)
    }

    // 共享协议应始终从实际安装目录加载，解包时按目标系统重建链接。
    rmSync(protocol, { force: true })

    const files = inventoryFiles(modules)

    if (files.some(embeddingInstallAsset)) {
      throw new Error('应用依赖归档包含可选向量推理运行库')
    }

    mkdirSync(runtime, { recursive: true })

    const tar = archiver('tar', { gzip: true })
    const output = createWriteStream(archive, { flags: 'wx' })

    await new Promise((ready, reject) => {
      output.once('close', ready)

      output.once('error', reject)

      tar.once('error', reject)

      tar.on('warning', reject)

      tar.pipe(output)

      for (const name of files) {
        const file = join(modules, name)

        tar.file(file, {
          name: 'node_modules/' + name,
          stats: lstatSync(file),
          date: new Date(0),
          mode: name === '@esbuild/' + target + '/bin/esbuild' ? 0o755 : 0o644,
        })
      }

      void tar.finalize().catch(reject)
    }).catch((error) => {
      tar.abort()

      output.destroy()

      throw error
    })
    const lockHash = createHash('sha256')
      .update(readFileSync(join(staging, 'package-lock.json')))
      .digest('hex')
    const archiveHash = createHash('sha256')
      .update(readFileSync(archive))
      .digest('hex')

    writeFileSync(
      join(runtime, 'dependencies.sha256'),
      lockHash + ' ' + archiveHash + '\n',
    )
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
