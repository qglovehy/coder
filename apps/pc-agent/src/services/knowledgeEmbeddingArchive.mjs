import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import { embeddingModels } from './knowledgeEmbeddingFiles.mjs'
import { runtimePackages } from './embeddingRuntimePackages.mjs'

const runtimeBytesLimit = 200 * 1024 ** 2

/** Extract the model and verify the complete set of pinned runtime tarballs.
 * @param archive Uploaded offline ZIP.
 * @param destination Empty directory with an onnx subdirectory.
 * @param target Operating system and CPU architecture of the installing PC.
 */
export async function extractEmbeddingArchive(archive, destination, target) {
  const prefix = 'runtime/' + target + '/'
  const dependencies = new Map(
    runtimePackages(target).map(({ filename, integrity }) => [
      prefix + filename,
      integrity,
    ]),
  )
  const expectedEntries =
    dependencies.size + Object.keys(embeddingModels[0].files).length
  const zip = await new Promise((resolve, reject) => {
    yauzl.open(
      archive,
      { lazyEntries: true, strictFileNames: true },
      (error, file) => (error ? reject(error) : resolve(file)),
    )
  })
  const remaining = new Set(Object.keys(embeddingModels[0].files))
  const artifacts = []
  let candidates = embeddingModels
  let runtimeBytes = 0

  try {
    if (zip.entryCount > expectedEntries + 3) {
      throw new Error('模型包内文件过多')
    }

    await mkdir(join(destination, 'runtime'), { mode: 0o700 })

    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName
      const type = (entry.externalFileAttributes >>> 16) & 0o170000

      if (
        ['onnx/', 'runtime/', prefix].includes(name) &&
        (!type || type === 0o040000) &&
        !entry.isEncrypted()
      ) {
        continue
      }

      if (name.startsWith('runtime/') && !name.startsWith(prefix)) {
        throw new Error(
          '离线 ZIP 的系统或 CPU 架构与此电脑不匹配（需要 ' + target + '）',
        )
      }
      const integrity = dependencies.get(name)
      let path

      if (entry.isEncrypted() || (type && type !== 0o100000)) {
        throw new Error('离线 ZIP 包含非普通文件或加密文件')
      }

      if (integrity) {
        dependencies.delete(name)

        runtimeBytes += entry.uncompressedSize

        if (runtimeBytes > runtimeBytesLimit || !entry.uncompressedSize) {
          throw new Error('推理运行库文件大小无效')
        }

        path = join(destination, 'runtime', name.slice(prefix.length))
      } else if (
        !remaining.delete(name) ||
        !(candidates = candidates.filter(
          ({ files }) => entry.uncompressedSize === files[name]?.[0],
        )).length
      ) {
        throw new Error('模型包包含未知文件或文件大小不匹配')
      } else {
        path = join(destination, name)
      }

      const stream = await new Promise((resolve, reject) => {
        zip.openReadStream(entry, (error, value) =>
          error ? reject(error) : resolve(value),
        )
      })

      const output = createWriteStream(path, { flags: 'wx', mode: 0o600 })

      if (integrity) {
        const hash = createHash('sha512')

        await pipeline(
          stream,
          new Transform({
            /** Hash the bytes before writing the verified tarball.
             * @param chunk Archive entry bytes.
             * @param _encoding Stream encoding.
             * @param done Forward the data to the output.
             */
            transform(chunk, _encoding, done) {
              hash.update(chunk)

              done(null, chunk)
            },
          }),
          output,
        )

        if ('sha512-' + hash.digest('base64') !== integrity) {
          throw new Error('推理运行库文件校验失败')
        }

        artifacts.push({ path, integrity })
      } else {
        await pipeline(stream, output)
      }
    }

    if (remaining.size) {
      throw new Error('模型包缺少必要文件')
    }

    if (dependencies.size) {
      throw new Error('请导入同时包含 E5 模型和推理运行库的离线 ZIP')
    }

    return { model: candidates[0], artifacts }
  } finally {
    zip.close()
  }
}
