/** 分块只在认证时协商启用，旧客户端继续接收原有业务消息。 */
export const MESSAGE_CHUNK_SIZE = 8192
export const MESSAGE_MAX_LENGTH = 32 * 1024 * 1024

export interface MessageChunk {
  type: 'transport.chunk'
  id: string
  index: number
  total: number
  data: string
}

/** 按顺序组装一个连接内的大消息，限制内存并拒绝缺块或交错消息。 */
export class MessageChunks {
  private current?: {
    id: string
    total: number
    parts: string[]
    length: number
  }

  /** 清理断线前未完成的正文。 */
  clear() {
    this.current = undefined
  }

  /** 接收一块正文；最后一块到达后返回完整 JSON。
   * @param chunk 已解析的传输帧。
   */
  accept(chunk: MessageChunk): string | undefined {
    if (
      typeof chunk.id !== 'string' ||
      !Number.isInteger(chunk.index) ||
      !Number.isInteger(chunk.total) ||
      chunk.total < 1 ||
      chunk.total > Math.ceil(MESSAGE_MAX_LENGTH / MESSAGE_CHUNK_SIZE) ||
      typeof chunk.data !== 'string' ||
      chunk.data.length > MESSAGE_CHUNK_SIZE
    ) {
      throw new Error('会话传输分块无效')
    }

    if (!this.current && chunk.index === 0) {
      this.current = { id: chunk.id, total: chunk.total, parts: [], length: 0 }
    }
    const current = this.current

    if (
      !current ||
      current.id !== chunk.id ||
      current.total !== chunk.total ||
      current.parts.length !== chunk.index ||
      current.length + chunk.data.length > MESSAGE_MAX_LENGTH
    ) {
      throw new Error('会话传输分块顺序无效')
    }

    current.parts.push(chunk.data)

    current.length += chunk.data.length

    if (current.parts.length === current.total) {
      this.clear()

      return current.parts.join('')
    }

    return undefined
  }
}
