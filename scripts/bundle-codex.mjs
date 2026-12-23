import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  cpSync,
  rmSync,
  readdirSync,
} from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { findProgram } from './first-start-config.mjs'
import { linuxNpmPath } from './platform-runtime.mjs'

/** 从同一官方发布标签读取声明，原始内容域名不可用时改用 GitHub API。
 * @param request 声明下载器。
 * @param tag Codex 的官方发布标签。
 * @param name 声明文件名。
 */
async function downloadNotice(request, tag, name) {
  const urls = [
    'https://raw.githubusercontent.com/openai/codex/' + tag + '/' + name,
    'https://api.github.com/repos/openai/codex/contents/' +
      name +
      '?ref=' +
      tag,
  ]
  const failures = []

  for (const url of urls) {
    try {
      const response = await request(url, {
        headers: { Accept: 'application/vnd.github.raw+json' },
        signal: AbortSignal.timeout(30000),
        redirect: 'error',
      })

      if (!response.ok) {
        throw new Error('HTTP ' + response.status)
      }
      const content = await response.text()

      if (!content.trim()) {
        throw new Error('声明内容为空')
      }

      return content
    } catch (error) {
      failures.push(error)
    }
  }

  throw new AggregateError(failures, '无法下载 Codex 官方声明：' + name)
}

/** 下载目标平台的官方 Codex，跨平台打包时不执行目标程序。
 * @param destination 对应系统的独立交付目录。
 * @param targets 需要内置的 platform-arch 列表。
 * @param options 可替换的 npm 执行器、声明下载器及固定版本。
 */
export async function bundleCodex(destination, targets, options = {}) {
  const execute = options.execute || promisify(execFile)
  const request = options.request || fetch
  const npm = process.env.npm_execpath || linuxNpmPath()
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot, 'System32/tar.exe')
      : '/usr/bin/tar'
  const settings = {
    windowsHide: true,
    timeout: 600000,
    maxBuffer: 8 * 1024 * 1024,
  }
  const registry = '--registry=https://registry.npmjs.org'
  const version =
    options.version ||
    JSON.parse(
      (
        await execute(
          process.execPath,
          [npm, 'view', '@openai/codex@latest', 'version', '--json', registry],
          settings,
        )
      ).stdout,
    )

  if (!new RegExp('^\\d+\\.\\d+\\.\\d+$').test(version)) {
    throw new Error('Codex 稳定版本无效')
  }
  const binaries = {}
  const tag = 'rust-v' + version
  const source = 'https://raw.githubusercontent.com/openai/codex/' + tag + '/'
  const upstreamNotices = new Map()
  const runtime = join(destination, 'runtime')

  mkdirSync(runtime, { recursive: true })

  for (const target of targets) {
    if (!new RegExp('^(win32|darwin|linux)-(x64|arm64)$').test(target)) {
      throw new Error('Codex 目标平台无效')
    }
    const output = join(runtime, 'codex-' + target)
    const staging = mkdtempSync(output + '.npm-')
    const targetVersion = version + '-' + target

    try {
      // 直接下载目标平台的官方 tarball，避免可选依赖解析跳过平台包。
      await execute(
        process.execPath,
        [
          npm,
          'pack',
          '@openai/codex@' + targetVersion,
          '--pack-destination',
          staging,
          '--ignore-scripts',
          registry,
          '--@openai:registry=https://registry.npmjs.org',
        ],
        settings,
      )

      await execute(
        tar,
        [
          '-xzf',
          join(staging, 'openai-codex-' + targetVersion + '.tgz'),
          '-C',
          staging,
          'package',
        ],
        settings,
      )
      const binary = findProgram(
        join(staging, 'package/vendor'),
        target.startsWith('win32-') ? 'codex.exe' : 'codex',
      )

      if (!binary) {
        throw new Error('包内找不到 Codex 可执行文件')
      }

      const vendor = dirname(dirname(binary))
      const legal = join(destination, 'third-party/codex', target)

      // 按实际版本读取官方声明；缺失或网络失败时阻止分发，不能用其他版本代替。
      for (const name of ['LICENSE', 'NOTICE']) {
        if (!upstreamNotices.has(name)) {
          upstreamNotices.set(name, await downloadNotice(request, tag, name))
        }
      }

      mkdirSync(legal, { recursive: true })

      for (const [name, content] of upstreamNotices) {
        writeFileSync(join(legal, name), content)
      }

      // 包根及 vendor 根声明单独存放，避免覆盖程序目录内同名的依赖声明。
      for (const folder of ['package', 'package/vendor']) {
        for (const entry of readdirSync(join(staging, folder), {
          withFileTypes: true,
        })) {
          if (
            new RegExp(
              '^(?:licen[cs]es?|notices?|copying|copyrights?|authors|third[-_ ]?party(?:[-_ ]?(?:notices?|licen[cs]es?))?)(?:[._ -].*)?$',
              'i',
            ).test(entry.name)
          ) {
            cpSync(
              join(staging, folder, entry.name),
              join(legal, folder, entry.name),
              { recursive: true },
            )
          }
        }
      }

      writeFileSync(
        join(legal, 'SOURCE.json'),
        JSON.stringify(
          {
            package: '@openai/codex@' + targetVersion,
            repository: 'https://github.com/openai/codex/tree/rust-v' + version,
            license: source + 'LICENSE',
            notice: source + 'NOTICE',
          },
          null,
          2,
        ) + '\n',
      )

      cpSync(vendor, output, { recursive: true })

      binaries[target] = relative(
        destination,
        join(output, relative(vendor, binary)),
      ).replaceAll('\\', '/')
    } catch (cause) {
      throw new Error('内置目标平台 Codex 失败：' + targetVersion, { cause })
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
  }

  writeFileSync(
    join(destination, 'runtime/codex.json'),
    JSON.stringify({ version, binaries }) + '\n',
  )

  return { version, binaries }
}
