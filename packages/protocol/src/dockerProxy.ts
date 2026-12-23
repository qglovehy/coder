export interface DockerProxyConfiguration {
  enabled: boolean
  subscription: string
  fileName?: string
  nodes?: string[]
  selectedNode?: string
  restartRequired?: boolean
  runtimeError?: string
}
