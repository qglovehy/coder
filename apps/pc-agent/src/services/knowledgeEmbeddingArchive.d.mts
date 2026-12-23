import type { EmbeddingModel } from './knowledgeEmbeddingFiles.mjs'
import type { RuntimeArtifact } from './embeddingRuntimePackages.mjs'
export function extractEmbeddingArchive(
  archive: string,
  destination: string,
  target: string,
): Promise<{ model: EmbeddingModel; artifacts: RuntimeArtifact[] }>
