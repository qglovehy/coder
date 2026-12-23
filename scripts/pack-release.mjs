import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { parseArgs, promisify } from 'node:util'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  cpSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { finished } from 'node:stream/promises'
import archiver from 'archiver'
import { privateConfigDirectory } from '../config/local.mjs'
import {
  prepareRelease,
  releaseFiles,
  verifyRelease,
} from './prepare-release.mjs'
import { bundleNodeRuntime } from './prepare-delivery.mjs'
import { cachedNodeArchive } from './node-runtime-cache.mjs'
import { setDeliveryPermissions } from './finalize-delivery.mjs'
import { legacyMacRuntimePath } from './package-files.mjs'
import {
  zipProgressReporter,
  consolePackageProgress,
} from './package-progress.mjs'
import { bundleCodex } from './bundle-codex.mjs'
import { bundleRuntimeDependencies } from './bundle-runtime-dependencies.mjs'
import { checkDockerLinuxEngine, packDockerRelease } from './pack-docker.mjs'
import { windowsDesktopDirectory } from './windows-desktop.mjs'
import {
  packWindowsInstaller,
  windowsInstallerCompiler,
} from './pack-windows-installer.mjs'
import { ownPackageStaging } from './storage-maintenance.mjs'

const execute = promisify(execFile)
const tar =
  process.platform === 'win32'
    ? join(process.env.SystemRoot, 'System32/tar.exe')
    : '/usr/bin/tar'
const releaseSystems = [
  {
    id: 'windows',
    label: 'Windows',
    targets: ['win32-x64'],
  },
  {
    id: 'macos',
    label: 'macOS-arm64',
    targets: ['darwin-arm64'],
  },
  {
    id: 'macos-intel',
    label: 'macOS-x64',
    targets: ['darwin-x64'],
  },
  {
    id: 'linux',
    label: 'Linux-amd64',
    targets: ['linux-x64'],
    dockerArch: 'amd64',
  },
  {
    id: 'linux-arm64',
    label: 'Linux-arm64',
    targets: ['linux-arm64'],
    dockerArch: 'arm64',
  },
]

/** 按统一参数选择交付系统，避免各打包阶段使用不同的系统范围。
 * @param options 打包命令的系统开关。
 */
function selectedReleaseSystems(options) {
  if (
    options.macArch !== undefined &&
    !['arm64', 'x64'].includes(options.macArch)
  ) {
    throw new Error('macOS 架构必须是 arm64 或 x64')
  }

  if (
    options.dockerArch !== undefined &&
    !['amd64', 'arm64'].includes(options.dockerArch)
  ) {
    throw new Error('Docker 架构必须是 amd64 或 arm64')
  }

  const macSystem =
    options.macArch && (options.macArch === 'arm64' ? 'macos' : 'macos-intel')
  const selected = [
    options.windowsOnly && 'windows',
    (options.linuxOnly || options.dockerArch) &&
      (options.dockerArch === 'arm64' ? 'linux-arm64' : 'linux'),
    macSystem,
  ].filter(Boolean)

  if (selected.length > 1) {
    throw new Error('不能同时选择仅 Windows、仅 Linux 或仅 macOS')
  }

  if (options.skipLinux && (options.linuxOnly || options.dockerArch)) {
    throw new Error('不能同时跳过 Linux 和仅打包 Linux')
  }

  return selected.length
    ? [releaseSystem(selected[0])]
    : releaseSystems.filter(
        (system) =>
          !['macos-intel', 'linux-arm64'].includes(system.id) &&
          (!options.skipLinux || !system.dockerArch),
      )
}

/** 获取正式安装包的系统范围，拒绝无法识别的分包名称。
 * @param system Windows、macOS 或 Linux 分包标识。
 */
function releaseSystem(system) {
  const selected = releaseSystems.find((entry) => entry.id === system)

  if (!selected) {
    throw new Error('正式包系统无效：' + system)
  }

  return selected
}

/** Windows 默认使用 EXE，显式请求时仍可生成安装 ZIP。
 * @param system 当前系统分包配置。
 * @param options 全量打包开关。
 */
function releaseZipEnabled(system, options) {
  return (
    system.id !== 'windows' ||
    Boolean(options.windowsOnly || options.includeWindowsZip)
  )
}

/** Add a Windows installer beside the existing ZIP using the same protected release files.
 * @param directory Prepared release directory already written to the ZIP.
 * @param output Existing desktop or custom output directory.
 * @param options Codex version and optional platform and packer overrides.
 */
export async function packReleaseInstaller(directory, output, options = {}) {
  if ((options.platform || process.platform) !== 'win32') {
    return undefined
  }

  console.log('ZIP 准备完成，开始 Windows EXE：下载并内置 Codex CLI…')

  const pack = options.pack || packWindowsInstaller

  return pack({
    payload: directory,
    output,
    codexVersion: options.codexVersion,
  })
}

/** 生成可区分源码包的正式包文件名。
 * @param system Windows、macOS 或 Linux 分包标识。
 * @param now 打包时间。
 */
export function releasePackageName(system, now = new Date()) {
  const selected = releaseSystem(system)
  const stamp = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
    .format(now)
    .replace(new RegExp('\\D', 'g'), '')

  return 'CodeR-' + 'Release' + '-' + stamp + '-' + selected.label + '.zip'
}

/** 从一次编译的公共目录准备系统分包，保留对应平台的运行文件。
 * @param source 已准备全部目标运行环境的正式目录。
 * @param destination 尚不存在的系统分包目录。
 * @param system Windows、macOS 或 Linux 分包标识。
 * @param options Docker 模式跳过宿主 Node 检查及复制。
 */
export function stageReleasePlatform(
  source,
  destination,
  system,
  options = {},
) {
  const selected = releaseSystem(system)
  const windows = selected.id === 'windows'

  if (existsSync(destination)) {
    throw new Error('正式包分包目录已存在，未覆盖：' + destination)
  }

  for (const target of options.docker ? [] : selected.targets) {
    const [platform] = target.split('-')
    const node =
      platform === 'win32'
        ? 'runtime/node/node.exe'
        : 'runtime/node-' +
          target +
          (platform === 'linux' ? '/bin/node' : '/node')

    if (!existsSync(join(source, node))) {
      throw new Error('正式包缺少对应运行环境：' + target)
    }
  }

  cpSync(source, destination, {
    recursive: true,
    dereference: false,
    filter: (path) => {
      const name = relative(source, path).replaceAll('\\', '/')
      const node = new RegExp(
        '^runtime\\/node(?:-((?:darwin|linux)-(?:arm64|x64)))?(?:\\/|$)',
      ).exec(name)

      return (
        (!node ||
          (!options.docker &&
            selected.targets.includes(node[1] || 'win32-x64'))) &&
        !name.startsWith('runtime/frpc') &&
        (windows || name !== windowsDesktopDirectory) &&
        (!new RegExp('^scripts\\/desktop-pet(?:\\/|$)').test(name) ||
          !selected.dockerArch) &&
        !new RegExp('^runtime\\/(?:claude|grok|gemini)(?:\\/|$)').test(name) &&
        !legacyMacRuntimePath(name) &&
        !new RegExp('^runtime\\/mihomo(?:\\/|$)').test(name) &&
        !name.startsWith('runtime/git')
      )
    },
  })

  if (!windows && existsSync(join(source, windowsDesktopDirectory))) {
    const requiredFile = join(destination, 'scripts/delivery-files.json')
    const required = JSON.parse(readFileSync(requiredFile, 'utf8'))

    writeFileSync(
      requiredFile,
      JSON.stringify(
        required.filter(
          (name) => !name.startsWith(windowsDesktopDirectory + '/'),
        ),
        null,
        2,
      ),
    )
  }

  const releaseFile = join(destination, 'release.json')
  const release = JSON.parse(readFileSync(releaseFile, 'utf8'))

  delete release.macOffline

  writeFileSync(
    releaseFile,
    JSON.stringify({ ...release, platforms: selected.targets }) + '\n',
  )

  return selected
}

/** 读取平台桌面位置，兼容 Windows 重定向到 OneDrive 的桌面。 */
export async function desktopDirectory() {
  if (process.platform === 'win32') {
    const result = await execute(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath("Desktop")',
      ],
      { windowsHide: true },
    )

    return result.stdout.trim()
  }

  return join(homedir(), 'Desktop')
}

/** 准备各平台 Node/npm；不会执行其他平台的程序。
 * @param destination 正式运行目录。
 * @param staging 独立临时目录。
 * @param windowsOnly 是否只准备 Windows 运行环境。
 * @param options 运行环境范围、是否允许下载缺失运行包，以及可替换的官方缓存和解压操作。
 */
export async function addReleaseRuntimes(
  destination,
  staging,
  windowsOnly = false,
  options = {},
) {
  const version = options.version || process.version
  const run = options.execute || execute
  const cache = options.cachedArchive || cachedNodeArchive
  const archiveOptions = { offline: !options.prepareRuntimes }
  let windowsSource = options.windowsSource || dirname(process.execPath)

  if (options.includeWindows !== false) {
    if (
      !options.windowsSource &&
      (process.platform !== 'win32' || process.arch !== 'x64')
    ) {
      const name = 'node-' + version + '-win-x64'
      const archive = await cache(version, name + '.zip', archiveOptions)

      await run(tar, ['-xf', archive, '-C', staging], { windowsHide: true })

      windowsSource = join(staging, name)
    }

    bundleNodeRuntime(join(destination, 'runtime/node'), windowsSource)
  }

  if (!windowsOnly) {
    for (const architecture of options.dockerLinux ? [] : ['arm64', 'x64']) {
      const name = 'node-' + version + '-linux-' + architecture
      const archive = await cache(version, name + '.tar.gz', archiveOptions)
      const runtime = join(destination, 'runtime/node-linux-' + architecture)

      mkdirSync(join(runtime, 'bin'), { recursive: true })

      await run(tar, ['-xzf', archive, '-C', staging, name + '/bin/node'], {
        windowsHide: true,
      })

      cpSync(join(staging, name, 'bin/node'), join(runtime, 'bin/node'))

      cpSync(
        join(destination, 'runtime/node/node_modules'),
        join(runtime, 'lib/node_modules'),
        { recursive: true },
      )

      cpSync(
        join(destination, 'runtime/node/LICENSE'),
        join(runtime, 'LICENSE'),
      )
    }

    for (const target of options.macTargets || ['darwin-arm64', 'darwin-x64']) {
      const name = 'node-' + version + '-' + target
      const archive = await cache(version, name + '.tar.gz', archiveOptions)
      const runtime = join(destination, 'runtime/node-' + target)

      mkdirSync(runtime, { recursive: true })

      await run(
        tar,
        [
          '-xzf',
          archive,
          '-C',
          staging,
          name + '/bin/node',
          name + '/LICENSE',
          name + '/lib/node_modules/npm',
        ],
        { windowsHide: true },
      )

      cpSync(join(staging, name, 'bin/node'), join(runtime, 'node'))

      cpSync(
        join(staging, name, 'lib/node_modules/npm'),
        join(runtime, 'node_modules/npm'),
        {
          recursive: true,
        },
      )

      cpSync(join(staging, name, 'LICENSE'), join(runtime, 'LICENSE'))
    }
  }
}

/** 使用 archiver 写 ZIP，并验证文件总数与 macOS 可执行权限。
 * @param directory 正式包根目录。
 * @param file 尚不存在的 ZIP 绝对路径。
 * @param options 可选的压缩进度回调。
 */
export async function writeReleaseZip(directory, file, options = {}) {
  const files = releaseFiles(directory)
  const archive = archiver('zip', { zlib: { level: 9 } })
  const output = createWriteStream(file, {
    flags: 'wx',
    ...(options.fd !== undefined ? { fd: options.fd, autoClose: true } : {}),
  })
  const progress = zipProgressReporter(options.onProgress, files.length)

  archive.on('progress', ({ entries }) => {
    progress({ processed: entries.processed, written: archive.pointer() })
  })

  try {
    await new Promise((ready, reject) => {
      output.once('close', ready)

      output.once('error', reject)

      archive.once('error', reject)

      archive.on('warning', reject)

      archive.pipe(output)

      for (const path of files) {
        archive.file(path, {
          name:
            'CodeR/' + path.slice(directory.length + 1).replaceAll('\\', '/'),
        })
      }

      void archive.finalize().catch(reject)
    })
    const summary = setDeliveryPermissions(file)

    if (summary.files !== files.length) {
      throw new Error('正式包 ZIP 文件数量不一致')
    }

    return summary
  } catch (error) {
    archive.abort()

    output.destroy()

    await finished(output).catch(() => {})

    throw error
  }
}

/** 将已编译目录分别打成系统 ZIP，Windows EXE 复用对应系统目录。
 * @param directory 本轮已编译且包含全部目标运行环境的目录。
 * @param output ZIP 和 EXE 输出目录。
 * @param options 平台范围、统一时间及可替换的 EXE 打包边界。
 */
export async function packPreparedRelease(directory, output, options = {}) {
  const systems = selectedReleaseSystems(options)
  const now = options.now || new Date()
  const parent = dirname(resolve(directory))
  const staging = join(parent, 'platforms-' + randomUUID())
  const packages = []

  for (const system of systems) {
    if (system.dockerArch || !releaseZipEnabled(system, options)) {
      continue
    }
    const file = join(output, releasePackageName(system.id, now))

    if (existsSync(file)) {
      throw new Error('正式发布包已存在，未覆盖：' + file)
    }
  }

  mkdirSync(output, { recursive: true })

  try {
    for (const system of systems) {
      const destination = join(staging, system.id, 'CodeR')

      console.log(
        '准备 ' +
          system.label +
          (system.dockerArch
            ? ' Docker 部署文件…'
            : releaseZipEnabled(system, options)
              ? ' 独立安装 ZIP…'
              : ' EXE 安装文件…'),
      )

      stageReleasePlatform(directory, destination, system.id, {
        docker: Boolean(system.dockerArch),
      })

      if (
        system.id !== 'windows' ||
        options.includeWindowsZip ||
        options.windowsOnly
      ) {
        await (options.bundleCodex || bundleCodex)(
          destination,
          system.targets,
          {
            version: options.codexVersion,
          },
        )
      }

      const [target] = system.targets

      if (!system.dockerArch && releaseZipEnabled(system, options)) {
        await (options.bundleDependencies || bundleRuntimeDependencies)(
          destination,
          target,
        )
      }

      verifyRelease(destination)

      if (!releaseZipEnabled(system, options)) {
        continue
      }

      if (system.dockerArch) {
        const docker = await (options.packDocker || packDockerRelease)(
          destination,
          output,
          {
            staging: join(staging, 'docker'),
            architectures: [system.dockerArch],
            root: options.root,
            now,
          },
        )

        packages.push({ system: system.id, ...docker })
      } else {
        const file = join(output, releasePackageName(system.id, now))
        const summary = await writeReleaseZip(destination, file, {
          onProgress: consolePackageProgress(),
        })

        packages.push({ ...summary, system: system.id, file })

        console.log('已生成：' + file)
      }
    }
    const installer =
      systems.some((system) => system.id === 'windows') &&
      (await (options.packInstaller || packReleaseInstaller)(
        join(staging, 'windows/CodeR'),
        output,
        { codexVersion: options.codexVersion },
      ))

    return { packages, ...(installer ? { installer } : {}) }
  } finally {
    if (dirname(resolve(staging)) === parent) {
      rmSync(staging, { recursive: true, force: true })
    }
  }
}

/** 一次构建压缩混淆程序，按 Windows、macOS、Linux 分别交付完整 ZIP。
 * @param options 输出目录和平台范围。
 */
export async function packRelease(options = {}) {
  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('正式发布需要 Node.js 24 或更新版本，请更新运行环境后重试')
  }
  const output = resolve(options.outputDirectory || (await desktopDirectory()))
  const parent = join(privateConfigDirectory(), 'package-staging')
  const staging = join(parent, 'release-' + randomUUID())
  const destination = join(staging, 'CodeR')
  const now = new Date()
  const systems = selectedReleaseSystems(options)
  const includeWindows = systems.some((system) => system.id === 'windows')
  const macTargets = systems.flatMap((system) =>
    system.targets.filter((target) => target.startsWith('darwin-')),
  )
  const runtimeStaging = join(staging, 'runtime-files')
  const needsRuntimes = includeWindows || macTargets.length > 0

  if (includeWindows && process.platform === 'win32') {
    await windowsInstallerCompiler()
  }

  if (systems.some((system) => system.dockerArch)) {
    await checkDockerLinuxEngine()
  }

  for (const system of systems) {
    if (system.dockerArch || !releaseZipEnabled(system, options)) {
      continue
    }
    const file = join(output, releasePackageName(system.id, now))

    if (existsSync(file)) {
      throw new Error('正式发布包已存在，未覆盖：' + file)
    }
  }

  ownPackageStaging(staging)

  try {
    console.log('1/4 准备各平台 Node/npm')

    if (needsRuntimes) {
      await addReleaseRuntimes(runtimeStaging, staging, options.windowsOnly, {
        dockerLinux: true,
        includeWindows,
        macTargets,
        prepareRuntimes: options.prepareRuntimes,
      })
    }

    mkdirSync(output, { recursive: true })

    console.log('2/4 编译、压缩与混淆自有程序')

    await prepareRelease(destination, {
      runtimeDirectory: false,
      windowsDesktop: includeWindows,
    })

    if (needsRuntimes) {
      renameSync(join(runtimeStaging, 'runtime'), join(destination, 'runtime'))
    }

    console.log('3/4 校验无源码运行目录')

    verifyRelease(destination)

    console.log(
      options.windowsOnly
        ? '4/4 生成 Windows 安装 ZIP 和 EXE'
        : '4/4 生成 ' +
            systems.map((system) => system.label).join('、') +
            ' 安装包',
    )

    return await packPreparedRelease(destination, output, {
      windowsOnly: options.windowsOnly,
      linuxOnly: options.linuxOnly,
      skipLinux: options.skipLinux,
      macArch: options.macArch,
      dockerArch: options.dockerArch,
      includeWindowsZip: options.includeWindowsZip,
      codexVersion: options.codexVersion,
      now,
    })
  } finally {
    const checked = resolve(staging)

    if (
      checked.startsWith(resolve(parent) + sep) &&
      dirname(checked) === resolve(parent)
    ) {
      rmSync(checked, { recursive: true, force: true })
    }
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2).map((value) => {
    if (value === '-WindowsOnly') {
      return '--windows-only'
    }

    if (value === '-OutputDirectory') {
      return '--output-directory'
    }

    return value
  })
  const { values } = parseArgs({
    args,
    options: {
      'mac-arch': { type: 'string' },
      'docker-arch': { type: 'string' },
      'output-directory': { type: 'string' },
      'windows-only': { type: 'boolean' },
      'include-windows-zip': { type: 'boolean' },
      'linux-only': { type: 'boolean' },
      'skip-linux': { type: 'boolean' },
      'prepare-runtimes': { type: 'boolean' },
      'codex-version': { type: 'string' },
    },
  })
  const macArch = values['mac-arch']
  const dockerArch = values['docker-arch']
  const outputDirectory = values['output-directory']
  const codexVersion = values['codex-version']

  if (
    codexVersion !== undefined &&
    !new RegExp('^\\d+\\.\\d+\\.\\d+$').test(codexVersion)
  ) {
    throw new Error('Codex CLI 版本必须是正式版本号，例如 0.179.0')
  }

  if (macArch !== undefined && macArch !== 'arm64' && macArch !== 'x64') {
    throw new Error('用法：--mac-arch arm64|x64')
  }

  if (
    dockerArch !== undefined &&
    dockerArch !== 'amd64' &&
    dockerArch !== 'arm64'
  ) {
    throw new Error('用法：--docker-arch amd64|arm64')
  }

  if (outputDirectory === '' || outputDirectory?.startsWith('-')) {
    throw new Error('缺少输出目录')
  }

  await packRelease({
    outputDirectory,
    windowsOnly: values['windows-only'],
    includeWindowsZip: values['include-windows-zip'],
    linuxOnly: values['linux-only'],
    skipLinux: values['skip-linux'],
    prepareRuntimes: values['prepare-runtimes'],
    codexVersion,
    macArch,
    dockerArch,
  })
}
