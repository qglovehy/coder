import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { projectRoot } from '../config/local.mjs'
import { extractArchive } from './archive.mjs'
import {
  windowsDesktopBinary,
  windowsDesktopDirectory,
  windowsDesktopLibraries,
} from './windows-desktop.mjs'

const execute = promisify(execFile)
const sdk = {
  name: 'microsoft.web.webview2',
  version: '1.0.3537.50',
  checksum: '5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa',
}
const compiler = {
  name: 'microsoft.net.compilers.toolset',
  version: '4.14.0',
  checksum: '941a9cf3ea618d88d01a3dd6b1a45a06bcf07716a9f81ce4031caa3edd24a845',
}
const framework = {
  name: 'microsoft.netframework.referenceassemblies.net462',
  version: '1.0.3',
  checksum: 'ee692a845743500910855d4c330ca6e9ef87c16e16f740e4474d187185d66e21',
}

/** 读取通过 SHA-256 校验的缓存，缺失或损坏时交由下载流程处理。
 * @param file 缓存文件路径。
 * @param checksum 固定版本的 SHA-256。
 */
function readCachedArchive(file, checksum) {
  try {
    const archive = readFileSync(file)

    return createHash('sha256').update(archive).digest('hex') === checksum
      ? archive
      : undefined
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
}

/** 从官方地址获取固定版本的 NuGet 包，优先复用已校验的缓存。
 * @param dependency 依赖包名称、版本和 SHA-256。
 * @param options 缓存目录、下载函数和日志回调。
 */
async function cachedArchive(dependency, options) {
  const { name, version, checksum } = dependency
  const filename = name + '.' + version + '.nupkg'
  const file = join(options.cacheDirectory, filename)
  const cached = readCachedArchive(file, checksum)

  if (cached) {
    options.log('复用已校验的 Windows 桌面依赖：' + filename)

    return cached
  }

  const urls = [
    'https://api.nuget.org/v3-flatcontainer/' +
      name +
      '/' +
      version +
      '/' +
      filename,
    'https://globalcdn.nuget.org/packages/' + filename,
  ]
  const failures = []

  for (const url of urls) {
    const host = new URL(url).hostname
    let archive

    options.log('下载 Windows 桌面依赖：' + filename + '（' + host + '）')

    try {
      const response = await options.request(url, {
        signal: AbortSignal.timeout(45000),
      })

      if (!response.ok) {
        throw new Error('HTTP ' + response.status)
      }

      archive = Buffer.from(await response.arrayBuffer())

      if (createHash('sha256').update(archive).digest('hex') !== checksum) {
        throw new Error('SHA-256 校验失败')
      }
    } catch (error) {
      failures.push(
        host +
          ' ' +
          (error.name === 'TimeoutError' ? '下载超时' : error.message),
      )
      continue
    }

    mkdirSync(options.cacheDirectory, { recursive: true })
    const temporary = file + '.' + randomUUID() + '.next'

    try {
      writeFileSync(temporary, archive, { flag: 'wx' })

      renameSync(temporary, file)
    } catch (error) {
      if (!readCachedArchive(file, checksum)) {
        throw error
      }
    } finally {
      rmSync(temporary, { force: true })
    }

    return archive
  }

  throw new Error(
    '下载 Windows 桌面依赖失败：' +
      filename +
      '（' +
      failures.join('，') +
      '）',
  )
}

/** 将已校验的 NuGet 包解压到本次打包的临时目录。
 * @param directory 本次打包的临时目录。
 * @param dependency 依赖包名称、版本和 SHA-256。
 * @param options 缓存目录、下载函数和日志回调。
 */
async function unpackDependency(directory, dependency, options) {
  const archive = await cachedArchive(dependency, options)
  const output = join(directory, dependency.name)
  const file = output + '.zip'

  writeFileSync(file, archive)

  await extractArchive(file, output, {
    prefix: '',
    maxFiles: 1024,
    maxBytes: 128 * 1024 ** 2,
  })

  return output
}

/** 使用固定编译器和引用编译 Windows x64 窗口程序。
 * @param source 导出的源码目录。
 * @param output 临时可执行文件路径。
 * @param tools 已校验的编译器、框架和 WebView2 目录。
 */
async function compileDesktop(source, output, tools) {
  const scripts = join(source, 'scripts')
  const references = join(tools.framework, 'build/.NETFramework/v4.6.2')
  const windows = process.platform === 'win32'
  const command = windows
    ? join(tools.compiler, 'tasks/net472/csc.exe')
    : 'dotnet'
  const args = windows
    ? []
    : [join(tools.compiler, 'tasks/netcore/bincore/csc.dll')]
  const assemblies = [
    'mscorlib.dll',
    'System.dll',
    'System.Core.dll',
    'System.Drawing.dll',
    'System.Windows.Forms.dll',
    'Accessibility.dll',
  ]

  try {
    await execute(
      command,
      [
        ...args,
        '/nologo',
        '/noconfig',
        '/nostdlib+',
        '/target:winexe',
        '/platform:x64',
        '/optimize+',
        '/deterministic+',
        '/codepage:65001',
        '/pathmap:' + scripts + '=/_/',
        '/win32icon:' + join(scripts, 'assets/coder-logo.ico'),
        '/win32manifest:' + join(scripts, 'windows-desktop-host.manifest'),
        ...assemblies.map((name) => '/reference:' + join(references, name)),
        ...windowsDesktopLibraries
          .slice(0, 2)
          .map((name) => '/reference:' + join(tools.sdk, 'lib/net462', name)),
        '/out:' + output,
        join(scripts, 'windows-desktop-host.cs'),
      ],
      { windowsHide: true, timeout: 30000 },
    )
  } catch (error) {
    const runtime = windows
      ? '.NET Framework 4.7.2 或更新版本'
      : '.NET 9 或更新版本'
    const detail = (error.stdout || error.stderr || error.message).trim()

    throw new Error(
      '编译 Windows 桌面程序失败（需要 ' + runtime + '）：' + detail,
      {
        cause: error,
      },
    )
  }
}

/** 将已编译的 Windows 窗口及 WebView2 库和分发许可放入正式包。
 * @param destination 正式包目录。
 * @param source 导出的源码目录。
 * @param options 可指定缓存目录、NuGet 下载函数和日志回调。
 */
export async function bundleWindowsDesktop(destination, source, options = {}) {
  const settings = {
    cacheDirectory:
      options.cacheDirectory ?? join(projectRoot, '.cache/windows-desktop'),
    request: options.request ?? fetch,
    log: options.log ?? console.log,
  }
  const temporary = mkdtempSync(join(tmpdir(), 'coder-webview2-'))
  const output = join(temporary, 'CodeR.Desktop.exe')

  try {
    const tools = {
      sdk: await unpackDependency(temporary, sdk, settings),
      compiler: await unpackDependency(temporary, compiler, settings),
      framework: await unpackDependency(temporary, framework, settings),
    }

    await compileDesktop(source, output, tools)

    const target = join(destination, windowsDesktopDirectory)
    const notices = ['LICENSE.txt', 'NOTICE.txt']
    const [core, winForms, loader] = windowsDesktopLibraries

    mkdirSync(target, { recursive: true })

    copyFileSync(output, join(target, windowsDesktopBinary))

    copyFileSync(join(tools.sdk, 'lib/net462', core), join(target, core))

    copyFileSync(
      join(tools.sdk, 'lib/net462', winForms),
      join(target, winForms),
    )

    copyFileSync(
      join(tools.sdk, 'runtimes/win-x64/native', loader),
      join(target, loader),
    )

    for (const name of notices) {
      copyFileSync(join(tools.sdk, name), join(target, name))
    }

    const hash = createHash('sha256')
      .update(sdk.checksum)
      .update(readFileSync(output))

    writeFileSync(join(target, 'version.txt'), hash.digest('hex') + '\n')

    return [
      ...windowsDesktopLibraries,
      ...notices,
      windowsDesktopBinary,
      'version.txt',
    ].map((name) => windowsDesktopDirectory + '/' + name)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}
