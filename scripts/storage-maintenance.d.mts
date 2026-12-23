export interface StorageItem {
  path: string
  bytes: number
}

export interface StorageResult {
  candidates: StorageItem[]
  deleted: StorageItem[]
  bytes: number
  errors: { path: string; message: string }[]
}

export interface StorageOptions {
  directory?: string
  now?: number
  apply?: boolean
  temporaryDirectory?: string
}

export function ownPackageStaging(directory: string): void
export function maintainStorage(
  options?: StorageOptions,
): Promise<StorageResult>
export function scheduleStorageMaintenance(options?: {
  directory?: string
  intervalMs?: number
  maintain?: typeof maintainStorage
  onResult?: (result: StorageResult) => void
  onError?: (error: Error) => void
}): () => void
