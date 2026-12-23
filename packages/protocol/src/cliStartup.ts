import type { BuiltinCliProvider, CliProvider } from './apiConnections'

export interface CliStartupStatus {
  supported: boolean
  available: BuiltinCliProvider[]
  providers: BuiltinCliProvider[]
}

export interface CliRunningStatus extends CliStartupStatus {
  running: BuiltinCliProvider[]
  protected: BuiltinCliProvider[]
  current: CliProvider
}
