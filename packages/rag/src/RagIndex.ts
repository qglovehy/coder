import { createHash, randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import {
  clearInterval,
  clearTimeout,
  setInterval,
  setTimeout,
} from 'node:timers'
import { RagRepository, type RagCandidate } from './RagRepository.js'
import { ragPassageTextKey, ragWords } from './RagText.js'
import {
  ragChunkingVersion,
  ragDocumentCuts,
  ragDocumentPassages,
} from './RagChunking.js'
import {
  ragCandidateLimit,
  ragFollowUp,
  rerankPassages,
} from './RagReranking.js'
import {
  ragDocumentKey,
  ragTags,
  type RagActivity,
  type RagDocument,
  type RagMatch,
  type RagReference,
  type RagSearchPassage,
  type RagSource,
} from './RagSource.js'

const followUpTimeoutMs = 750
const indexFileName = 'index.sqlite'
// Leave room for several complete passages, including their multilingual titles.
const defaultCitationBytes = 13_000
const searchTermsRevision = ':search-terms-v1'
const legacyPendingSearchTerms = ':search-terms-pending'
const searchOptimizationRevision = ':search-optimized-v1'
const searchOptimizationConcurrency = 4
const originalSearchRevision = ':search-original-v1'
type BackfillMode = 'terms' | 'optimization' | 'restore'
type EmbeddedPassage = RagSearchPassage & { vector: Float32Array }
type PreparedSearchMaterial<Material> = {
  material: Material
  chunks?: RagSearchPassage[]
}
type SearchOptimizer<Kind extends string> = (
  document: RagDocument<Kind>,
  current: () => boolean,
  signal: AbortSignal,
) => Promise<RagSearchPassage[] | undefined>

export interface RagEmbedding {
  readonly revision: string | undefined
  embed(values: string[]): Promise<Float32Array[]>
}

interface RetrievalOptions<Kind extends string> {
  report?: (activity: RagActivity<Kind>) => void
  bytes?: number
  limit?: number
  compare?: (left: RagDocument<Kind>, right: RagDocument<Kind>) => number
  citationOffset?: number
  history?: readonly string[]
  timeoutMs?: number
}

/** Bound a retrieval step and tell any remaining work when the caller has moved on.
 * @param run Operation to run within the time budget.
 * @param timeoutMs Maximum wait in milliseconds.
 */
async function withinRagTimeout<Result>(
  run: (signal: AbortSignal) => Promise<Result>,
  timeoutMs: number,
) {
  const control = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      run(control.signal),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          control.abort()

          resolve(undefined)
        }, timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Keep a small number of model requests in flight and hand their results to one index writer.
 * @param materials Pending index entries.
 * @param optimize Optional model processing for each entry.
 * @param current Whether the index job may still start work.
 */
async function* prepareSearchMaterials<Material>(
  materials: Material[],
  optimize:
    | ((material: Material) => Promise<RagSearchPassage[] | undefined>)
    | undefined,
  current: () => boolean,
): AsyncGenerator<PreparedSearchMaterial<Material>> {
  if (!optimize) {
    for (const material of materials) {
      yield { material }
    }

    return
  }

  const remaining = materials.values()
  const running = new Map<Material, Promise<PreparedSearchMaterial<Material>>>()
  let prepared: PreparedSearchMaterial<Material> | undefined

  while (current()) {
    while (running.size < searchOptimizationConcurrency) {
      const next = remaining.next()

      if (next.done) {
        break
      }
      const material = next.value

      running.set(
        material,
        optimize(material).then(
          (chunks) => ({ material, chunks }),
          () => ({ material }),
        ),
      )
    }

    if (prepared) {
      yield prepared
    }

    if (!current() || !running.size) {
      return
    }

    prepared = await Promise.race(running.values())

    running.delete(prepared.material)
  }
}

/** Keep the rebuildable vector index in sync with the local material catalog. */
export class RagIndex<Kind extends string = string> {
  private syncing?: Promise<void>
  private failure = false
  private catalogReady = false
  private stopped = false
  private generation = 0
  private revision?: string
  private nextAudit = 0
  private auditTimer?: ReturnType<typeof setInterval>
  private pending = new Map<string, ReturnType<typeof setTimeout>>()
  private optimizationRequest?: AbortController
  private backfill?: {
    jobId?: string
    mode: BackfillMode
    status: 'running' | 'completed' | 'failed' | 'cancelled'
    processed: number
    checked: number
    total?: number
    failedMaterials: Map<string, string>
    targets?: Map<string, string>
    optimize?: SearchOptimizer<Kind>
  }

  /** Connect the background index to the local model and original materials.
   * @param source Local original catalog and index scope.
   * @param embedding Installed query and document embedding model.
   * @param options Audit period and quiet time for sources that autosave.
   */
  constructor(
    private source: RagSource<Kind>,
    private embedding: RagEmbedding,
    private options: { debounceMs?: number; auditMs?: number } = {},
  ) {}

  /** Report when the index is writing and storage should stay mounted. */
  get busy() {
    return Boolean(this.syncing)
  }

  /** Read the current progress without exposing mutable job state. */
  get searchTermsBackfill() {
    return this.backfillProgress('terms')
  }

  /** Report the latest optimization or restore job. */
  get searchOptimization() {
    return this.backfillProgress(
      this.backfill?.mode === 'restore' ? 'restore' : 'optimization',
    )
  }

  /** Return progress for the requested mode without the job's internal state.
   * @param mode Job mode reported by the caller's API.
   */
  private backfillProgress(mode: BackfillMode) {
    if (this.backfill?.mode === mode) {
      const { jobId, status, processed, checked, total, failedMaterials } =
        this.backfill

      return {
        ...(jobId && { jobId }),
        status,
        processed,
        checked,
        ...(total !== undefined && { total }),
        ...(mode === 'restore' && { operation: 'restore' as const }),
        ...(failedMaterials.size > 0 && { failed: failedMaterials.size }),
      }
    }
  }

  /** Queue manual extraction for indexed materials that still lack search terms. */
  startSearchTermsBackfill() {
    return this.startBackfill('terms')
  }

  /** Queue one manual run to optimize passages and their search terms together.
   * @param optimize Produce grouped passages and search terms for one material.
   */
  startSearchOptimization(optimize: SearchOptimizer<Kind>) {
    return this.startBackfill('optimization', optimize)
  }

  /** Restore automatic passages and source keywords using the local embedding model. */
  startSearchRestore() {
    return this.startBackfill('restore')
  }

  /** Start a manual index job when the current model can process it.
   * @param mode Keywords, optimization or restore.
   * @param optimize Model callback required for optimization.
   */
  private startBackfill(mode: BackfillMode, optimize?: SearchOptimizer<Kind>) {
    if (this.backfill?.status === 'running') {
      return this.backfillProgress(mode)
    }

    if (
      !this.embedding.revision ||
      (mode === 'terms' && !this.source.searchTerms?.()) ||
      (mode === 'optimization' && !optimize) ||
      this.stopped ||
      this.source.available?.() === false
    ) {
      return
    }

    this.backfill = {
      ...(mode === 'optimization' && { jobId: randomUUID() }),
      mode,
      optimize,
      status: 'running',
      processed: 0,
      checked: 0,
      failedMaterials: new Map(),
    }

    if (mode !== 'terms') {
      for (const timer of this.pending.values()) {
        clearTimeout(timer)
      }

      this.pending.clear()
    }

    this.invalidateRefresh()

    void this.refresh()

    return this.backfillProgress(mode)
  }

  /** Cancel historical extraction when its configured model changes. */
  stopSearchTermsBackfill() {
    if (this.backfill?.status === 'running' && this.backfill.mode !== 'restore') {
      this.backfill.status = 'cancelled'

      this.optimizationRequest?.abort()
    }
  }

  /** Stop only the optimization identified by the confirmed request.
   * @param jobId Optimization that the user saw running.
   */
  stopSearchOptimization(jobId: unknown) {
    const job = this.backfill

    if (
      job?.mode !== 'optimization' ||
      job.status !== 'running' ||
      job.jobId !== jobId
    ) {
      return false
    }

    job.status = 'cancelled'

    this.optimizationRequest?.abort()

    return true
  }

  /** Reconcile sources periodically when they may change outside the app. */
  start() {
    if (this.stopped) {
      return
    }

    void this.refresh()

    this.auditTimer ??= setInterval(
      () => void this.refresh(),
      this.options.auditMs ?? 30_000,
    ).unref()
  }

  /** Bound extra inference time so a follow-up can use the primary search on failure.
   * @param query Current question combined with its preceding topic.
   */
  private async embedFollowUp(query: string) {
    try {
      const vectors = await withinRagTimeout(
        () => this.embedding.embed(['query: ' + query]),
        followUpTimeoutMs,
      )

      return vectors?.[0]
    } catch {
      return undefined
    }
  }

  /** Stop writes after any currently running embedding batch. */
  close() {
    this.stopped = true

    this.optimizationRequest?.abort()

    this.catalogReady = false

    clearInterval(this.auditTimer)

    for (const timer of this.pending.values()) {
      clearTimeout(timer)
    }

    this.pending.clear()

    return this.syncing
  }

  /** Remove outdated material immediately, then schedule its replacement.
   * @param reference Document identity reported by the source after mutation.
   * @param defer Whether this update may be followed by further autosaves.
   */
  invalidate(reference: RagReference<Kind>, defer = false) {
    const materialKey = ragDocumentKey(reference)
    const previous = this.pending.get(materialKey)

    clearTimeout(previous)

    this.pending.delete(materialKey)

    if (defer && this.embedding.revision) {
      this.nextAudit = Date.now() + (this.options.auditMs ?? 30_000)

      this.pending.set(
        materialKey,
        setTimeout(() => {
          this.pending.delete(materialKey)

          this.invalidateRefresh()

          void this.refresh()
        }, this.options.debounceMs ?? 3000).unref(),
      )
    }

    if (previous && defer) {
      return
    }

    this.invalidateRefresh()

    if (this.catalogReady) {
      try {
        const db = this.open()

        try {
          db.removeDocument(
            reference,
            this.source.relatedKinds?.[reference.kind],
          )
        } finally {
          db.close()
        }
      } catch {
        this.catalogReady = false

        this.failure = true
      }
    }

    if (!defer) {
      void this.refresh()
    }
  }

  /** Purge a document from an existing index while its source is inactive.
   * @param directory Validated directory for the source scope.
   * @param reference Identity removed from original storage.
   */
  static removeStored(directory: string, reference: RagReference) {
    const file = join(directory, indexFileName)

    try {
      if (!lstatSync(directory).isDirectory() || !lstatSync(file).isFile()) {
        return
      }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
        return
      }

      throw cause
    }
    const db = new RagRepository(file)

    try {
      db.removeDocument(reference)
    } finally {
      db.close()
    }
  }

  /** Invalidate the current vector space and restart indexing. */
  modelChanged() {
    this.invalidateRefresh()

    this.catalogReady = false

    void this.refresh()
  }

  /** Retire the current source snapshot and cancel its model requests. */
  private invalidateRefresh() {
    this.generation++

    this.optimizationRequest?.abort()
  }

  /** Launch a single background refresh regardless of the number of callers. */
  refresh() {
    const revision = this.embedding.revision

    if (this.stopped || this.source.available?.() === false) {
      return
    }

    if (!revision) {
      if (this.backfill?.status === 'running') {
        this.backfill.status = 'failed'

        this.invalidateRefresh()
      }

      return
    }

    const generation = this.generation

    this.nextAudit = Date.now() + (this.options.auditMs ?? 30_000)

    this.syncing ??= this.reconcile(generation, revision)
      .catch(() => {
        this.failure = true

        if (
          generation === this.generation &&
          this.backfill?.status === 'running'
        ) {
          this.backfill.status = 'failed'
        }
      })
      .finally(() => {
        this.syncing = undefined

        if (generation !== this.generation) {
          void this.refresh()
        }
      })

    return this.syncing
  }

  /** Construct a short-lived connection so storage can be moved when idle. */
  private open() {
    return new RagRepository<Kind>(join(this.source.directory(), indexFileName))
  }

  /** Embed each excerpt with its title, tags and optional search phrases.
   * @param material Source of the title and tags.
   * @param chunks Excerpts and their optional search phrases.
   * @param current Check whether the job still owns the current index revision.
   */
  private async embedPassages(
    material: RagDocument<Kind>,
    chunks: RagSearchPassage[],
    current: () => boolean,
  ) {
    const heading = [material.title, ...(material.tags ?? [])].join(' ')
    const passages: EmbeddedPassage[] = []

    for (let start = 0; start < chunks.length; start += 4) {
      if (!current()) {
        return
      }

      const batch = chunks.slice(start, start + 4)
      const vectors = await this.embedding.embed(
        batch.map(
          ({ text, terms }) =>
            'passage: ' +
            heading +
            '\n' +
            text +
            (terms?.length ? '\n' + terms.join('、') : ''),
        ),
      )

      passages.push(
        ...batch.map((passage, index) => ({
          ...passage,
          vector: vectors[index],
        })),
      )
    }

    return current() ? passages : undefined
  }

  /** Remove missing sources before embedding new and changed content.
   * @param generation Mutation counter captured at the start of the refresh.
   * @param modelRevision Embedding revision captured before the refresh.
   */
  private async reconcile(generation: number, modelRevision: string) {
    const ignoreChunkPlan = this.source.ignoreChunkPlan?.() === true
    const materials = new Map<
      string,
      {
        material: RagDocument<Kind>
        revision: string
        baseRevision: string
        cuts?: number[]
      }
    >()

    for await (const document of this.source.documents()) {
      const key = ragDocumentKey(document)

      if (this.pending.has(key)) {
        continue
      }
      const cuts = ragDocumentCuts(document)
      const tags = ragTags(document.tags)
      const material = {
        ...document,
        chunkPlan: undefined,
        tags: tags.length ? tags : undefined,
      }
      const revision = createHash('sha256')
        .update(
          JSON.stringify([ragChunkingVersion, modelRevision, material, cuts]),
        )
        .digest('hex')

      materials.set(key, {
        material,
        revision,
        baseRevision:
          cuts && ignoreChunkPlan ? revision + originalSearchRevision : revision,
        cuts: ignoreChunkPlan ? undefined : cuts,
      })
    }

    if (this.stopped || generation !== this.generation) {
      return
    }

    const db = this.open()
    const current = () => !this.stopped && generation === this.generation

    try {
      db.useModel(modelRevision)
      const revisions = db.revisions()

      const stale = [...revisions].flatMap(([key, stored]) => {
        const revision = materials.get(key)?.revision

        return revision &&
          [
            revision,
            revision + searchTermsRevision,
            revision + legacyPendingSearchTerms,
            revision + searchOptimizationRevision,
            revision + originalSearchRevision,
          ].includes(stored)
          ? []
          : [key]
      })

      db.remove(stale)

      for (const key of stale) {
        revisions.delete(key)
      }

      this.catalogReady = true

      this.revision = modelRevision

      for (const [key, { material, baseRevision, cuts }] of materials) {
        if (revisions.has(key)) {
          continue
        }

        const passages = await this.embedPassages(
          material,
          ragDocumentPassages(material, cuts).map((text) => ({ text })),
          current,
        )

        if (!passages || !current()) {
          return
        }

        db.replace(key, baseRevision, material, passages)

        revisions.set(key, baseRevision)
      }

      this.failure = false
      const backfill = this.backfill

      if (backfill?.status !== 'running') {
        return
      }

      const optimizing = backfill.mode === 'optimization'
      const restoring = backfill.mode === 'restore'
      const optimize = backfill.optimize
      const searchTerms =
        backfill.mode === 'terms' ? this.source.searchTerms?.() : undefined

      if (!restoring && !optimize && !searchTerms) {
        backfill.status = 'failed'

        return
      }

      if (optimizing) {
        // Count saved results for the current document revisions, including earlier runs.
        backfill.processed = 0

        for (const [key, { revision }] of materials) {
          if (revisions.get(key) === revision + searchOptimizationRevision) {
            backfill.processed++
          }
        }

        for (const [key, revision] of backfill.failedMaterials) {
          if (materials.get(key)?.revision !== revision) {
            backfill.failedMaterials.delete(key)
          }
        }

        backfill.checked = backfill.processed + backfill.failedMaterials.size
      }

      const pending = [...materials].filter(
        ([key, { revision, baseRevision }]) => {
          const stored = revisions.get(key)

          return (
            (restoring
              ? stored !== baseRevision
              : stored !== revision + searchOptimizationRevision &&
                (optimizing || stored !== revision + searchTermsRevision)) &&
            (!backfill.targets || backfill.targets.get(key) === revision) &&
            backfill.failedMaterials.get(key) !== revision
          )
        },
      )

      if (optimizing || restoring) {
        backfill.targets ??= new Map(
          pending.map(([key, { revision }]) => [key, revision]),
        )
      }

      backfill.total = backfill.checked + pending.length

      const jobCurrent = () => current() && backfill.status === 'running'

      if (optimizing && pending.length > 0) {
        db.useWriteAheadLog()
      }
      const request = optimize ? new AbortController() : undefined

      this.optimizationRequest = request

      const prepared = prepareSearchMaterials(
        pending,
        request && optimize
          ? ([, { material }]) => optimize(material, jobCurrent, request.signal)
          : undefined,
        jobCurrent,
      )

      for await (const { material: entry, chunks } of prepared) {
        if (!jobCurrent()) {
          return
        }
        const [key, { material, revision, baseRevision, cuts }] = entry
        let optimized: EmbeddedPassage[] | undefined
        let tags: string[] | undefined

        if (optimize || restoring) {
          const passages = restoring
            ? ragDocumentPassages(material, cuts).map((text) => ({ text }))
            : chunks

          if (passages?.length && this.embedding.revision === modelRevision) {
            optimized = await this.embedPassages(
              material,
              passages,
              jobCurrent,
            ).catch(() => undefined)
          }
        } else {
          const terms = await searchTerms?.(material)

          tags = terms && ragTags(terms)
        }

        if (!jobCurrent()) {
          return
        }

        if (!this.embedding.revision) {
          void this.refresh()

          return
        }

        backfill.checked++

        if (optimized) {
          db.replace(
            key,
            restoring ? baseRevision : revision + searchOptimizationRevision,
            material,
            optimized,
          )

          backfill.processed++
        } else if (tags) {
          db.setSearchTerms(key, revision + searchTermsRevision, material, tags)

          if (tags.length) {
            backfill.processed++
          }
        } else {
          backfill.failedMaterials.set(key, revision)
          continue
        }

        backfill.failedMaterials.delete(key)
      }

      if (jobCurrent()) {
        backfill.status = backfill.failedMaterials.size ? 'failed' : 'completed'
      }
    } finally {
      this.optimizationRequest?.abort()

      this.optimizationRequest = undefined

      db.close()
    }
  }

  /** Find relevant passages independently of knowledge or memory prompt formatting.
   * @param question Original user prompt.
   * @param options Recent user messages, excerpt budget, and optional source preferences.
   */
  retrieve(question: string, options: RetrievalOptions<Kind> = {}) {
    return options.timeoutMs === undefined
      ? this.search(question, options)
      : withinRagTimeout(
          (signal) => this.search(question, options, signal),
          options.timeoutMs,
        )
  }

  /** Search the current scope and build excerpts within the caller's budget.
   * @param question Original user prompt.
   * @param options Shared retrieval settings supplied by the adapter.
   * @param signal Stops further search after the caller's deadline.
   */
  private async search(
    question: string,
    options: RetrievalOptions<Kind>,
    signal?: AbortSignal,
  ) {
    const {
      report,
      bytes = defaultCitationBytes,
      limit = 6,
      compare,
      citationOffset = 0,
      history = [],
    } = options

    report?.({ stage: 'searching' })

    const revision = this.embedding.revision

    if (!revision) {
      report?.({ stage: 'failed' })

      return
    }

    if (
      !this.syncing &&
      (!this.catalogReady ||
        this.revision !== revision ||
        Date.now() >= this.nextAudit)
    ) {
      void this.refresh()
    }

    if (
      !this.catalogReady ||
      this.revision !== revision ||
      this.source.available?.() === false
    ) {
      report?.({ stage: this.failure ? 'failed' : 'indexing' })

      return
    }

    try {
      const [vector] = await this.embedding.embed([
        'query: ' + question.slice(0, 1200),
      ])

      if (signal?.aborted) {
        return
      }

      const followUp = ragFollowUp(question, history)
      const followUpVector =
        followUp && this.embedding.revision === revision
          ? await this.embedFollowUp(followUp.query)
          : undefined

      if (signal?.aborted) {
        return
      }

      if (
        !this.catalogReady ||
        this.embedding.revision !== revision ||
        this.revision !== revision ||
        this.source.available?.() === false
      ) {
        report?.({ stage: 'indexing' })

        return
      }
      const db = this.open()
      const citations: RagMatch<Kind>[] = []

      try {
        let budget = bytes

        const matches = db.search(question, vector, ragCandidateLimit)
        let supplemental:
          { topic: string; matches: RagCandidate<Kind>[] } | undefined

        if (followUp && followUpVector) {
          try {
            supplemental = {
              topic: followUp.topic,
              matches: db.search(
                followUp.query,
                followUpVector,
                ragCandidateLimit,
              ),
            }
          } catch {
            // The primary candidates are available when supplemental search fails.
          }
        }

        const original = this.source.original
        const seenBodies = new Set<string>()
        const checked = new Map<
          string,
          { title: string; passages: string[] } | undefined
        >()

        for (const passage of rerankPassages(
          question,
          matches,
          supplemental,
          compare,
        )) {
          if (!(citations.length < limit) || budget <= 0) {
            break
          }

          if (original) {
            const key = ragDocumentKey(passage)

            if (!checked.has(key)) {
              const document = this.source.original?.(passage)

              checked.set(
                key,
                document && {
                  title: document.title,
                  passages: ragDocumentPassages(document),
                },
              )
            }
            const current = checked.get(key)

            if (
              current?.title !== passage.title ||
              !current.passages.includes(passage.text)
            ) {
              continue
            }
          }
          const { id, kind, path, title, date, text } = passage
          const body = ragPassageTextKey(text)
          const cost = Buffer.byteLength(title + date + '[]' + text, 'utf8')

          if (!body || seenBodies.has(body) || !(cost <= budget)) {
            continue
          }

          // Short status notes can carry different facts under different titles.
          if (ragWords(body).length >= 4) {
            seenBodies.add(body)
          }

          budget -= cost

          citations.push({
            number: citationOffset + citations.length + 1,
            id,
            kind,
            path: path ?? undefined,
            title,
            date,
            excerpt: text,
          })
        }
      } finally {
        db.close()
      }

      report?.({
        stage: citations.length
          ? 'found'
          : this.syncing || this.pending.size
            ? 'indexing'
            : this.failure
              ? 'failed'
              : 'empty',
        partial: Boolean(this.syncing) || this.pending.size > 0 || this.failure,
        citations,
      })

      return citations
    } catch {
      if (!signal?.aborted) {
        report?.({ stage: 'failed' })
      }
    }
  }
}
