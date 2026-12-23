import type { ApiCliType } from './apiConnections'

export interface CliUpdateStatus {
  provider: ApiCliType
  progress?: number
  installed: boolean
  installable?: boolean
  current: string
  latest: string
  available: boolean
  updating: boolean
  restartRequired: boolean
  error: string
}
