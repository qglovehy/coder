import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { projectRoot } from '../config/local.mjs'

const version = 'v1.19.34'
const assets = {
  amd64: {
    name: 'amd64-compatible',
    sha256: '2763f5b414527f7baf6dc57e3f82f3ab561eedf34bfd7c2f2cde1f7e592efe06',
  },
  arm64: {
    name: 'arm64',
    sha256: 'daaf78a6240a282cdfd75bcbf98fe321f6bd52765cc29e79f344191198f0b50f',
  },
}
const desktopAssets = {
  'win32-x64': {
    name: 'windows-amd64-compatible',
    extension: 'zip',
    entry: 'mihomo-windows-amd64-compatible.exe',
    sha256: 'cd6738d4648cc1a5f48049a1343b697ab510889d648f045c5c780fc1ab443a79',
  },
  'darwin-arm64': {
    name: 'darwin-arm64',
    extension: 'gz',
    sha256: '1a7a20eca63fbbaec90137717465bfde488d0db2a3a79b8fadebf9b2545b6e4c',
  },
  'darwin-x64': {
    name: 'darwin-amd64-compatible',
    extension: 'gz',
    sha256: '703bceaa494732fa456f47e6ac2f06bf0bc5593d4c927d5f61e10f1a31039c37',
  },
}

/** 下载并校验固定版本的官方 Mihomo 归档。
 * @param cacheName 缓存中的平台文件名。
 * @param asset 上游归档文件名和预期 SHA-256。
 * @param options 官方下载执行器和可替换缓存位置。
 */
async function mihomoArchive(cacheName, asset, options) {
  const directory = options.cache || join(projectRoot, '.cache/mihomo', version)
  const archive = join(directory, cacheName)
  const execute = options.execute || promisify(execFile)

  mkdirSync(directory, { recursive: true })

  if (!existsSync(archive)) {
    const temporary = archive + '.' + randomUUID() + '.download'

    try {
      await execute(
        process.platform === 'win32' ? 'curl.exe' : 'curl',
        [
          '--fail',
          '--location',
          '--retry',
          '3',
          'https://github.com/MetaCubeX/mihomo/releases/download/' +
            version +
            '/mihomo-' +
            asset.name +
            '-' +
            version +
            '.' +
            asset.extension,
          '--output',
          temporary,
        ],
        { timeout: 300000, maxBuffer: 1024 * 1024, windowsHide: true },
      )

      if (
        createHash('sha256').update(readFileSync(temporary)).digest('hex') !==
        asset.sha256
      ) {
        throw new Error('Mihomo 官方程序校验失败')
      }

      renameSync(temporary, archive)
    } finally {
      rmSync(temporary, { force: true })
    }
  }
  const compressed = readFileSync(archive)

  if (createHash('sha256').update(compressed).digest('hex') !== asset.sha256) {
    rmSync(archive)

    throw new Error('Mihomo 官方程序校验失败')
  }

  return { archive, compressed }
}

/** 把对应架构的官方 Mihomo 放入 Docker 构建上下文。
 * @param context 本次构建独占目录。
 * @param architecture amd64 或 arm64。
 * @param options 官方下载执行器和可替换缓存位置。
 */
export async function bundleMihomo(context, architecture, options = {}) {
  const asset = assets[architecture]

  if (!asset) {
    throw new Error('不支持的 Mihomo 架构')
  }
  const { compressed } = await mihomoArchive(
    architecture + '.gz',
    {
      ...asset,
      name: 'linux-' + asset.name,
      extension: 'gz',
    },
    options,
  )

  mkdirSync(join(context, 'mihomo', architecture), { recursive: true })

  writeFileSync(
    join(context, 'mihomo', architecture, 'mihomo'),
    gunzipSync(compressed),
    { mode: 0o755 },
  )
}

/** 将对应架构的 Mihomo 和上游许可放入桌面安装目录。
 * @param payload 本次打包的安装目录。
 * @param target Windows x64 或 macOS ARM64 / x64。
 * @param options 官方下载执行器和可替换缓存位置。
 */
export async function bundleDesktopProxy(payload, target, options = {}) {
  const asset = desktopAssets[target]

  if (!asset) {
    throw new Error('不支持的桌面代理平台')
  }
  const { archive, compressed } = await mihomoArchive(
    target + '.' + asset.extension,
    asset,
    options,
  )
  const directory = join(payload, 'runtime/mihomo', target)

  mkdirSync(directory, { recursive: true })

  if (asset.entry) {
    const extraction = mkdtempSync(join(directory, 'extract-'))
    const execute = options.execute || promisify(execFile)

    try {
      await execute(
        process.platform === 'win32' ? 'tar.exe' : 'tar',
        ['-xf', archive, '-C', extraction, asset.entry],
        { timeout: 30000, windowsHide: true },
      )

      copyFileSync(join(extraction, asset.entry), join(directory, 'mihomo.exe'))
    } finally {
      rmSync(extraction, { recursive: true, force: true })
    }
  } else {
    writeFileSync(join(directory, 'mihomo'), gunzipSync(compressed), {
      mode: 0o755,
    })
  }

  copyFileSync(
    join(projectRoot, 'third-party/mihomo/LICENSE'),
    join(directory, 'LICENSE'),
  )

  writeFileSync(
    join(directory, 'SOURCE.txt'),
    'Mihomo ' +
      version +
      ' (GPL-3.0)\n' +
      'Source: https://github.com/MetaCubeX/mihomo/tree/' +
      version +
      '\n' +
      'Archive: https://github.com/MetaCubeX/mihomo/archive/refs/tags/' +
      version +
      '.tar.gz\n',
  )
}
