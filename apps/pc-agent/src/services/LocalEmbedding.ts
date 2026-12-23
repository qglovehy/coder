import { join } from 'node:path'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import { KnowledgeEmbedding } from './KnowledgeEmbedding'

let shared: { root: string; embedding: KnowledgeEmbedding } | undefined

/** Share one installed E5 pipeline between knowledge retrieval and agent memory in this process. */
export function localEmbedding() {
  const root = join(privateConfigDirectory(), 'tools', 'embedding-models')

  if (shared?.root !== root) {
    shared = { root, embedding: new KnowledgeEmbedding(root) }
  }

  return shared.embedding
}
