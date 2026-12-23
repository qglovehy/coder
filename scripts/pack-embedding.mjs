import { createWriteStream } from 'node:fs'
import { link, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import archiver from 'archiver'
import {
  downloadEmbeddingModel,
  embeddingModels,
  verifyEmbeddingFile,
} from '../apps/pc-agent/src/services/knowledgeEmbeddingFiles.mjs'
import {
  downloadRuntimeArtifact,
  runtimeNpm,
  runtimePackages,
} from '../apps/pc-agent/src/services/embeddingRuntimePackages.mjs'

/** Create a ZIP with verified E5 weights and the locked runtime for one platform.
 * @param options Platform, model name, optional model directory and output path.
 */
export async function packEmbedding(options) {
  const {
    target,
    model: id = embeddingModels[0].id,
    modelDirectory,
    output,
  } = options
  const dependencies = runtimePackages(target)
  const model = embeddingModels.find((candidate) => candidate.id === id)

  if (!model) {
    throw new Error('未知向量检索模型：' + id)
  }
  const file = resolve(output ?? 'CodeR-' + id + '-' + target + '.zip')
  const npm = runtimeNpm()
  const stage = await mkdtemp(join(tmpdir(), 'coder-embedding-pack-'))
  const weights = modelDirectory
    ? resolve(modelDirectory)
    : join(stage, 'model')
  const partial = await mkdtemp(join(dirname(file), '.coder-embedding-')).catch(
    async (error) => {
      await rm(stage, { recursive: true, force: true })
      throw error
    },
  )

  try {
    if (modelDirectory) {
      for (const [name, fingerprint] of Object.entries(model.files)) {
        await verifyEmbeddingFile(join(weights, name), fingerprint)
      }
    } else {
      await mkdir(join(weights, 'onnx'), { recursive: true })

      await downloadEmbeddingModel(model, weights)
    }

    for (const dependency of dependencies) {
      await downloadRuntimeArtifact(
        dependency,
        join(stage, dependency.filename),
        join(stage, 'cache'),
        npm,
      )
    }

    const archive = archiver('zip', { store: true })
    const zip = join(partial, 'bundle.zip')
    const written = pipeline(archive, createWriteStream(zip, { flags: 'wx' }))

    archive.on('warning', (error) => archive.destroy(error))

    for (const { filename } of dependencies) {
      archive.file(join(stage, filename), {
        name: 'runtime/' + target + '/' + filename,
      })
    }

    for (const name of Object.keys(model.files)) {
      archive.file(join(weights, name), { name })
    }

    await Promise.all([written, archive.finalize()])

    await link(zip, file)

    return file
  } finally {
    await rm(partial, { recursive: true, force: true })

    await rm(stage, { recursive: true, force: true })
  }
}

/** Parse options for producing an offline bundle.
 * @param args Command-line options passed by npm.
 */
function parseOptions(args) {
  const keys = {
    '--target': 'target',
    '--model': 'model',
    '--model-directory': 'modelDirectory',
    '--output': 'output',
  }
  const options = {}

  for (let index = 0; index < args.length; index += 2) {
    const key = keys[args[index]]
    const value = args[index + 1]

    if (!key || !value || value.startsWith('--')) {
      throw new Error(
        '用法：npm run pack:embedding -- --target win32-x64 [--model multilingual-e5-small] [--model-directory 模型路径] [--output ZIP路径]',
      )
    }

    options[key] = value
  }

  return options
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.log(await packEmbedding(parseOptions(process.argv.slice(2))))
  } catch (error) {
    console.error(error.message)

    process.exitCode = 1
  }
}
