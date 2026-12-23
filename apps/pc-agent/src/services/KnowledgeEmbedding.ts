import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { mkdtemp, rename, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import {
  knowledgeEmbeddingBytes,
  knowledgeEmbeddingChunkBytes,
  type KnowledgeEmbeddingState,
} from '@coder/protocol/knowledgeEmbedding'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import {
  downloadEmbeddingModel,
  embeddingModels,
  verifyEmbeddingFile,
  type EmbeddingModel,
} from './knowledgeEmbeddingFiles.mjs'
import { extractEmbeddingArchive } from './knowledgeEmbeddingArchive.mjs'
import {
  runtimeTarget,
  type RuntimeArtifact,
} from './embeddingRuntimePackages.mjs'
import { KnowledgeOriginals } from './KnowledgeOriginals'
import { KnowledgeRuntime } from './KnowledgeRuntime'

type Embed = (values: string[]) => Promise<Float32Array[]>
const largeModel = embeddingModels[0]

/** Create a CPU-only E5 pipeline using the installed files.
 * @param runtime Published inference runtime for this computer.
 * @param directory Absolute directory of the validated model.
 * @param dimensions Expected embedding length.
 */
async function embeddingPipeline(
  runtime: KnowledgeRuntime,
  directory: string,
  dimensions: number,
): Promise<Embed> {
  const { pipeline } = await runtime.load()
  const extractor = await pipeline('feature-extraction', directory, {
    device: 'cpu',
    dtype: 'q8',
    local_files_only: true,
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  })

  return async (values) => {
    const tensor = await extractor(values, { pooling: 'mean', normalize: true })
    const result = (tensor.tolist() as number[][]).map((row) =>
      Float32Array.from(row),
    )

    if (
      result.length !== values.length ||
      result.some(
        (row) =>
          row.length !== dimensions ||
          !row.every(Number.isFinite) ||
          !row.some(Boolean),
      )
    ) {
      throw new Error('向量模型输出无效')
    }

    return result
  }
}

/** Own the installed model and the download/import operations on this computer. */
export class KnowledgeEmbedding {
  private state?: KnowledgeEmbeddingState
  private uploadId?: string
  private uploadAt = 0
  private model?: Promise<Embed>
  private modelRevision?: string
  private originals = new KnowledgeOriginals(() => this.ensureRoot())

  /** Resolve the model directory next to the managed CLI packages.
   * @param root Override used by isolated agent instances and tests.
   * @param runtime Inference installation for the same private storage.
   */
  constructor(
    private root = join(privateConfigDirectory(), 'tools', 'embedding-models'),
    private runtime = new KnowledgeRuntime(join(root, 'runtime')),
  ) {}

  /** Create the private model storage directory when starting installation. */
  private ensureRoot() {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })

    return this.root
  }

  /** Return the published model directory used by both installers and inference.
   * @param model Verified catalog entry.
   */
  private directory(model: EmbeddingModel) {
    return join(this.root, model.id, model.revision)
  }

  /** Resolve the persisted choice, falling back to the first installed model. */
  private active() {
    if (!this.runtime.ready) {
      return
    }

    let selected: string | undefined

    try {
      selected = readFileSync(join(this.root, 'active-model'), 'utf8').trim()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error
      }
    }

    const installed = embeddingModels.filter((model) =>
      existsSync(join(this.directory(model), '.ready')),
    )

    return installed.find(({ id }) => id === selected) ?? installed[0]
  }

  /** Identify the vector space of the selected model. */
  get revision() {
    return this.active()?.revision
  }

  /** Select an installed model for future indexing and lookups.
   * @param id Catalog model identifier.
   */
  select(id: unknown) {
    const model = embeddingModels.find(
      (entry) =>
        entry.id === id && existsSync(join(this.directory(entry), '.ready')),
    )

    if (!model || !this.runtime.ready || this.busy) {
      throw new Error('请等待模型安装完成并选择已安装的模型')
    }

    const target = join(this.root, 'active-model')
    const temporary = target + '.tmp'

    writeFileSync(temporary, model.id, { mode: 0o600 })

    renameSync(temporary, target)

    this.model = undefined

    this.state = undefined

    return this.status()
  }

  /** Report installation state and expire abandoned uploads. */
  status(): KnowledgeEmbeddingState {
    if (this.uploadId && Date.now() - this.uploadAt > 20 * 60_000) {
      this.cancelUpload(this.uploadId)
    }

    const runtimeReady = this.runtime.ready
    const active = this.active()?.id
    const installed = embeddingModels
      .filter((model) => existsSync(join(this.directory(model), '.ready')))
      .map(({ id }) => id)

    return {
      ...(this.state ?? { status: active ? 'ready' : 'missing' }),
      active,
      installed,
      runtimeReady,
    }
  }

  /** Signal work that needs to conclude before storage migration. */
  get busy() {
    return ['uploading', 'downloading', 'installing'].includes(
      this.status().status,
    )
  }

  /** Embed a batch using the current installed pipeline.
   * @param values E5 queries or passages with their required prefixes.
   */
  async embed(values: string[]) {
    const model = this.active()

    if (!model) {
      throw new Error('请先在设置 → 工具中安装向量检索模型')
    }

    if (this.modelRevision !== model.revision) {
      this.model = undefined

      this.modelRevision = model.revision
    }

    const loading = (this.model ??= embeddingPipeline(
      this.runtime,
      this.directory(model),
      model.dimensions,
    ))

    try {
      return await (
        await loading
      )(values)
    } catch (error) {
      if (this.model === loading) {
        this.model = undefined
      }
      throw error
    }
  }

  /** Start a PC-side download and return before transfer begins. */
  download() {
    if (
      this.busy ||
      (this.runtime.ready &&
        existsSync(join(this.directory(largeModel), '.ready')))
    ) {
      return this.status()
    }

    const installed = embeddingModels.find((model) =>
      existsSync(join(this.directory(model), '.ready')),
    )

    if (!this.runtime.ready && installed) {
      this.state = { status: 'downloading', phase: 'runtime' }

      void this.install(undefined, undefined, installed)
    } else {
      this.state = {
        status: 'downloading',
        phase: this.runtime.ready ? 'model' : 'runtime',
      }

      void this.install((folder) => this.downloadModel(folder))
    }

    return this.status()
  }

  /** Download and verify all files of the default model in the staging directory.
   * @param folder Isolated directory for model files.
   */
  private async downloadModel(folder: string) {
    await this.runtime.ensure()

    this.state = { status: 'downloading', phase: 'model', percent: 0 }

    await downloadEmbeddingModel(largeModel, folder, (percent) => {
      this.state = { status: 'downloading', phase: 'model', percent }
    })

    return { model: largeModel }
  }

  /** Reserve an upload for the supported model ZIP.
   * @param input ZIP name and size.
   */
  beginUpload(input: Record<string, unknown>) {
    if (this.busy) {
      throw new Error('模型正在安装')
    }

    if (
      typeof input.name !== 'string' ||
      !new RegExp('\\.zip$', 'i').test(input.name) ||
      typeof input.size !== 'number' ||
      input.size <= 0 ||
      input.size > knowledgeEmbeddingBytes
    ) {
      throw new Error('请选择 768 MiB 以内的向量检索离线 ZIP')
    }

    const result = this.originals.begin(input)

    if (!result.id) {
      throw new Error(result.error)
    }

    this.uploadId = result.id

    this.uploadAt = Date.now()

    this.state = { status: 'uploading', percent: 0 }

    return result
  }

  /** Receive one wire-sized upload chunk.
   * @param input Upload identity, expected offset, and Base64 data.
   */
  uploadChunk(input: Record<string, unknown>) {
    if (
      !this.uploadId ||
      this.uploadId !== input.id ||
      typeof input.data !== 'string' ||
      input.data.length > Math.ceil(knowledgeEmbeddingChunkBytes / 3) * 4
    ) {
      throw new Error('模型包上传已失效')
    }

    this.uploadAt = Date.now()
    const result = this.originals.chunk(input)

    if (result.offset === undefined) {
      throw new Error(result.error)
    }

    return result
  }

  /** Cancel an upload before it has been handed to the installer.
   * @param id Upload identity.
   */
  cancelUpload(id: unknown) {
    if (
      this.uploadId &&
      this.uploadId === id &&
      this.state?.status === 'uploading'
    ) {
      this.originals.cancel(id)

      this.uploadId = undefined

      this.state = undefined
    }

    return this.status()
  }

  /** Queue extraction of a completely uploaded archive.
   * @param id Upload identity.
   */
  async finishUpload(id: unknown) {
    if (
      !this.uploadId ||
      this.uploadId !== id ||
      this.state?.status !== 'uploading'
    ) {
      throw new Error('模型包上传已失效')
    }

    const file = await this.originals.completed(id)

    if (this.uploadId !== id || this.state.status !== 'uploading') {
      throw new Error('模型包上传已失效')
    }

    this.uploadId = undefined

    this.state = { status: 'installing' }

    void this.install(
      (folder) => extractEmbeddingArchive(file.path, folder, runtimeTarget),
      () => this.originals.cancel(id),
    )

    return this.status()
  }

  /** Verify the model and run CPU inference before publishing its installation.
   * @param prepare Populate a new model directory and return any offline runtime files.
   * @param cleanup Remove an uploaded archive after use.
   * @param installed Reuse weights from an existing installation when repairing the runtime.
   */
  private async install(
    prepare?: (
      folder: string,
    ) => Promise<{ model: EmbeddingModel; artifacts?: RuntimeArtifact[] }>,
    cleanup?: () => void,
    installed?: EmbeddingModel,
  ) {
    let stage: string | undefined

    try {
      const root = this.ensureRoot()
      const disk = await statfs(root)

      if (
        disk.bavail * disk.bsize <
        (prepare ? 2 : 1) * knowledgeEmbeddingBytes
      ) {
        throw new Error('模型安装空间不足')
      }

      const previous = this.active()
      let candidate = installed ?? largeModel
      let artifacts: RuntimeArtifact[] | undefined
      let modelDirectory = this.directory(candidate)

      if (prepare) {
        stage = await mkdtemp(join(root, '.install-'))

        mkdirSync(join(stage, 'onnx'), { mode: 0o700 })
        const prepared = await prepare(stage)

        candidate = prepared.model

        artifacts = prepared.artifacts

        modelDirectory = stage

        this.state = { status: 'installing', phase: 'model' }

        for (const [name, fingerprint] of Object.entries(candidate.files)) {
          await verifyEmbeddingFile(join(stage, name), fingerprint)
        }
      }

      if (!this.runtime.ready) {
        this.state = {
          status: artifacts ? 'installing' : 'downloading',
          phase: 'runtime',
        }

        await this.runtime.ensure(artifacts)
      }

      const destination = this.directory(candidate)
      const alreadyInstalled = existsSync(join(destination, '.ready'))

      this.state = { status: 'installing', phase: 'model' }

      if (stage && !alreadyInstalled) {
        await rm(join(stage, 'runtime'), { recursive: true, force: true })

        mkdirSync(join(root, candidate.id), { recursive: true, mode: 0o700 })

        // An earlier installer could leave an unmarked model directory on failure.
        if (existsSync(destination)) {
          await rm(destination, { recursive: true, force: true })
        }

        await rename(stage, destination)

        stage = undefined

        modelDirectory = destination
      } else if (alreadyInstalled) {
        modelDirectory = destination
      }

      const model = await embeddingPipeline(
        this.runtime,
        modelDirectory,
        candidate.dimensions,
      )

      await model(['query: 知识库检索'])

      if (!alreadyInstalled) {
        mkdirSync(join(destination, '.ready'), { mode: 0o700 })
      }

      this.state = undefined

      if (!previous) {
        const active = this.active()

        if (active?.id === candidate.id) {
          this.modelRevision = candidate.revision

          this.model = Promise.resolve(model)
        }
      }
    } catch (error) {
      this.state = {
        status: 'failed',
        error: error instanceof Error ? error.message : '模型安装失败',
      }
    } finally {
      try {
        cleanup?.()

        if (stage) {
          await rm(stage, { recursive: true, force: true })
        }
      } catch {
        console.warn('无法清理向量模型安装临时文件')
      }
    }
  }
}
