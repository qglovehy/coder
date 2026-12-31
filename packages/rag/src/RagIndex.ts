import { createHash } from 'node:crypto'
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
  type RagSource,
} from './RagSource.js'

const followUpTimeoutMs = 750
const indexFileName = 'index.sqlite'
// Leave room for several complete passages, including their multilingual titles.
const defaultCitationBytes = 13_000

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

          this.generation++

          void this.refresh()
        }, this.options.debounceMs ?? 3000).unref(),
      )
    }

    if (previous && defer) {
      return
    }

    this.generation++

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
    this.generation++

    this.catalogReady = false

    void this.refresh()
  }

  /** Launch a single background refresh regardless of the number of callers. */
  refresh() {
    const revision = this.embedding.revision

    if (this.stopped || !revision || this.source.available?.() === false) {
      return
    }

    const generation = this.generation

    this.nextAudit = Date.now() + (this.options.auditMs ?? 30_000)

    this.syncing ??= this.reconcile(generation, revision)
      .catch(() => {
        this.failure = true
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

  /** Remove missing sources before embedding new and changed content.
   * @param generation Mutation counter captured at the start of the refresh.
   * @param modelRevision Embedding revision captured before the refresh.
   */
  private async reconcile(generation: number, modelRevision: string) {
    const materials = new Map<
      string,
      { material: RagDocument<Kind>; revision: string; cuts?: number[] }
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

      materials.set(key, { material, revision, cuts })
    }

    if (this.stopped || generation !== this.generation) {
      return
    }

    const db = this.open()

    try {
      db.useModel(modelRevision)
      const revisions = db.revisions()

      db.remove(
        [...revisions]
          .filter(
            ([key, revision]) => materials.get(key)?.revision !== revision,
          )
          .map(([key]) => key),
      )

      this.catalogReady = true

      this.revision = modelRevision

      for (const [key, { material, revision, cuts }] of materials) {
        if (revisions.get(key) === revision) {
          continue
        }

        const chunks = ragDocumentPassages(material, cuts)
        const heading = [material.title, ...(material.tags ?? [])].join(' ')
        const passages = []

        for (let start = 0; start < chunks.length; start += 4) {
          if (this.stopped || generation !== this.generation) {
            return
          }

          const batch = chunks.slice(start, start + 4)
          const vectors = await this.embedding.embed(
            batch.map((text) => 'passage: ' + heading + '\n' + text),
          )

          passages.push(
            ...batch.map((text, index) => ({ text, vector: vectors[index] })),
          )
        }

        if (this.stopped || generation !== this.generation) {
          return
        }

        db.replace(key, revision, material, passages)
      }

      this.failure = false
    } finally {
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
