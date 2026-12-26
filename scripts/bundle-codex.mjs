import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  cpSync,
  rmSync,
  readdirSync,
  renameSync,
} from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { findProgram } from './first-start-config.mjs'
import { linuxNpmPath } from './platform-runtime.mjs'
import { projectRoot } from '../config/local.mjs'
import { cacheCodexBundle } from './codex-bundle-cache.mjs'

/** 从官方仓库读取对应版本的许可证或声明。原始文件地址不可用时尝试 GitHub API。
 * @param request 文件下载器。
 * @param tag Codex 官方发布标签。
 * @param name 官方文件名。
 */
async function downloadNotice(request, tag, name) {
  const urls = [
    'https://raw.githubusercontent.com/openai/codex/' + tag + '/' + name,
    'https://api.github.com/repos/openai/codex/contents/' +
      name +
      '?ref=' +
      tag,
  ]
  const errors = []

  for (const url of urls) {
    try {
      const response = await request(url, {
        signal: AbortSignal.timeout(30000),
        redirect: 'error',
        headers: { Accept: 'application/vnd.github.raw+json' },
      })

      if (!response.ok) {
        throw new Error('HTTP ' + response.status)
      }

      const content = await response.text()

      if (!content.trim()) {
        throw new Error('官方文件内容为空')
      }

      return { content, url }
    } catch (error) {
      errors.push(error)
    }
  }

  throw new AggregateError(
    errors,
    '无法下载 Codex ' + tag + ' 官方声明：' + name,
  )
}

/** 下载目标平台的官方 Codex，跨平台打包时不执行目标程序。
 * @param destination 对应系统的独立交付目录。
 * @param targets 需要内置的 platform-arch 列表。
 * @param options 可替换的 npm 执行器、声明下载器、固定版本及本地缓存目录。
 */
export async function bundleCodex(destination, targets, options = {}) {
  for (const target of targets) {
    if (!new RegExp('^(win32|darwin|linux)-(x64|arm64)$').test(target)) {
      throw new Error('Codex 目标平台无效')
    }
  }

  const execute = options.execute || promisify(execFile)
  const npm = () => process.env.npm_execpath || linuxNpmPath()
  const cacheDirectory =
    options.cacheDirectory || join(projectRoot, '.cache/codex-packages')
  const settings = {
    windowsHide: true,
    timeout: 600000,
    maxBuffer: 8 * 1024 * 1024,
  }
  const registry = '--registry=https://registry.npmjs.org'

  mkdirSync(join(destination, 'runtime'), { recursive: true })
  const version =
    options.version ||
    JSON.parse(
      (
        await execute(
          process.execPath,
          [
            npm(),
            'view',
            '@openai/codex@latest',
            'version',
            '--json',
            registry,
          ],
          settings,
        )
      ).stdout,
    )

  if (
    typeof version !== 'string' ||
    !new RegExp('^\\d+\\.\\d+\\.\\d+$').test(version)
  ) {
    throw new Error('Codex ??????')
  }

  const { sources, ...result } = await bundleVersion(targets, version, {
    execute,
    request: options.request || fetch,
    npm,
    settings,
    registry,
    cacheDirectory,
  })

  for (const [target, directory] of sources) {
    for (const folder of [
      'runtime/codex-' + target,
      'third-party/codex/' + target,
    ]) {
      cpSync(join(directory, folder), join(destination, folder), {
        recursive: true,
      })
    }
  }

  writeFileSync(
    join(destination, 'runtime/codex.json'),
    JSON.stringify(result) + '\n',
  )

  return result
}

/** 为同一个版本准备所有平台，任何平台失败时不修改交付目录。
 * @param targets 已校验的目标平台。
 * @param version 官方稳定版本号。
 * @param options npm、缓存及下载参数。
 */
async function bundleVersion(targets, version, options) {
  const binaries = {}
  const sources = new Map()
  const upstreamNotices = new Map()

  for (const target of targets) {
    const cached = await cacheCodexBundle(
      options.cacheDirectory,
      version + '-' + target,
      (directory) =>
        prepareTarget(directory, target, version, options, upstreamNotices),
    )

    sources.set(target, cached.directory)

    binaries[target] = cached.binary
  }

  return { version, binaries, sources }
}

/** 从官方来源准备一个平台的程序文件与许可证。
 * @param destination 待写入的缓存暂存目录。
 * @param target 目标平台和架构。
 * @param version 官方稳定版本号。
 * @param options npm、执行器及下载参数。
 * @param upstreamNotices 同版本已取得的许可证和声明。
 */
async function prepareTarget(
  destination,
  target,
  version,
  options,
  upstreamNotices,
) {
  const { execute, request, npm, settings, registry } = options
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot, 'System32/tar.exe')
      : '/usr/bin/tar'
  const tag = 'rust-v' + version
  const runtime = join(destination, 'runtime')

  mkdirSync(runtime, { recursive: true })
  const output = join(runtime, 'codex-' + target)
  const staging = mkdtempSync(output + '.npm-')
  const targetVersion = version + '-' + target

  try {
    // 直接下载目标平台的官方 tarball，避免可选依赖解析跳过平台包。
    await execute(
      process.execPath,
      [
        npm(),
        'pack',
        '@openai/codex@' + targetVersion,
        '--pack-destination',
        staging,
        '--ignore-scripts',
        '--prefer-offline',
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

    // 每个版本只读取一份官方声明，所有目标平台共用。
    for (const name of ['LICENSE', 'NOTICE']) {
      if (!upstreamNotices.has(name)) {
        upstreamNotices.set(name, await downloadNotice(request, tag, name))
      }
    }

    mkdirSync(legal, { recursive: true })

    for (const [name, { content }] of upstreamNotices) {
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
          repository: 'https://github.com/openai/codex/tree/' + tag,
          license: upstreamNotices.get('LICENSE').url,
          notice: upstreamNotices.get('NOTICE').url,
        },
        null,
        2,
      ) + '\n',
    )

    renameSync(vendor, output)

    return relative(
      destination,
      join(output, relative(vendor, binary)),
    ).replaceAll('\\', '/')
  } catch (cause) {
    throw new Error('内置目标平台 Codex 失败：' + targetVersion, { cause })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
