export const embeddingModel: string
export const embeddingRevision: string
export const embeddingRepository: string
export const embeddingFiles: Readonly<Record<string, readonly [number, string]>>
export interface EmbeddingModel {
  id: string
  revision: string
  files: typeof embeddingFiles
  dimensions: number
}
export const embeddingModels: readonly EmbeddingModel[]
export function verifyEmbeddingFile(
  file: string,
  fingerprint: readonly [number, string],
): Promise<void>
export function downloadEmbeddingModel(
  model: EmbeddingModel,
  directory: string,
  progress?: (percent: number) => void,
): Promise<void>
