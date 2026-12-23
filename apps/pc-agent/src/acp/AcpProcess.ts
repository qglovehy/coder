import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import type { AcpConfiguration, AcpDriver } from './types'

export type AcpFrame = Record<string, unknown>
export type RpcId = string | number
interface PendingRequest {
  resolve: (result: AcpFrame) => void
  reject: (cause: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

/** 对不可信的 ACP 字段执行对象检查。
 * @param value CLI 或手机提供的任意值。
 */
export function acpObject(value: unknown): AcpFrame {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as AcpFrame)
    : {}
}

/** 管理单个 ACP 子进程、JSON 行和双向请求生命周期。 */
export class AcpProcess extends EventEmitter {
  readonly exited: Promise<void>
  private child?: ChildProcessWithoutNullStreams
  private pending = new Map<number, PendingRequest>()
  private sequence = 0
  private stopped = false

  /** 返回当前会话 CLI 的存活 PID。 */
  get pid() {
    const child = this.child

    return child?.exitCode === null && child.signalCode === null
      ? child.pid
      : undefined
  }

  /** 启动配置归属的 CLI，不经过 shell。
   * @param configuration ACP 的独立启动配置。
   * @param cwd 本次会话的实际项目目录。
   * @param driver CLI 的标识和 ACP 启动参数。
   */
  constructor(
    configuration: AcpConfiguration,
    cwd: string,
    private driver: AcpDriver,
  ) {
    super()

    const child = spawn(
      configuration.binary,
      [...configuration.binaryArgs, ...driver.args],
      {
        cwd,
        env: configuration.environment,
        stdio: 'pipe',
        windowsHide: true,
      },
    )

    this.child = child

    this.exited = new Promise((resolve) => child.once('close', () => resolve()))

    child.stdout.setEncoding('utf8')
    let buffered = ''

    child.stdout.on('data', (chunk: string) => {
      try {
        buffered += chunk
        let boundary = buffered.indexOf('\n')

        while (boundary >= 0) {
          if (boundary > 16 * 1024 * 1024) {
            throw new Error(`${this.driver.label} ACP 单行响应超过上限`)
          }

          const line = buffered.slice(0, boundary).trim()

          buffered = buffered.slice(boundary + 1)

          if (line) {
            this.receive(JSON.parse(line))
          }

          boundary = buffered.indexOf('\n')
        }

        if (buffered.length > 16 * 1024 * 1024) {
          throw new Error(`${this.driver.label} ACP 响应超过缓冲上限`)
        }
      } catch (cause) {
        this.close(
          cause instanceof Error
            ? cause.message
            : `${this.driver.label} ACP 响应格式错误`,
        )
      }
    })

    // stderr 可能包含项目内容或登录信息，仅排空，不向手机转发。
    child.stderr.resume()

    child.stdin.on('error', (cause) =>
      this.close(`${this.driver.label} 输入失败：` + cause.message),
    )

    child.once('error', (cause) =>
      this.close(`${this.driver.label} 启动失败：` + cause.message),
    )

    child.once('exit', (code, signal) =>
      this.close(`${this.driver.label} 进程已退出（` + (signal || code) + '）'),
    )
  }

  /** 验证协议消息，再区分响应、通知和代理端请求。
   * @param value 完整 JSON 行解析结果。
   */
  private receive(value: unknown) {
    const frame = acpObject(value)

    if (frame.jsonrpc !== '2.0') {
      throw new Error(`${this.driver.label} ACP 协议版本无效`)
    }

    if (typeof frame.method === 'string') {
      if (typeof frame.id === 'string' || typeof frame.id === 'number') {
        this.emit('request', frame.id, frame.method, acpObject(frame.params))
      } else {
        this.emit('notification', frame.method, acpObject(frame.params))
      }

      return
    }

    const pending =
      typeof frame.id === 'number' ? this.pending.get(frame.id) : undefined

    if (!pending) {
      return
    }

    clearTimeout(pending.timer)

    this.pending.delete(frame.id as number)

    if (frame.error) {
      pending.reject(
        new Error(
          String(
            acpObject(frame.error).message || `${this.driver.label} 请求失败`,
          ),
        ),
      )
    } else {
      pending.resolve(acpObject(frame.result))
    }
  }

  /** 写入一行协议消息，拒绝关闭后的发送和过大的积压。
   * @param frame ACP JSON-RPC 消息。
   */
  private send(frame: AcpFrame) {
    if (this.stopped || !this.child?.stdin.writable) {
      throw new Error(`${this.driver.label} ACP 连接已关闭`)
    }

    if (this.child.stdin.writableLength > 16 * 1024 * 1024) {
      throw new Error(`${this.driver.label} 输入积压过多，请稍后重试`)
    }

    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
  }

  /** 发送有独立 ID 的请求；长时间交互由取消操作结束。
   * @param method ACP 方法名。
   * @param params 方法参数。
   * @param timeoutMs 超时毫秒数，0 表示等待任务完成或显式取消。
   */
  request(
    method: string,
    params: AcpFrame,
    timeoutMs = 30000,
  ): Promise<AcpFrame> {
    if (this.pending.size >= 128) {
      return Promise.reject(new Error(`${this.driver.label} 并发请求过多`))
    }

    const id = ++this.sequence

    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.close(
                `${this.driver.label} ` +
                  method +
                  ' 请求超时，请确认电脑 CLI 和登录状态',
              )
            }, timeoutMs)
          : undefined

      this.pending.set(id, { resolve, reject, timer })

      try {
        this.send({ id, method, params })
      } catch (cause) {
        clearTimeout(timer)

        this.pending.delete(id)

        reject(cause)
      }
    })
  }

  /** 发送不要求响应的会话控制通知。
   * @param method ACP 通知名。
   * @param params 方法参数。
   */
  notify(method: string, params: AcpFrame) {
    this.send({ method, params })
  }

  /** 回复代理端权限请求或明确拒绝未支持的方法。
   * @param id 原请求标识，保留字符串或数字类型。
   * @param result 请求的协议结果。
   * @param unsupported 是否返回方法不支持错误。
   */
  respond(id: RpcId, result: AcpFrame, unsupported = false) {
    this.send(
      unsupported
        ? {
            id,
            error: { code: -32601, message: 'Client method not supported' },
          }
        : { id, result },
    )
  }

  /** 释放所有等待者并只终止本实例启动的进程树。
   * @param reason 可以展示给用户的结束原因。
   */
  close(reason = `${this.driver.label} ACP 连接已关闭`) {
    if (this.stopped) {
      return
    }

    this.stopped = true

    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)

      pending.reject(new Error(reason))
    }

    this.pending.clear()
    const child = this.child

    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') {
        const killer = spawn(
          'taskkill',
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        )

        killer.once('error', () => child.kill())
      } else {
        child.kill('SIGTERM')
      }
    }

    this.emit('closed', reason)
  }
}
