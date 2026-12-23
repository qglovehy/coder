import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { projectRoot, privateConfigDirectory } from '../config/local.mjs'
import { bundleNodeRuntime } from './prepare-delivery.mjs'
import {
  nativePayloadScript,
  prepareX64InstallerTemplate,
} from './windows-x64-installer-template.mjs'
import { bundleWindowsBootstrap } from './windows-bootstrap.mjs'
import { ownPackageStaging } from './storage-maintenance.mjs'

const execute = promisify(execFile)

/** Locate the locally installed NSIS compiler with native x64 support.
 * @param root Project directory with the default local toolkit location.
 */
export function windowsInstallerCompiler(root = projectRoot) {
  const toolkit = resolve(
    process.env.CODER_NSIS_HOME || join(root, 'nsis-diy-package/NSIS'),
  )

  return join(toolkit, 'makensis.exe')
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
 * @param options Output directory, optional prepared payload and installer architecture.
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
  const compiler = windowsInstallerCompiler(root)

  if (!existsSync(compiler)) {
    throw new Error(
      '请安装支持原生 x64 的 NSIS 并设置 CODER_NSIS_HOME：' + compiler,
    )
  }

  const license = join(dirname(compiler), 'COPYING')

  if (!existsSync(license)) {
    throw new Error('NSIS 工具目录缺少 COPYING：' + license)
  }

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

  await bundleWindowsBootstrap(payload)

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
