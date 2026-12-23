import { execFile } from 'node:child_process'
import { watchFile, unwatchFile, type Stats } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { RemoteBattery } from '@coder/protocol/remote'

export const BATTERY_POLL_INTERVAL = 60_000
const execute = promisify(execFile)
const powerCommand = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$power = [System.Windows.Forms.SystemInformation]::PowerStatus
[pscustomobject]@{
  percent = [Math]::Round($power.BatteryLifePercent * 100)
  flags = [int]$power.BatteryChargeStatus
  ac = [int]$power.PowerLineStatus
} | ConvertTo-Json -Compress
`

/** 将 Windows 电源字段转换为快照，保留无电池和未知状态。
 * @param raw Windows GetSystemPowerStatus 对应的原始字段。
 * @param updatedAt 采集完成的时间戳。
 */
export function normalizeWindowsBattery(
  raw: { percent: number; flags: number; ac: number },
  updatedAt = Date.now(),
): RemoteBattery {
  const noBattery = raw.flags !== 255 && (raw.flags & 128) !== 0
  const percent =
    !noBattery &&
    Number.isInteger(raw.percent) &&
    raw.percent >= 0 &&
    raw.percent <= 100
      ? raw.percent
      : null

  return {
    status: noBattery
      ? 'no-battery'
      : percent === null
        ? 'unknown'
        : 'available',
    percent,
    charging: noBattery
      ? false
      : raw.flags === 255
        ? null
        : (raw.flags & 8) !== 0,
    pluggedIn: raw.ac === 1 ? true : raw.ac === 0 ? false : null,
    updatedAt,
  }
}

/** 在 Windows 隐藏窗口读取系统电源状态，不依赖当前桌面会话。 */
export async function readComputerBattery(): Promise<RemoteBattery> {
  if (process.platform !== 'win32') {
    return {
      status: 'unsupported',
      percent: null,
      charging: null,
      pluggedIn: null,
      updatedAt: Date.now(),
    }
  }
  const executable = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const { stdout } = await execute(
    executable,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(powerCommand, 'utf16le').toString('base64'),
    ],
    {
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 64 * 1024,
      encoding: 'utf8',
    },
  )
  const raw = JSON.parse(stdout.trim()) as {
    percent: number
    flags: number
    ac: number
  }

  if (
    !Number.isFinite(raw.percent) ||
    !Number.isInteger(raw.flags) ||
    raw.flags < 0 ||
    raw.flags > 255 ||
    ![0, 1, 255].includes(raw.ac)
  ) {
    throw new Error('Windows 返回了无效的电源状态')
  }

  return normalizeWindowsBattery(raw)
}

export class ComputerBattery {
  private snapshot?: RemoteBattery
  private pending?: Promise<RemoteBattery>
  private timer?: ReturnType<typeof setInterval>
  private stopPowerWatcher?: () => void
  private stopped = false

  /** 创建全电脑共用的电量采集器。
   * @param publish 向已认证客户端推送采集结果。
   * @param collect 系统采集函数，测试可注入设备状态。
   */
  constructor(
    private publish: (snapshot: RemoteBattery) => void,
    private collect = readComputerBattery,
  ) {}

  /** 立即采集并每分钟更新；桌宠可以提示同一采集器提前刷新。
   * @param powerSignalPath 可选的原生窗口电源变化信号文件。
   */
  start(powerSignalPath?: string) {
    if (this.timer) {
      return
    }

    this.stopped = false

    void this.read()

    if (powerSignalPath) {
      const onPowerChange = (current: Stats) => {
        if (current.nlink === 0) {
          return
        }

        // The in-flight read may have sampled just before the power event.
        void Promise.resolve(this.pending).then(() => {
          if (!this.stopped) {
            return this.read(true)
          }
        })
      }

      watchFile(
        powerSignalPath,
        { persistent: false, interval: 200 },
        onPowerChange,
      )

      this.stopPowerWatcher = () => unwatchFile(powerSignalPath, onPowerChange)
    }

    this.timer = setInterval(() => {
      void this.read(true)
    }, BATTERY_POLL_INTERVAL)

    this.timer.unref()
  }

  /** 返回最新缓存，过期时合并采集，读取失败时不沿用旧电量。
   * @param force 定时任务强制采集，避免查询耗时导致跳过一个周期。
   */
  read(force = false): Promise<RemoteBattery> {
    if (this.pending) {
      return this.pending
    }

    if (
      !force &&
      this.snapshot &&
      Date.now() - this.snapshot.updatedAt < BATTERY_POLL_INTERVAL
    ) {
      return Promise.resolve(this.snapshot)
    }

    this.pending = this.refresh().finally(() => {
      this.pending = undefined
    })

    return this.pending
  }

  /** 记录系统读取错误并广播未知电量，保持后续采集可恢复。 */
  private async refresh(): Promise<RemoteBattery> {
    try {
      this.snapshot = await this.collect()
    } catch (error) {
      console.warn(
        '电脑电量读取失败:',
        error instanceof Error ? error.message : error,
      )

      this.snapshot = {
        status: 'error',
        percent: null,
        charging: null,
        pluggedIn: null,
        updatedAt: Date.now(),
      }
    }

    if (!this.stopped) {
      this.publish(this.snapshot)
    }

    return this.snapshot
  }

  /** 关闭采集计时器，停止退出后的事件推送。 */
  stop() {
    this.stopped = true

    clearInterval(this.timer)

    this.timer = undefined

    this.stopPowerWatcher?.()

    this.stopPowerWatcher = undefined
  }
}
