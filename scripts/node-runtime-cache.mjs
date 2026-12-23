import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  copyFileSync,
  createWriteStream,
} from 'node:fs'
import { writeFile, rename } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { projectRoot, privateConfigDirectory } from '../config/local.mjs'

/** 获取经过官方 SHA256 校验的本地运行包，按 Node 版本缓存供两种打包方式共用。
 * @param version 固定 Node 版本号。
 * @param name 官方发行文件名。
 * @param options 可指定隔离缓存、旧缓存及测试下载器。
 */
export async function cachedNodeArchive(version, name, options = {}) {
  if (
    !new RegExp('^v\\d+\\.\\d+\\.\\d+$').test(version) ||
    !new RegExp(
      '^node-' +
        version.replaceAll('.', '\\.') +
        '-(?:(?:darwin|linux)-(?:arm64|x64)\\.tar\\.gz|win-x64\\.zip)$',
    ).test(name)
  ) {
    throw new Error('Node 运行包版本或文件名无效')
  }
  const directory = join(
    options.cacheDirectory || join(projectRoot, '.cache/node-packages'),
    version,
  )
  const legacy =
    options.legacyDirectory ??
    join(privateConfigDirectory(), 'tools/node-packages')
  const request = options.fetch || fetch
  const log = options.log || console.log
  const base = 'https://nodejs.org/dist/' + version + '/'
  const manifest = join(directory, 'SHASUMS256.txt')
  const file = join(directory, name)

  mkdirSync(directory, { recursive: true })
  let checksums = existsSync(manifest) ? readFileSync(manifest, 'utf8') : ''
  let expected = checksumEntry(checksums, name)

  if (!expected) {
    if (options.offline) {
      throw new Error(
        '本地缺少 Node 校验清单，请先运行 npm run setup:pack 准备运行包；打包过程不会下载。',
      )
    }

    log('读取 Node 官方校验清单…')
    const response = await request(base + 'SHASUMS256.txt', {
      signal: AbortSignal.timeout(60000),
    })

    if (!response.ok) {
      throw new Error('无法读取 Node 官方校验信息')
    }

    checksums = await response.text()

    expected = checksumEntry(checksums, name)

    if (!expected) {
      throw new Error('缺少 Node 官方 SHA256：' + name)
    }

    await saveAtomically(manifest, checksums)
  }

  if (archiveChecksum(file) === expected) {
    log('复用已校验运行包：' + name)

    return file
  }
  const old = legacy && join(legacy, name)

  if (old && archiveChecksum(old) === expected) {
    const temporary = file + '.' + randomUUID() + '.next'

    try {
      copyFileSync(old, temporary)

      if (archiveChecksum(temporary) !== expected) {
        throw new Error('旧 Node 缓存复制校验失败：' + name)
      }

      await rename(temporary, file)
    } finally {
      rmSync(temporary, { force: true })
    }

    log('复用已有运行包并缓存到项目：' + name)

    return file
  }

  if (options.offline) {
    throw new Error(
      '本地 Node 运行包缺失或校验失败：' +
        name +
        '。请先运行 npm run setup:pack；打包过程不会下载。',
    )
  }

  log('下载并校验 ' + name)

  await downloadArchive(
    base + name,
    file,
    expected,
    request,
    log,
    options.idleTimeoutMs,
  )

  return file
}

/** 流式下载到临时文件，实时报告进度，无数据超时或校验失败时清理半成品。
 * @param url 官方发行文件地址。
 * @param file 已确定的缓存文件位置。
 * @param expected 官方 SHA256。
 * @param request HTTP 下载器。
 * @param log 显示进度的回调。
 * @param idleTimeoutMs 连续无数据的超时毫秒数，测试可缩短。
 */
async function downloadArchive(
  url,
  file,
  expected,
  request,
  log,
  idleTimeoutMs = 30000,
) {
  const temporary = file + '.' + randomUUID() + '.next'
  const abort = new AbortController()
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(600000)])
  const hash = createHash('sha256')
  let received = 0
  let total = 0
  let idle
  const progress = setInterval(() => {
    const downloaded = (received / 1024 / 1024).toFixed(1) + ' MB'

    log(
      received
        ? '下载进度：' +
            downloaded +
            (total
              ? ' / ' +
                (total / 1024 / 1024).toFixed(1) +
                ' MB（' +
                Math.min(100, (received / total) * 100).toFixed(0) +
                '%）'
              : '')
        : '正在连接 Node 下载服务，等待数据…',
    )
  }, 3000)
  /** 每次收到数据后重新计算无数据超时，允许较慢但持续传输的网络。 */
  function resetIdleTimeout() {
    clearTimeout(idle)

    idle = setTimeout(
      () =>
        abort.abort(
          new Error(
            'Node 下载连续 ' +
              Math.round(idleTimeoutMs / 1000) +
              ' 秒未收到数据，请检查网络后重试。',
          ),
        ),
      idleTimeoutMs,
    )
  }

  try {
    resetIdleTimeout()
    const response = await request(url, { signal })

    if (!response.ok || !response.body) {
      throw new Error('Node 运行环境下载失败：' + response.status)
    }

    total = Number(response.headers.get('content-length')) || 0

    log(
      '开始下载' +
        (total ? '，共 ' + (total / 1024 / 1024).toFixed(1) + ' MB' : '') +
        '…',
    )

    await pipeline(
      Readable.fromWeb(response.body),
      new Transform({
        /** 边写入边计算校验值，并更新无数据超时。
         * @param chunk 当前收到的二进制数据。
         * @param _encoding 二进制数据无需转换编码。
         * @param callback 将原数据传递给文件写入流。
         */
        transform(chunk, _encoding, callback) {
          received += chunk.length

          hash.update(chunk)

          resetIdleTimeout()

          callback(null, chunk)
        },
      }),
      createWriteStream(temporary, { flags: 'wx' }),
      { signal },
    )

    if (hash.digest('hex') !== expected) {
      throw new Error('Node 下载校验失败：' + file)
    }

    await rename(temporary, file)

    log(
      '下载完成并通过 SHA256 校验（' +
        (received / 1024 / 1024).toFixed(1) +
        ' MB）',
    )
  } catch (error) {
    if (abort.signal.aborted) {
      throw abort.signal.reason
    }

    throw error
  } finally {
    clearTimeout(idle)

    clearInterval(progress)

    rmSync(temporary, { force: true })
  }
}

/** 按完整发行文件名读取有效校验值。
 * @param text 官方校验清单。
 * @param name 需要校验的发行文件。
 */
function checksumEntry(text, name) {
  const entry = text
    .split(new RegExp('\\r?\\n'))
    .map((line) => line.trim().split(new RegExp('\\s+')))
    .find((parts) => parts.length === 2 && parts[1] === name)

  return entry && new RegExp('^[a-f\\d]{64}$', 'i').test(entry[0])
    ? entry[0].toLowerCase()
    : undefined
}

/** 计算已有缓存的完整校验值，缺失时返回空值。
 * @param file 待复用缓存路径。
 */
function archiveChecksum(file) {
  return existsSync(file)
    ? createHash('sha256').update(readFileSync(file)).digest('hex')
    : undefined
}

/** 原子写入校验过的内容，异常时清理自己的临时文件。
 * @param file 缓存目标文件。
 * @param content 已校验的数据。
 */
async function saveAtomically(file, content) {
  const temporary = file + '.' + randomUUID() + '.next'

  try {
    await writeFile(temporary, content, { flag: 'wx' })

    await rename(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const progress = process.argv.includes('--progress-json')

  try {
    if (process.argv.includes('--prepare')) {
      const version = process.version
      const names = [
        'darwin-arm64.tar.gz',
        'darwin-x64.tar.gz',
        'linux-arm64.tar.gz',
        'linux-x64.tar.gz',
      ]

      if (process.platform !== 'win32' || process.arch !== 'x64') {
        names.push('win-x64.zip')
      }

      for (const suffix of names) {
        await cachedNodeArchive(version, 'node-' + version + '-' + suffix)
      }

      console.log('本地运行包已准备完成，之后打包将离线复用。')
    } else {
      const archive = await cachedNodeArchive(
        process.argv[2],
        process.argv[3],
        {
          offline: process.argv.includes('--offline'),
          log: progress
            ? (message) => console.log(JSON.stringify({ message }))
            : () => {},
        },
      )

      console.log(progress ? JSON.stringify({ archive }) : archive)
    }
  } catch (error) {
    console.log(
      progress ? JSON.stringify({ message: error.message }) : error.message,
    )

    process.exitCode = 1
  }
}
