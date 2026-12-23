import type { Server } from 'node:http'

export interface RelayOptions {
  secret: string
  host?: string
  port?: number
  maxClients?: number
  logger?: (
    level: string,
    event: string,
    details: Record<string, unknown>,
  ) => void
}

/** 创建独立部署的 WebSocket 中转服务。
 * @param options 服务器监听、注册密钥和连接限制。
 */
export function createRelay(options: RelayOptions): {
  server: Server
  stats: () => { computers: number; connections: number; bufferedBytes: number }
  listen: () => Promise<number>
  close: () => Promise<void>
}
