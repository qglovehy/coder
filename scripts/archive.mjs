import { createWriteStream, mkdirSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32 } from 'node:zlib'
import yauzl from 'yauzl'
import { safeName } from './package-files.mjs'
import {
  bundledCodexExecutable,
  bundledProxyExecutable,
} from './platform-runtime.mjs'

/** 安全解压 ZIP，只接受 CodeR 根目录中的普通文件，限制解压总量并拒绝大小写冲突。
 * @param archive 下载或本地选择的 ZIP。
 * @param directory 新建的隔离解压目录。
 * @param options 可收紧的总字节数与文件数限制。
 */
export async function extractArchive(archive, directory, options = {}) {
  const prefix = options.prefix ?? 'CodeR/'
  const names = new Set()
  let bytes = 0
  let entries = 0

  mkdirSync(directory, { recursive: false, mode: 0o700 })

  const zip = await new Promise((ready, reject) => {
    yauzl.open(
      archive,
      { lazyEntries: true, strictFileNames: true },
      (error, value) => (error ? reject(error) : ready(value)),
    )
  })

  await new Promise((ready, reject) => {
    /** 解压失败后关闭归档，保留错误供上层清理隔离目录。
     * @param error ZIP 或文件系统错误。
     */
    function fail(error) {
      zip.close()

      reject(error)
    }

    zip.once('error', fail)

    zip.once('end', ready)

    zip.on('entry', async (entry) => {
      try {
        const unixType = (entry.externalFileAttributes >>> 16) & 0o170000

        if (
          !entry.fileName.startsWith(prefix) ||
          (unixType && ![0o100000, 0o040000].includes(unixType)) ||
          entry.isEncrypted()
        ) {
          throw new Error('ZIP 含有非普通文件或不支持的路径')
        }

        if (++entries > (options.maxEntries ?? Infinity)) {
          throw new Error('ZIP 超过条目数量限制')
        }

        if (entry.fileName.endsWith('/')) {
          if (entry.fileName !== prefix) {
            safeName(entry.fileName.slice(prefix.length, -1))
          }

          zip.readEntry()

          return
        }
        const name = safeName(entry.fileName.slice(prefix.length))

        bytes += entry.uncompressedSize

        if (
          names.has(name.toLowerCase()) ||
          names.size >= (options.maxFiles ?? 60000) ||
          bytes > (options.maxBytes ?? 4 * 1024 ** 3)
        ) {
          throw new Error('ZIP 重复文件或超过解压限制')
        }

        names.add(name.toLowerCase())
        const file = join(directory, name)

        mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
        const input = await new Promise((done, failed) =>
          zip.openReadStream(entry, (error, stream) =>
            error ? failed(error) : done(stream),
          ),
        )

        const output = createWriteStream(file, { flags: 'wx', mode: 0o600 })

        if (options.privateFiles) {
          let checksum = 0
          const verify = new Transform({
            /** 处理当前归档数据块。
             * @param chunk 本次收到的归档字节。
             * @param _encoding 输入数据块的编码。
             * @param done 通知流处理完成或失败的回调。
             */
            transform(chunk, _encoding, done) {
              checksum = crc32(chunk, checksum)

              done(null, chunk)
            },
            /** 在归档流结束时完成校验。
             * @param done 通知流处理完成或失败的回调。
             */
            flush(done) {
              done(
                checksum === entry.crc32
                  ? undefined
                  : new Error('ZIP 文件校验失败'),
              )
            },
          })

          await pipeline(input, verify, output)

          zip.readEntry()

          return
        }

        await pipeline(input, output)

        chmodSync(
          file,
          name.endsWith('.command') ||
            name.endsWith('.sh') ||
            new RegExp(
              '^runtime\\/node-(?:darwin-(?:arm64|x64)\\/node|linux-(?:arm64|x64)\\/bin\\/node)$',
            ).test(name) ||
            new RegExp(
              '^runtime\\/grok\\/(?:darwin|linux)-(?:arm64|x64)\\/grok$',
            ).test(name) ||
            bundledCodexExecutable(name) ||
            bundledProxyExecutable(name)
            ? 0o755
            : 0o644,
        )

        zip.readEntry()
      } catch (error) {
        fail(error)
      }
    })

    zip.readEntry()
  })

  if (!entries) {
    throw new Error('ZIP 中没有可还原的目录')
  }

  return { files: names.size, bytes }
}
