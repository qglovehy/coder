import { EventEmitter } from 'node:events'
import type { Writable } from 'node:stream'

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class CodexRpcClient extends EventEmitter {
  private id = 0
  private pending = new Map<number, PendingRequest>()
  private input?: Writable

  /** 丢弃超限行，只结束能从 JSON-RPC 信封确认的请求。
   * @param head 响应开头的有限字符。
   * @param tail 响应结尾的有限字符。
   */
  rejectOversized(head: string, tail: string) {
    const first = new RegExp(
      '^\\s*\\{\\s*(?:"jsonrpc"\\s*:\\s*"2\\.0"\\s*,\\s*)?"id"\\s*:\\s*(\\d+)\\s*,\\s*"(?:result|error)"\\s*:',
    ).exec(head)
    const last = new RegExp(
      '^\\s*\\{\\s*(?:"jsonrpc"\\s*:\\s*"2\\.0"\\s*,\\s*)?"(?:result|error)"\\s*:',
    ).test(head)
      ? new RegExp(',\\s*"id"\\s*:\\s*(\\d+)\\s*\\}\\s*$').exec(tail)
      : undefined
    const id = Number((first ?? last)?.[1])
    const pending = this.pending.get(id)
    const error = new Error('该会话的 Codex 响应过大，请尝试加载更少的历史')

    error.name = 'CodexResponseTooLarge'

    if (pending) {
      clearTimeout(pending.timer)

      this.pending.delete(id)

      pending.reject(error)
    } else {
      this.emit('protocolError', error)
    }
  }

  /**
   * 绑定 Codex 的标准输入。
   * @param input Codex 子进程的可写标准输入流。
   */
  attachInput(input: Writable) {
    this.input = input
  }

  /**
   * 发送请求并等待结果，超时后释放请求。
   * @param method Codex 请求或通知的方法名称。
   * @param params 发送给 Codex 的方法参数。
   */
  request<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = ++this.id
      const timer = setTimeout(() => {
        this.pending.delete(id)

        reject(new Error('Codex 请求超时，请重新连接'))
      }, 30000)

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      })

      try {
        this.write({ id, method, params })
      } catch (error) {
        clearTimeout(timer)

        this.pending.delete(id)

        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  /**
   * 发送无需响应的通知。
   * @param method Codex 请求或通知的方法名称。
   * @param params 发送给 Codex 的方法参数。
   */
  notify(method: string, params: unknown = {}) {
    this.write({ method, params })
  }

  /**
   * 回答由 Codex 发起的审批请求。
   * @param id 要处理的请求、审批或模型标识。
   * @param result 返回给 Codex 的业务结果。
   */
  respond(id: string | number, result: unknown) {
    this.write({ id, result })
  }

  /**
   * 拒绝当前客户端无法处理的服务器请求。
   * @param id 要处理的请求、审批或模型标识。
   * @param message 业务消息或向调用方展示的错误文案。
   */
  rejectRequest(id: string | number, message: string) {
    this.write({ id, error: { code: -32601, message } })
  }

  /**
   * 写入一行 JSON 协议数据。
   * @param message 业务消息或向调用方展示的错误文案。
   */
  private write(message: unknown) {
    if (!this.input || this.input.destroyed) {
      throw new Error('Codex 进程未连接')
    }

    this.input.write(JSON.stringify(message) + '\n')
  }

  /**
   * 解析响应、通知和服务器请求。
   * @param line Codex 标准输出中一行完整的 JSON 数据。
   */
  handleLine(line: string) {
    let message: {
      id?: number
      method?: string
      params?: unknown
      result?: unknown
      error?: { message?: string }
    }

    try {
      message = JSON.parse(line)
    } catch {
      this.emit('protocolError', new Error('Codex 返回了无效 JSON'))

      return
    }

    if (message.method) {
      if (message.id !== undefined) {
        this.emit('serverRequest', message)
      } else {
        this.emit('notification', message.method, message.params)
      }

      return
    }

    const pending =
      message.id === undefined ? undefined : this.pending.get(message.id)

    if (!pending) {
      return
    }

    clearTimeout(pending.timer)

    this.pending.delete(message.id!)

    if (message.error) {
      pending.reject(new Error(message.error.message || 'Codex 请求失败'))
    } else {
      pending.resolve(message.result)
    }
  }

  /**
   * 进程退出时立即结束所有等待中的请求。
   * @param reason 向调用方展示的失败原因。
   */
  dispose(reason = 'Codex 进程已退出') {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)

      pending.reject(new Error(reason))
    }

    this.pending.clear()

    this.input = undefined
  }
}
