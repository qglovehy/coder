import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import {
  MESSAGE_CHUNK_SIZE,
  MESSAGE_MAX_LENGTH,
} from '@coder/protocol/messageChunks'

/** 每次只写入一块，等待写出后继续，避免大快照触发缓冲断线。 */
export class MessageSender {
  private queue: { data: string; id: string; offset: number }[] = []
  private bytes = 0
  private writing = false

  /** 绑定已协商分块能力的连接。
   * @param socket 已认证客户端连接。
   */
  constructor(private socket: WebSocket) {
    socket.once('close', () => {
      this.queue = []

      this.bytes = 0
    })
  }

  /** 保持响应与事件的原有顺序，并限制慢客户端的排队内存。
   * @param data 完整业务 JSON。
   */
  send(data: string) {
    const bytes = Buffer.byteLength(data)

    if (
      data.length > MESSAGE_MAX_LENGTH ||
      this.bytes + bytes > 128 * 1024 * 1024
    ) {
      this.socket.close(1013, 'Message queue limit exceeded')

      return
    }

    this.queue.push({ data, id: randomUUID(), offset: 0 })

    this.bytes += bytes

    this.drain()
  }

  /** 写出队首的下一块；回调后让出事件循环以处理心跳和新请求。 */
  private drain() {
    if (this.writing || this.socket.readyState !== WebSocket.OPEN) {
      return
    }
    const entry = this.queue[0]

    if (!entry) {
      return
    }
    const chunked = entry.data.length > MESSAGE_CHUNK_SIZE
    const data = chunked
      ? JSON.stringify({
          type: 'transport.chunk',
          id: entry.id,
          index: entry.offset / MESSAGE_CHUNK_SIZE,
          total: Math.ceil(entry.data.length / MESSAGE_CHUNK_SIZE),
          data: entry.data.slice(
            entry.offset,
            entry.offset + MESSAGE_CHUNK_SIZE,
          ),
        })
      : entry.data

    this.writing = true

    this.socket.send(data, (error) => {
      this.writing = false

      if (error) {
        this.socket.terminate()

        return
      }

      entry.offset += MESSAGE_CHUNK_SIZE

      if (entry.offset >= entry.data.length && this.queue[0] === entry) {
        this.queue.shift()

        this.bytes -= Buffer.byteLength(entry.data)
      }

      setImmediate(() => this.drain())
    })
  }
}
