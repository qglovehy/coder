import { fork, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { createInterface } from 'node:readline'
import type { CliProvider } from '@coder/protocol/apiConnections'

/** 读取内部服务端口，避免与公开入口或其他服务冲突。
 * @param value 配置端口或缺省值。
 * @param label 环境变量名称。
 * @param occupied 已分配的端口。
 */
export function managedCliPort(
  value: string,
  label: string,
  occupied: number[],
) {
  const port = Number(value)

  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    occupied.includes(port)
  ) {
    throw new Error(label + ' 必须是独立的有效端口')
  }

  return port
}

/** 在原电脑代理生命周期中管理一个独立 CLI 状态服务。 */
export class ManagedCliService extends EventEmitter {
  private child?: ChildProcess
  private ready = false
  private stopped = false
  private failure: string

  /** 指定服务入口和私有环境，不改变手机的公开连接。
   * @param provider 独立服务的 CLI 标识。
   * @param entry 服务启动文件的绝对路径。
   * @param environment 此服务的端口、口令及继承环境。
   * @param startupTimeoutMs 本地服务就绪的等待上限，默认兼顾慢速电脑和虚拟机冷启动。
   * @param secrets 自定义接入需要从子进程日志中隐藏的密钥。
   */
  constructor(
    readonly provider: CliProvider,
    private entry: string,
    private environment: NodeJS.ProcessEnv,
    private startupTimeoutMs = 60000,
    private secrets: string[] = [],
  ) {
    super()

    this.failure = provider + ' 服务正在启动'
  }

  /** 返回尚未准备好的服务原因，阻止连接其他占用该端口的进程。 */
  unavailable() {
    return this.ready ? '' : this.failure || this.provider + ' 服务未就绪'
  }

  /** 尚未启动和已主动停止的接入均可按需拉起。 */
  get dormant() {
    return !this.child || (this.stopped && this.exited)
  }

  /** 子代理已完成握手且进程仍存在。 */
  get running() {
    return this.ready && !this.exited
  }

  /** 已退出的子进程允许在下一次用户请求时重新创建。 */
  get exited() {
    return Boolean(
      this.child &&
      (!this.child.pid ||
        this.child.exitCode !== null ||
        this.child.signalCode !== null),
    )
  }

  /** 启动服务并等待本子进程的监听确认，失败不关闭其他 CLI。 */
  async start() {
    if (
      this.child &&
      (!this.child.pid ||
        this.child.exitCode !== null ||
        this.child.signalCode !== null)
    ) {
      this.child = undefined

      this.stopped = false
    }

    if (this.child || this.stopped) {
      throw new Error('CLI 状态服务不能重复启动')
    }

    const child = fork(this.entry, [], {
      execArgv: ['--import', 'tsx'],
      env: this.environment,
      // stdout 含连接口令，保持关闭；启动错误交给父代理已有的私有日志。
      stdio: [
        'ignore',
        'ignore',
        this.secrets.length ? 'pipe' : 'inherit',
        'ipc',
      ],
      windowsHide: true,
    })

    this.child = child

    if (child.stderr && this.secrets.length) {
      createInterface({ input: child.stderr }).on('line', (line: string) => {
        let safe = line

        for (const secret of this.secrets) {
          safe = safe.replaceAll(secret, '[密钥已隐藏]')
        }

        console.error(safe)
      })
    }

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.failure =
          this.provider + ' 状态服务启动超时，请检查独立配置并重启电脑代理'

        reject(new Error(this.failure))

        this.stop()
      }, this.startupTimeoutMs)

      child.on('message', (value) => {
        if (
          value &&
          typeof value === 'object' &&
          'type' in value &&
          value.type === 'cli.ready' &&
          !this.stopped
        ) {
          this.ready = true

          this.failure = ''

          clearTimeout(timeout)

          resolve()
        }
      })

      child.once('error', (cause) => {
        this.ready = false

        this.failure = this.provider + ' 状态服务启动失败：' + cause.message

        clearTimeout(timeout)

        reject(new Error(this.failure))

        this.emit('unavailable', this.failure)
      })

      child.once('exit', (code, signal) => {
        this.ready = false

        if (!this.stopped) {
          this.failure =
            this.provider +
            ' 状态服务已退出（' +
            (signal || code || 0) +
            '），请检查独立配置并重启电脑代理'

          this.emit('unavailable', this.failure)
        }

        clearTimeout(timeout)

        reject(new Error(this.failure))
      })
    })
  }

  /** 通过 IPC 通知服务清理，超时仅终止本实例拥有的进程树。 */
  stop() {
    if (this.stopped) {
      return
    }

    this.stopped = true

    this.ready = false
    const child = this.child

    if (!child || child.exitCode !== null || !child.pid) {
      return
    }

    if (child.connected) {
      child.disconnect()
    }

    const timeout = setTimeout(() => {
      if (child.exitCode !== null || !child.pid) {
        return
      }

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
    }, 5000)

    timeout.unref()

    child.once('exit', () => clearTimeout(timeout))
  }

  /** 等待正常退出，超时后终止本服务的进程。 */
  async stopAndWait() {
    this.stop()

    const child = this.child
    const timeout = setTimeout(() => {
      if (!this.exited) {
        child?.kill('SIGKILL')
      }
    }, 8000)

    try {
      await this.waitForExit()
    } finally {
      clearTimeout(timeout)
    }
  }

  /** 等待本服务操作系统进程完成退出，供关闭和测试清理使用。 */
  async waitForExit() {
    if (
      this.child &&
      this.child.pid &&
      this.child.exitCode === null &&
      this.child.signalCode === null
    ) {
      await once(this.child, 'exit')
    }
  }
}
