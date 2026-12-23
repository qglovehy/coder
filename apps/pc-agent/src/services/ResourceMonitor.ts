import { writePrivateJson } from './privateJson'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  defaultResourceMonitor,
  maxResourceInterval,
  minResourceInterval,
  validResourceMonitor,
  type RemoteResourceProcesses,
  type RemoteSessionMemory,
  type ResourceMonitorStatus,
} from '@coder/protocol/computerMemory'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import { ComputerMemory } from './ComputerMemory'
import { installLinuxResourceDiagnostics } from './LinuxResourceDiagnostics'
import { ProcessMemory, type SessionProcess } from './ProcessMemory'

type ActiveSessionProcess = Omit<RemoteSessionMemory, 'memory'> & {
  process: SessionProcess | null
}

/** 保存电脑级监控设置，并统一启停读取与 Linux 资源日志。 */
export class ResourceMonitor {
  private state?: ResourceMonitorStatus
  private memory?: ComputerMemory
  private processes?: ProcessMemory
  private pendingProcesses?: Promise<RemoteResourceProcesses | null>
  private stopDiagnostics?: () => void

  /** 初始化可独立验证的存储和采集边界。
   * @param file 代理私有目录中的设置文件。
   * @param diagnostics 启动定时资源诊断的接口。
   * @param memoryFactory 创建共享快照读取器的接口。
   */
  constructor(
    private file = join(privateConfigDirectory(), 'resource-monitor.json'),
    private diagnostics = installLinuxResourceDiagnostics,
    private memoryFactory = (interval: number) =>
      new ComputerMemory(undefined, undefined, undefined, undefined, interval),
  ) {}

  /** 读取同一台电脑共享的监控开关和间隔。 */
  status() {
    if (!this.state) {
      try {
        const value: unknown = JSON.parse(readFileSync(this.file, 'utf8'))

        if (!validResourceMonitor(value)) {
          throw new Error('监控开关或读取间隔无效')
        }

        this.state = value
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new Error('无法读取资源监控设置', { cause: error })
        }

        this.state = { ...defaultResourceMonitor }
      }
    }

    return { ...this.state }
  }

  /** 默认开启诊断，关闭时无需创建采集器。 */
  start() {
    const status = this.status()

    if (status.enabled && !this.memory) {
      const interval = status.intervalSeconds * 1000
      const processes = new ProcessMemory(interval)

      this.memory = this.memoryFactory(interval)

      this.processes = processes

      this.stopDiagnostics = this.diagnostics(interval, undefined, {
        readProcesses: async () => (await processes.read())?.ranking ?? null,
      })
    }
  }

  /** 先原子保存设置，再更新采集过程。
   * @param value 客户端提交的开关和采集间隔。
   */
  configure(value: unknown) {
    if (!validResourceMonitor(value)) {
      throw new Error(
        `资源监控间隔须为 ${minResourceInterval} 至 ${maxResourceInterval} 秒之间的整数`,
      )
    }
    const { enabled, intervalSeconds } = value
    const current = this.status()

    if (
      enabled === current.enabled &&
      intervalSeconds === current.intervalSeconds
    ) {
      return current
    }
    const next = { enabled, intervalSeconds }

    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })

    writePrivateJson(this.file, next)

    this.state = next

    this.stop()

    this.start()

    return this.status()
  }

  /** 关闭后不会查询任何资源指标。 */
  read() {
    this.start()

    return this.memory?.read() ?? null
  }

  /** 将已在运行的会话对应到同一份进程快照。
   * @param activeSessions 读取统一工作区中的活动会话和运行时 PID。
   */
  async readProcesses(
    activeSessions?: () => Promise<ActiveSessionProcess[]>,
  ): Promise<RemoteResourceProcesses | null> {
    this.start()
    const reader = this.processes

    if (!reader) {
      return null
    }

    if (this.pendingProcesses) {
      return this.pendingProcesses
    }
    const pending = Promise.all([reader.read(), activeSessions?.() ?? []])
      .then(([snapshot, sessions]) => {
        if (!snapshot || reader !== this.processes) {
          return null
        }

        return {
          ...snapshot.ranking,
          sessions: sessions.map(({ process, ...session }) => ({
            ...session,
            memory: process
              ? ProcessMemory.sessionMemory(snapshot, process)
              : null,
          })),
        }
      })
      .finally(() => {
        if (this.pendingProcesses === pending) {
          this.pendingProcesses = undefined
        }
      })

    this.pendingProcesses = pending

    return pending
  }

  /** 停止日志和正在读的硬件计数器。 */
  stop() {
    this.stopDiagnostics?.()

    this.memory?.stop()

    this.processes?.stop()

    this.stopDiagnostics = undefined

    this.memory = undefined

    this.processes = undefined

    this.pendingProcesses = undefined
  }
}
