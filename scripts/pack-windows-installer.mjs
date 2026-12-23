import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { projectRoot, privateConfigDirectory } from '../config/local.mjs'
import { extractArchive } from './archive.mjs'
import { bundleNodeRuntime } from './prepare-delivery.mjs'
import {
  nativePayloadScript,
  prepareX64InstallerTemplate,
} from './windows-x64-installer-template.mjs'
import { bundleWindowsBootstrap } from './windows-bootstrap.mjs'
import { ownPackageStaging } from './storage-maintenance.mjs'

const execute = promisify(execFile)
const nsisArchive = join(
  projectRoot,
  'nsis-diy-package/nsis-3.13.7507.353-amd64.zip',
)
const nsisFiles = [
  'makensis.exe',
  'COPYING',
  'Include/MUI2.nsh',
  // NSIS loads the x86 Unicode stub before processing the script's Target directive.
  'Stubs/zlib-x86-unicode',
  'Stubs/zlib-amd64-unicode',
  'Stubs/uninst',
  'Plugins/amd64-unicode/nsDialogs.dll',
  'Plugins/amd64-unicode/nsExec.dll',
  'Plugins/amd64-unicode/System.dll',
]
let bundledCompiler

/** Use the configured or local NSIS, or unpack the compiler shipped with the project.
 * @param root Project directory with the default local toolkit location.
 */
export async function windowsInstallerCompiler(root = projectRoot) {
  const configured = process.env.CODER_NSIS_HOME
  const toolkit = resolve(configured || join(root, 'nsis-diy-package/NSIS'))
  const missing = nsisFiles.find((file) => !existsSync(join(toolkit, file)))

  if (!missing) {
    return join(toolkit, 'makensis.exe')
  }

  if (configured) {
    throw new Error(
      'CODER_NSIS_HOME 指向的 NSIS 缺少 ' +
        join(toolkit, missing) +
        '。请修正路径，或取消该变量以使用项目内置的 NSIS。',
    )
  }

  bundledCompiler ??= unpackWindowsInstallerCompiler().catch((error) => {
    bundledCompiler = undefined
    throw error
  })

  return bundledCompiler
}

/** Validate the bundled archive and extract it into this process's temporary directory. */
async function unpackWindowsInstallerCompiler() {
  const parent = resolve(tmpdir())
  const staging = mkdtempSync(join(parent, 'coder-nsis-'))
  const toolkit = join(staging, 'NSIS')

  /** Remove the temporary directory created by this process. */
  function cleanup() {
    if (dirname(resolve(staging)) === parent) {
      rmSync(staging, { recursive: true, force: true, maxRetries: 3 })
    }
  }

  try {
    const checksum = createHash('sha256')
      .update(readFileSync(nsisArchive))
      .digest('hex')

    if (
      checksum !==
      '5887c622d00786a5a73d2f0d0b0c8917f910ba4aa1c59da0286e8e8c934460b3'
    ) {
      throw new Error('内置 NSIS 的 SHA-256 校验失败')
    }

    await extractArchive(nsisArchive, toolkit, {
      prefix: 'NSIS/',
      maxBytes: 16 * 1024 * 1024,
      maxEntries: 1000,
    })
    const missing = nsisFiles.find((file) => !existsSync(join(toolkit, file)))

    if (missing) {
      throw new Error('内置 NSIS 缺少 ' + missing)
    }

    process.once('exit', cleanup)

    return join(toolkit, 'makensis.exe')
  } catch (error) {
    cleanup()
    throw new Error(
      '无法准备内置 NSIS，请检查项目文件后重试。' + error.message,
      { cause: error },
    )
  }
}

/** Read a PE machine identifier without executing an untrusted payload.
 * @param file Windows executable or DLL to inspect.
 */
export function windowsExecutableMachine(file) {
  const bytes = readFileSync(file)

  if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error('Invalid Windows executable: ' + file)
  }
  const offset = bytes.readUInt32LE(60)

  if (offset > bytes.length - 6 || bytes.readUInt32LE(offset) !== 0x4550) {
    throw new Error('Invalid PE header: ' + file)
  }

  return bytes.readUInt16LE(offset + 4)
}

/** Validate stable NSIS identifiers and prevent configuration from injecting NSIS commands.
 * @param value Product configuration supplied by coder.json.
 */
export function validateInstallerConfiguration(value) {
  for (const key of ['appId', 'directoryName']) {
    if (
      typeof value[key] !== 'string' ||
      !new RegExp('^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$').test(value[key]) ||
      value[key].includes('..')
    ) {
      throw new Error('Invalid installer configuration: ' + key)
    }
  }

  if (
    !new RegExp('^\\d{1,5}(?:\\.\\d{1,5}){3}$').test(value.version) ||
    value.version.split('.').some((part) => Number(part) > 65535)
  ) {
    throw new Error(
      'Installer version must contain four numbers between 0 and 65535',
    )
  }

  for (const key of ['name', 'publisher']) {
    if (
      typeof value[key] !== 'string' ||
      !value[key].trim() ||
      new RegExp('["$\\r\\n\\\\]').test(value[key])
    ) {
      throw new Error('Invalid installer configuration: ' + key)
    }
  }

  return value
}

/** 复制 Windows EXE 的交付目录，排除其他系统的运行包并收窄清单。
 * @param source 已准备的公共或 Windows 交付目录。
 * @param destination 本轮 EXE 使用的独立目录。
 */
export function copyWindowsInstallerPayload(source, destination) {
  const root = resolve(source)

  cpSync(root, destination, {
    recursive: true,
    dereference: false,
    filter: (path) =>
      !new RegExp(
        '^runtime\\/(?:git(?:\\/|$)|macos-bootstrap(?:\\/|$)|node-(?:darwin|linux)-|node\\/dependencies\\.(?:tar\\.gz|sha256)$|mihomo(?:\\/|$)|(?:claude|grok|gemini)(?:\\/|$)|windows-(?:clis(?:\\/|$)|bootstrap\\.json$|dependencies\\.zip$))',
      ).test(relative(root, path).replaceAll('\\', '/')),
  })

  const file = join(destination, 'release.json')

  if (existsSync(file)) {
    const release = JSON.parse(readFileSync(file, 'utf8'))

    delete release.macOffline

    writeFileSync(
      file,
      JSON.stringify({ ...release, platforms: ['win32-x64'] }) + '\n',
    )
  }
}

/** Package the release with the native x64 wizard.
 * @param options Output directory, optional prepared payload, architecture and Codex version.
 */
export async function packWindowsInstaller(options = {}) {
  if (process.platform !== 'win32') {
    throw new Error('Build the Windows installer on Windows')
  }
  const architecture = options.arch || 'x64'

  if (architecture !== 'x64') {
    throw new Error('Windows installer supports x64 only')
  }
  const root = options.root || projectRoot
  const toolkit = join(root, 'nsis-diy-package')
  const configuration = validateInstallerConfiguration(
    JSON.parse(readFileSync(join(toolkit, 'coder.json'), 'utf8')),
  )
  const compiler = await windowsInstallerCompiler(root)

  const license = join(dirname(compiler), 'COPYING')

  const staging = mkdtempSync(join(tmpdir(), 'coder-windows-installer-'))

  ownPackageStaging(staging)
  const payload = join(staging, 'CodeR')
  const output = resolve(
    options.output ||
      (await (await import('./pack-release.mjs')).desktopDirectory()),
  )
  const now = new Date()
  const stamp =
    new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai',
      dateStyle: 'short',
      timeStyle: 'medium',
    })
      .format(now)
      .replace(new RegExp('\\D', 'g'), '') +
    String(now.getMilliseconds()).padStart(3, '0')
  const filename = `CodeR-Setup-${architecture}-${configuration.version}-${stamp}.exe`

  mkdirSync(output, { recursive: true })

  mkdirSync(join(staging, 'Output'))

  mkdirSync(join(staging, 'tools'))

  console.log('正在准备 CodeR Windows 安装文件…')

  console.log('本次构建目录：' + staging)

  if (options.payload) {
    copyWindowsInstallerPayload(options.payload, payload)
  } else {
    const modulePathKey = Object.keys(process.env).find(
      (key) => key.toUpperCase() === 'PSMODULEPATH',
    )
    const modulePath = modulePathKey && process.env[modulePathKey]

    if (modulePathKey) {
      delete process.env[modulePathKey]
    }

    try {
      const { prepareRelease } = await import('./prepare-release.mjs')

      await prepareRelease(payload, { root, runtimeDirectory: false })
    } finally {
      if (modulePathKey) {
        process.env[modulePathKey] = modulePath
      }
    }
  }

  if (!existsSync(join(payload, 'runtime/node/node.exe'))) {
    bundleNodeRuntime(join(payload, 'runtime/node'), dirname(process.execPath))
  }

  if (
    windowsExecutableMachine(join(payload, 'runtime/node/node.exe')) !== 0x8664
  ) {
    throw new Error('Windows payload requires an x64 Node.js runtime')
  }

  const nsisNotices = join(payload, 'third-party/nsis')

  mkdirSync(nsisNotices, { recursive: true })

  cpSync(license, join(nsisNotices, 'COPYING'))

  for (const name of [
    'windows-native-installer.ps1',
    'windows-native-uninstall.mjs',
    'uninstall-windows.ps1',
  ]) {
    if (!existsSync(join(payload, 'scripts', name))) {
      cpSync(join(root, 'scripts', name), join(payload, 'scripts', name))
    }
  }

  const registrationFile = join(payload, 'windows-installer.json')

  if (existsSync(registrationFile)) {
    unlinkSync(registrationFile)
  }

  await bundleWindowsBootstrap(payload, { codexVersion: options.codexVersion })

  writeFileSync(
    registrationFile,
    JSON.stringify(
      {
        appId: configuration.appId,
        version: configuration.version,
        locationKey: 'InstallLocation',
      },
      null,
      2,
    ) + '\n',
  )

  cpSync(
    join(root, 'scripts/windows-native-installer.ps1'),
    join(staging, 'tools/windows-native-installer.ps1'),
  )

  const { project } = prepareX64InstallerTemplate(staging, configuration, root)

  console.log('正在准备 Windows 原生安装清单…')

  writeFileSync(
    join(staging, 'SetupScripts/app.nsh'),
    nativePayloadScript(payload, {
      allowExistingNode: false,
    }),
  )

  console.log('正在编译 NSIS 安装包…')
  const compiled = await execute(
    compiler,
    [
      '/INPUTCHARSET',
      'UTF8',
      '/DINSTALL_OUTPUT_NAME=' + filename,
      join(project, 'soft_setup.nsi'),
    ],
    { windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
  )

  writeFileSync(
    join(staging, 'nsis-build.log'),
    compiled.stdout + compiled.stderr,
  )
  const built = join(staging, 'Output', filename)
  const target = join(output, filename)

  if (windowsExecutableMachine(built) !== 0x8664) {
    throw new Error('Compiled installer architecture does not match x64')
  }

  cpSync(built, target, { errorOnExist: true, force: false })
  const digest = createHash('sha256').update(readFileSync(target)).digest('hex')
  const result = {
    file: target,
    sha256: digest,
    staging,
    appId: configuration.appId,
    version: configuration.version,
    signed: false,
    architecture,
    interface: 'native',
  }

  const reportDirectory = join(
    privateConfigDirectory(),
    'package-state/artifacts',
  )

  mkdirSync(reportDirectory, { recursive: true })

  writeFileSync(
    join(reportDirectory, filename + '.installer.json'),
    JSON.stringify(result, null, 2) + '\n',
  )

  console.log('安装包已生成：' + target)

  console.log('构建日志与可测试文件：' + staging)

  return result
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const options = {}

  for (let index = 2; index < process.argv.length; index++) {
    const option = process.argv[index]

    if (
      !['--output', '--payload', '--arch'].includes(option) ||
      !process.argv[index + 1] ||
      process.argv[index + 1].startsWith('--')
    ) {
      throw new Error(
        'Usage: node scripts/pack-windows-installer.mjs [--output directory] [--payload prepared-release] [--arch x64]',
      )
    }

    options[option.slice(2)] = process.argv[++index]
  }

  try {
    await packWindowsInstaller(options)
  } catch (error) {
    console.error('Windows 安装包生成失败：' + error.message)

    process.exitCode = 1
  }
}
