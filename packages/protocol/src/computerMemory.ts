import type { CliProvider } from './apiConnections'

export interface RemoteMemory {
  scope?: 'host' | 'container'
  osName?: string
  host?: RemoteMemory
  totalBytes: number
  availableBytes: number
  bandwidth: {
    readBytesPerSecond: number
    writeBytesPerSecond: number
    source: 'linux-perf' | 'intel-pcm' | 'exporter'
  } | null
  network: {
    receivedBytes: number
    sentBytes: number
    downloadBytesPerSecond: number | null
    uploadBytesPerSecond: number | null
  } | null
  updatedAt: number
}

export interface RemoteMemoryProcess {
  pid: number
  name: string
  rssBytes: number
}

export interface RemoteProcessMemory {
  serverTop?: RemoteMemoryProcess[] | null
  hostTop: RemoteMemoryProcess[]
  coderTop: RemoteMemoryProcess[] | null
  treeRssBytes: number | null
  treeProcessCount: number | null
  updatedAt: number
}

export interface RemoteSessionMemory {
  threadId: string
  title: string
  provider: CliProvider
  memory: {
    pid: number
    rssBytes: number
    scope: 'tree' | 'process' | 'shared'
  } | null
}

export interface RemoteResourceProcesses extends RemoteProcessMemory {
  sessions: RemoteSessionMemory[]
}

export interface ResourceMonitorStatus {
  enabled: boolean
  intervalSeconds: number
}

export const defaultResourceMonitor = { enabled: true, intervalSeconds: 30 }
export const minResourceInterval = 1
export const maxResourceInterval = 300

/** 验证可持久化或经连接提交的资源监控配置。
 * @param value 服务端或客户端传入的监控设置。
 */
export function validResourceMonitor(
  value: unknown,
): value is ResourceMonitorStatus {
  const config = value as Partial<ResourceMonitorStatus> | null

  return (
    typeof config?.enabled === 'boolean' &&
    typeof config.intervalSeconds === 'number' &&
    Number.isInteger(config.intervalSeconds) &&
    config.intervalSeconds >= minResourceInterval &&
    config.intervalSeconds <= maxResourceInterval
  )
}
