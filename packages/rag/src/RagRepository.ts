import { load } from 'sqlite-vec'
import { SqliteStore } from './SqliteStore.js'
import {
  ragDocumentKey,
  type RagDocument,
  type RagReference,
  type RagSearchPassage,
} from './RagSource.js'
import { ragPassageKey, ragQueryTerms, ragWords } from './RagText.js'

type PassageRow<Kind extends string> = Omit<
  RagDocument<Kind>,
  'tags' | 'chunkPlan' | 'path'
> & {
  path: string | null
  indexedWords: string
}

export type RagCandidate<Kind extends string> = RagDocument<Kind> & {
  indexedWords: string
  searchTerms?: string
  distance?: number
}

/** Transactional storage for source versions, excerpts and both search indexes. */
export class RagRepository<Kind extends string = string> {
  private db: SqliteStore

  /** Open and migrate the rebuildable index.
   * @param file Path in the data source's index directory.
   */
  constructor(file: string) {
    this.db = new SqliteStore(file, load)

    try {
      this.db.migrate([
        `CREATE TABLE materials (key TEXT PRIMARY KEY, revision TEXT NOT NULL);
        CREATE TABLE passages (rowid INTEGER PRIMARY KEY, material TEXT NOT NULL,
          id TEXT NOT NULL, title TEXT NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL,
          category TEXT NOT NULL, text TEXT NOT NULL, path TEXT);
        CREATE INDEX passage_material ON passages(material);
        CREATE VIRTUAL TABLE keywords USING fts5(words);
        CREATE VIRTUAL TABLE vectors USING vec0(embedding float[1024] distance_metric=cosine);
        CREATE TABLE index_model (revision TEXT NOT NULL);`,
      ])
    } catch (error) {
      this.close()
      throw error
    }
  }

  /** Add derived terms to the keyword index without changing original passages or vectors.
   * @param key Stable source identity.
   * @param revision Fingerprint marked as enriched.
   * @param material Original source and its existing tags.
   * @param terms Supplemental search terms produced during indexing.
   */
  setSearchTerms(
    key: string,
    revision: string,
    material: RagDocument<Kind>,
    terms: readonly string[],
  ) {
    const searchTerms = ragWords(terms.join(' ')).join(' ')

    this.db.transaction(() => {
      const passages = this.db.all<{ rowid: number; text: string }>(
        'SELECT rowid,text FROM passages WHERE material=?',
        key,
      )

      for (const { rowid, text } of passages) {
        const original = ragWords(
          [material.title, text, ...(material.tags ?? [])].join(' '),
        ).join(' ')

        this.db.run(
          'UPDATE keywords SET words=? WHERE rowid=?',
          original + '\n' + searchTerms,
          rowid,
        )
      }

      this.db.run('UPDATE materials SET revision=? WHERE key=?', revision, key)
    })
  }

  /** Reset both indexes when the embedding model changes.
   * @param revision Selected embedding model revision.
   */
  useModel(revision: string) {
    this.db.transaction(() => {
      if (
        this.db.get('SELECT revision FROM index_model')?.revision !== revision
      ) {
        this.db.run('DELETE FROM vectors')

        this.db.run('DELETE FROM keywords')

        this.db.run('DELETE FROM passages')

        this.db.run('DELETE FROM materials')

        this.db.run('DELETE FROM index_model')

        this.db.run('INSERT INTO index_model VALUES (?)', revision)
      }
    })
  }

  /** Read the source fingerprints that are ready to query. */
  revisions() {
    return new Map(
      this.db
        .all<{ key: string; revision: string }>('SELECT * FROM materials')
        .map(({ key, revision }) => [key, revision]),
    )
  }

  /** Journal index updates with one durable sync per commit while allowing reads. */
  useWriteAheadLog() {
    this.db.get('PRAGMA journal_mode=WAL')

    this.db.run('PRAGMA synchronous=FULL')
  }

  /** Replace one source and all its index rows in the same transaction.
   * @param key Stable local source key.
   * @param revision Fingerprint of the source and embedding configuration.
   * @param material Citation metadata and original content.
   * @param passages Embedded excerpts in source order.
   */
  replace(
    key: string,
    revision: string,
    material: RagDocument<Kind>,
    passages: (RagSearchPassage & { vector: Float32Array })[],
  ) {
    this.db.transaction(() => {
      this.removeRows(key)

      this.db.run('INSERT INTO materials VALUES (?, ?)', key, revision)

      for (const { text, terms, vector } of passages) {
        const { id, title, date, kind, category, path } = material
        const { lastInsertRowid } = this.db.run(
          'INSERT INTO passages(material,id,title,date,kind,category,text,path) VALUES (?,?,?,?,?,?,?,?)',
          key,
          id,
          title,
          date,
          kind,
          category,
          text,
          path ?? null,
        )

        this.db.run(
          'INSERT INTO keywords(rowid,words) VALUES (?,?)',
          lastInsertRowid,
          ragWords([title, text, ...(material.tags ?? [])].join(' ')).join(' ') +
            (terms?.length ? '\n' + ragWords(terms.join(' ')).join(' ') : ''),
        )

        this.db.run(
          'INSERT INTO vectors(rowid,embedding) VALUES (?,?)',
          BigInt(lastInsertRowid),
          vectorBlob(vector),
        )
      }
    })
  }

  /** Remove one source within the caller's transaction.
   * @param key Stable local source key.
   */
  private removeRows(key: string) {
    this.db.run(
      'DELETE FROM keywords WHERE rowid IN (SELECT rowid FROM passages WHERE material=?)',
      key,
    )

    this.db.run(
      'DELETE FROM vectors WHERE rowid IN (SELECT rowid FROM passages WHERE material=?)',
      key,
    )

    this.db.run('DELETE FROM passages WHERE material=?', key)

    this.db.run('DELETE FROM materials WHERE key=?', key)
  }

  /** Delete source revisions and their passages atomically.
   * @param keys Stable local source keys.
   */
  remove(keys: string[]) {
    if (keys.length) {
      this.db.transaction(() => {
        for (const key of keys) {
          this.removeRows(key)
        }
      })
    }
  }

  /** Remove a document and any registered dependent types with the same ID.
   * @param reference Identity to remove from the local index.
   * @param relatedKinds Types of dependent passages registered by the source.
   */
  removeDocument(
    reference: RagReference<Kind>,
    relatedKinds: readonly Kind[] = [],
  ) {
    const key = ragDocumentKey(reference)

    if (!relatedKinds.length) {
      this.remove([key])

      return
    }

    const prefixes = relatedKinds.map(
      (kind) => JSON.stringify([kind, reference.id]).slice(0, -1) + ',',
    )
    const related = [...this.revisions().keys()].filter((candidate) =>
      prefixes.some((prefix) => candidate.startsWith(prefix)),
    )

    this.remove([key, ...related])
  }

  /** Combine keyword and cosine candidates using reciprocal rank fusion.
   * @param query The original conversation question.
   * @param vector Normalized embedding of the same question.
   * @param limit Maximum number of distinct candidates returned to the caller.
   */
  search(query: string, vector: Float32Array, limit = 6) {
    const expression = [...ragQueryTerms(query)]
      .slice(0, 24)
      .map((term) => '"' + ragWords(term).join(' ') + '"')
      .join(' OR ')
    const queryVector = vectorBlob(vector)
    const semantic = this.db
      .all<{ rowid: number; distance: number }>(
        'SELECT rowid,distance FROM vectors WHERE embedding MATCH ? AND k=24 ORDER BY distance',
        queryVector,
      )
      .filter(({ distance }) => distance <= 0.23)
    const keyword = expression
      ? this.db.all<{ rowid: number }>(
          'SELECT rowid FROM keywords WHERE keywords MATCH ? ORDER BY bm25(keywords) LIMIT 24',
          expression,
        )
      : []
    const scores = new Map<number, number>()
    const distances = new Map(
      semantic.map(({ rowid, distance }) => [rowid, distance]),
    )

    for (const matches of [semantic, keyword]) {
      matches.forEach(({ rowid }, rank) =>
        scores.set(rowid, (scores.get(rowid) ?? 0) + 1 / (60 + rank)),
      )
    }

    const seen = new Set<string>()

    return [...scores]
      .sort((a, b) => b[1] - a[1])
      .map(([rowid]): RagCandidate<Kind> => {
        const { path, indexedWords, ...passage } = this.db.get<
          PassageRow<Kind>
        >(
          `SELECT passages.*, keywords.words AS indexedWords
           FROM passages JOIN keywords ON keywords.rowid=passages.rowid
           WHERE passages.rowid=?`,
          rowid,
        )!

        const [original, searchTerms] = indexedWords.split('\n', 2)
        const distance =
          distances.get(rowid) ??
          (searchTerms
            ? this.db.get<{ distance: number }>(
                'SELECT vec_distance_cosine(embedding, ?) AS distance FROM vectors WHERE rowid=?',
                queryVector,
                rowid,
              )?.distance
            : undefined)

        return {
          ...passage,
          path: path ?? undefined,
          indexedWords: original,
          searchTerms,
          distance,
        }
      })
      .filter((passage) => {
        const key = ragPassageKey(passage)

        if (seen.has(key)) {
          return false
        }

        seen.add(key)

        return true
      })
      .slice(0, limit)
  }

  /** Release the on-disk index. */
  close() {
    this.db.close()
  }
}

/** Pad supported embeddings to the stored width while preserving cosine distance.
 * @param vector Values produced by the selected model.
 */
function vectorBlob(vector: Float32Array) {
  const padded = new Float32Array(1024)

  padded.set(vector)

  return new Uint8Array(padded.buffer)
}
