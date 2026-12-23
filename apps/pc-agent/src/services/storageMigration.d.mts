export interface StorageMigrationPlan {
  source: string
  current: string
  parent: string
  target: string
  required?: number
  targetIdentity?: { dev: number; ino: number }
  free: number
  id: string
  staged?: {
    identity: { dev: number; ino: number }
    files: unknown[]
  }
}

export interface StorageMigrationProgress {
  id: string
  target: string
  phase: 'scanning' | 'copying' | 'cancelling' | 'switching'
  copied?: number
  total?: number
  copiedBytes?: number
  bytes?: number
}

interface StorageMigrationResult {
  id?: string
  status: 'completed' | 'failed' | 'cancelled'
  target: string
  message: string
  retained?: string
  deletion?: { id: string; status: 'completed' | 'failed'; message?: string }
}

export interface StorageBackupDeletionPlan {
  id: string
  source: string
  retained: string
  current: string
  identity: { dev: number; ino: number }
  operationId: string
}

export function storageStatus(source?: string): Promise<{
  current: string
  free: number
  total: number
  low: boolean
  last?: StorageMigrationResult
}>

export function prepareStorageMigration(
  selected: unknown,
  source?: string,
  includeRequired?: boolean,
): Promise<StorageMigrationPlan>

export function stageStorageMigration(
  plan: StorageMigrationPlan,
  progress: (
    progress: Required<
      Pick<
        StorageMigrationProgress,
        'copied' | 'total' | 'copiedBytes' | 'bytes'
      >
    >,
  ) => void,
  signal?: AbortSignal,
): Promise<StorageMigrationPlan>

export function discardStorageStage(plan: StorageMigrationPlan): Promise<void>

export function recordStorageMigrationFailure(
  plan: StorageMigrationPlan,
  phase: string,
  cause: unknown,
): Promise<StorageMigrationResult>

export function recordStorageMigrationCancelled(
  plan: StorageMigrationPlan,
): Promise<void>

export function migrateStoppedStorage(
  plan: StorageMigrationPlan,
): Promise<StorageMigrationResult>

export function prepareStorageBackupDeletion(
  id: unknown,
  source?: string,
): Promise<StorageBackupDeletionPlan>

export function deleteMigrationBackup(
  plan: StorageBackupDeletionPlan,
  releaseFiles?: (retained: string) => Promise<void>,
): Promise<void>

export function recordBackupDeletionFailure(
  plan: StorageBackupDeletionPlan,
  cause: unknown,
): Promise<void>
