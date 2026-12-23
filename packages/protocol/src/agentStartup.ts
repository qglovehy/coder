export interface AgentStartupStatus {
  supported: boolean
  enabled: boolean
  busy: boolean
  mode: 'boot' | 'login'
  message: string
  error: string
}
