export const knowledgeEmbeddingBytes = 768 * 1024 ** 2
export const knowledgeEmbeddingChunkBytes = 168 * 1024

export interface KnowledgeEmbeddingState {
  status:
    'missing' | 'uploading' | 'downloading' | 'installing' | 'ready' | 'failed'
  percent?: number
  error?: string
  active?: string
  installed?: string[]
  runtimeReady?: boolean
  phase?: 'model' | 'runtime'
}

export interface KnowledgeRetrievalActivity {
  stage: 'searching' | 'found' | 'empty' | 'indexing' | 'failed'
  partial?: boolean
  citations?: import('./personalKnowledge').KnowledgeCitation[]
}
