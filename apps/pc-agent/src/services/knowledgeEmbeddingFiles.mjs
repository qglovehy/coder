export const embeddingModel = 'multilingual-e5-large'
export const embeddingRevision = '00fc3aeb3dbb95842de2ac1961d33c6319acf57b'
export const embeddingRepository = 'Xenova/' + embeddingModel
export const embeddingFiles = {
  'config.json': [
    792,
    'b509e517b78bc01ce8fba4827592354df3fd1b3e077fe663fb58b6b7bddd0751',
  ],
  'tokenizer.json': [
    17082660,
    '62c24cdc13d4c9952d63718d6c9fa4c287974249e16b7ade6d5a85e7bbb75626',
  ],
  'tokenizer_config.json': [
    418,
    'efb5c0d09722e5fe59a462cd2a9976ee216d55b037597d997cd3fe833216da15',
  ],
  'special_tokens_map.json': [
    280,
    '06e405a36dfe4b9604f484f6a1e619af1a7f7d09e34a8555eb0b77b66318067f',
  ],
  'onnx/model_quantized.onnx': [
    561768762,
    '0a8d65db9a36f810ba5da15249f13145fcdc7890e6656f1fd38cd8b7c4db1fca',
  ],
}
export const embeddingModels = [
  {
    id: embeddingModel,
    revision: embeddingRevision,
    files: embeddingFiles,
    dimensions: 1024,
  },
  {
    id: 'multilingual-e5-small',
    revision: '761b726dd34fb83930e26aab4e9ac3899aa1fa78',
    dimensions: 384,
    files: {
      'config.json': [
        658,
        'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1',
      ],
      'tokenizer.json': [
        17082730,
        '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
      ],
      'tokenizer_config.json': [
        443,
        'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
      ],
      'special_tokens_map.json': [
        167,
        'd05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7',
      ],
      'onnx/model_quantized.onnx': [
        118308185,
        'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
      ],
    },
  },
]
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** Verify that a regular file matches the pinned model revision.
 * @param file Local model file.
 * @param fingerprint Expected byte length and SHA-256 digest.
 */
export async function verifyEmbeddingFile(file, fingerprint) {
  const [size, expected] = fingerprint
  const stat = await lstat(file)

  if (!stat.isFile() || stat.size !== size) {
    throw new Error('模型文件大小不匹配')
  }
  const hash = createHash('sha256')

  for await (const chunk of createReadStream(file)) {
    hash.update(chunk)
  }

  if (hash.digest('hex') !== expected) {
    throw new Error('模型文件校验失败')
  }
}

/** Download one pinned model with bounded retries and range resumption.
 * @param model Catalog entry for the model.
 * @param directory Staging directory including the onnx subdirectory.
 * @param progress Report verified and in-flight bytes as a percentage.
 */
export async function downloadEmbeddingModel(
  model,
  directory,
  progress = () => {},
) {
  const totalBytes = Object.values(model.files).reduce(
    (sum, [size]) => sum + size,
    0,
  )
  let bytes = 0

  for (const [name, fingerprint] of Object.entries(model.files)) {
    const [size] = fingerprint
    const file = join(directory, name)
    const path =
      'Xenova/' + model.id + '/resolve/' + model.revision + '/' + name
    let downloaded = false

    for (const host of [
      'https://huggingface.co/',
      'https://hf-mirror.com/',
      'https://huggingface.co/',
      'https://hf-mirror.com/',
    ]) {
      let received =
        (
          await lstat(file).catch((error) => {
            if (error.code !== 'ENOENT') {
              throw error
            }
          })
        )?.size ?? 0

      try {
        if (received < size) {
          const response = await fetch(host + path, {
            signal: AbortSignal.timeout(20 * 60_000),
            ...(received && { headers: { Range: 'bytes=' + received + '-' } }),
          })
          const resume =
            response.status === 206 &&
            (response.headers.get('content-range') ?? '').startsWith(
              'bytes ' + received + '-',
            ) &&
            (response.headers.get('content-range') ?? '').endsWith('/' + size)

          if (!response.body || (!resume && response.status !== 200)) {
            await response.body?.cancel()
            throw new Error('模型下载失败')
          }

          if (!resume) {
            received = 0
          }

          await pipeline(
            Readable.fromWeb(response.body),
            new Transform({
              /** Track the file size and report overall download progress.
               * @param chunk Received bytes.
               * @param _encoding Stream encoding.
               * @param done Forward the chunk or abort on excess bytes.
               */
              transform(chunk, _encoding, done) {
                received += chunk.length

                progress(
                  Math.min(
                    100,
                    Math.floor((100 * (bytes + received)) / totalBytes),
                  ),
                )

                done(
                  received > size ? new Error('模型文件超出预期大小') : null,
                  chunk,
                )
              },
            }),
            createWriteStream(file, { flags: resume ? 'a' : 'w', mode: 0o600 }),
          )
        }

        await verifyEmbeddingFile(file, fingerprint)

        downloaded = true
        break
      } catch (error) {
        if (error.code === 'ENOSPC') {
          throw error
        }

        if (received >= size) {
          await rm(file, { force: true })
        }
      }
    }

    if (!downloaded) {
      throw new Error('模型下载失败，请重试或导入离线 ZIP')
    }

    bytes += size
  }
}
