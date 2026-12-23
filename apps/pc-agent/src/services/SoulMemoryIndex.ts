import { RagIndex, type RagEmbedding, type RagSource } from '@coder/rag'

/** Apply memory validity, priority and budgets around the shared RAG index. */
export class SoulMemoryIndex {
  private index: RagIndex<'source'>

  /** Keep memory originals and their rebuildable index outside the knowledge catalog.
   * @param source Agent-specific original catalog and index directory.
   * @param embedding Shared local inference pipeline.
   * @param timeout Maximum time a prompt waits for memory inference.
   */
  constructor(
    source: RagSource<'source'>,
    embedding: RagEmbedding,
    private timeout = 3000,
  ) {
    this.index = new RagIndex(source, embedding, {
      debounceMs: 200,
      auditMs: 60_000,
    })
  }

  /** Reconcile originals in the background, sharing concurrent refreshes. */
  refresh() {
    return this.index.refresh()
  }

  /** Remove an outdated note before scheduling its new vector passages.
   * @param id Relative original identifier supplied by memory storage.
   */
  changed(id: string) {
    this.index.invalidate({ id, kind: 'source' }, true)
  }

  /** Retrieve only relevant, still-valid fragments within the configured injection budget.
   * @param query Current user question.
   * @param bytes Maximum serialized memory payload in UTF-8 bytes.
   * @param limit Maximum number of retrieved fragments.
   * @param history Recent user messages in the current conversation.
   */
  async recall(
    query: string,
    bytes: number,
    limit: number,
    history: readonly string[] = [],
  ) {
    const matches = await this.index.retrieve(query, {
      bytes,
      limit,
      history,
      timeoutMs: this.timeout,
      compare: (left, right) =>
        Number(right.category === 'progress') -
          Number(left.category === 'progress') ||
        right.date.localeCompare(left.date),
    })
    const notes: { id: string; date: string; title: string; text: string }[] =
      []
    const excerpts: Omit<(typeof notes)[number], 'id'>[] = []

    for (const match of matches ?? []) {
      const note = {
        date: match.date,
        title: match.title,
        text: match.excerpt,
      }

      if (Buffer.byteLength(JSON.stringify([...excerpts, note])) <= bytes) {
        excerpts.push(note)

        notes.push({ id: match.id, ...note })
      }
    }

    return notes
  }

  /** Stop pending indexing when this cached agent/workspace is evicted. */
  close() {
    return this.index.close()
  }
}
