import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { resolveAgentCodexHome, resolveCodexBinary } from '../config/codex'
import { CodexRpcClient } from './CodexRpcClient'
import { JsonLineBuffer } from './JsonLineBuffer'
import { computerUseArguments } from '../config/computerUse'
import { pluginArguments } from '../../../../packages/plugin-harness/src/cli'

export class CodexProcess {
  process?: ChildProcessWithoutNullStreams
  private closed?: Promise<void>

  /** 返回仍在运行的共享 app-server PID。 */
  get pid() {
    const child = this.process

    return child?.exitCode === null && child.signalCode === null
      ? child.pid
      : undefined
  }

  /** 优先使用指定 CLI 和 PATH；Windows 也支持 Codex 桌面附带的 CLI。 */
  private resolveBinary() {
    return resolveCodexBinary()
  }

  /**
   * 启动本机 Codex，并通过标准输入输出传输 JSON。
   * @param rpc 用于标准输入输出通信的 Codex RPC 客户端。
   */
  start(rpc: CodexRpcClient) {
    this.process = spawn(
      this.resolveBinary(),
      [
        '--config',
        'cli_auth_credentials_store="file"',
        '--config',
        'thread_unload_delay_secs=0',
        ...computerUseArguments(),
        ...pluginArguments(),
        'app-server',
        '--listen',
        'stdio://',
      ],
      {
        stdio: 'pipe',
        windowsHide: true,
        env: { ...process.env, CODEX_HOME: resolveAgentCodexHome() },
      },
    )

    this.closed = new Promise((resolve) => this.process!.once('close', resolve))

    rpc.attachInput(this.process.stdin)

    this.process.stdout.setEncoding('utf8')

    const lines = new JsonLineBuffer(
      (line) => rpc.handleLine(line),
      undefined,
      (head, tail) => rpc.rejectOversized(head, tail),
    )

    this.process.stdout.on('data', (chunk) => {
      try {
        lines.push(chunk)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)

        rpc.dispose(message)

        rpc.emit('offline', message)

        this.stop()
      }
    })

    this.process.stdin.on('error', (error) => {
      rpc.dispose(error.message)

      rpc.emit('offline', error.message)
    })

    this.process.stderr.on('data', (data) => {
      console.error('[codex]', data.toString())
    })

    this.process.on('error', (error) => {
      rpc.dispose(error.message)

      rpc.emit('offline', error.message)
    })

    this.process.on('exit', (code, signal) => {
      rpc.dispose()

      const reason = 'Codex 进程已退出：' + (signal || code || 0)

      if (signal === 'SIGKILL' || (code !== null && code !== 0)) {
        console.warn(reason)
      }

      rpc.emit('offline', reason)
    })

    return this.process
  }

  /** 退出代理时停止它创建的 Codex 子进程。 */
  stop() {
    this.process?.kill()
  }

  /** 等待同一 app-server 的管道关闭，防止旧 RPC 事件交叉到下次启动。 */
  async stopAndWait() {
    const child = this.process
    const completed = this.closed

    if (!child || !completed) {
      return
    }
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000)

    child.kill()

    try {
      await completed
    } finally {
      clearTimeout(timeout)
    }
  }
}
