export interface RagReference<Kind extends string = string> {
  id: string
  kind: Kind
  path?: string
}

export interface RagChunkPlan {
  version: number
  hash: string
  cuts: number[]
}

export interface RagDocument<
  Kind extends string = string,
> extends RagReference<Kind> {
  title: string
  date: string
  category: string
  text: string
  tags?: readonly string[]
  chunkPlan?: RagChunkPlan
}

export interface RagSearchPassage {
  text: string
  terms?: readonly string[]
}

/** Original storage and scope supplied by an adapter. RAG owns the derived index. */
export interface RagSource<Kind extends string = string> {
  directory: () => string
  documents: () => AsyncIterable<RagDocument<Kind>>
  original?: (reference: RagReference<Kind>) => RagDocument<Kind> | undefined
  ignoreChunkPlan?: () => boolean
  searchTerms?: () =>
    | ((document: RagDocument<Kind>) => Promise<readonly string[] | undefined>)
    | undefined
  relatedKinds?: Partial<Record<Kind, readonly Kind[]>>
  available?: () => boolean
}

export interface RagMatch<Kind extends string> extends RagReference<Kind> {
  title: string
  date: string
  number: number
  excerpt: string
}

export interface RagActivity<Kind extends string> {
  stage: 'searching' | 'found' | 'empty' | 'indexing' | 'failed'
  partial?: boolean
  citations?: RagMatch<Kind>[]
}

/** Keep persisted document identities compatible across index revisions.
 * @param reference Identity reported by the data source.
 */
export function ragDocumentKey(reference: RagReference) {
  return JSON.stringify([reference.kind, reference.id, reference.path ?? ''])
}

/** Normalize optional tags before indexing and fingerprinting.
 * @param tags Labels supplied by the data source.
 */
export function ragTags(tags: readonly string[] = []) {
  return [
    ...new Set(tags.map((tag) => tag.normalize('NFKC').trim().toLowerCase())),
  ]
    .filter(Boolean)
    .sort()
}
