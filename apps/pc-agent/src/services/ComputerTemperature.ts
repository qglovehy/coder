import {
  execFile,
  type ExecFileOptionsWithStringEncoding,
} from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  RemoteTemperature,
  RemoteTemperatureSensor,
} from '@coder/protocol/remote'
import {
  TEMPERATURE_ALERT_CELSIUS,
  TEMPERATURE_REFRESH_INTERVAL,
} from '@coder/protocol/temperatureReminders'

const execute = promisify(execFile)
const temperatureCommand = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$samples = @()
$failures = @()
foreach ($provider in @(
    @{ Namespace = 'root/LibreHardwareMonitor'; Source = 'libre-hardware-monitor' },
    @{ Namespace = 'root/OpenHardwareMonitor'; Source = 'open-hardware-monitor' }
)) {
    try {
        $rows = @(Get-CimInstance -Namespace $provider.Namespace -ClassName Sensor -Filter "SensorType = 'Temperature'" -OperationTimeoutSec 2)
        foreach ($sensor in $rows) {
            $samples += [pscustomobject]@{
                source = $provider.Source
                id = [string]$sensor.Identifier
                name = [string]$sensor.Name
                parent = [string]$sensor.Parent
                value = $sensor.Value
            }
        }
    } catch {
        $failures += [pscustomobject]@{ source = $provider.Source; message = $_.Exception.Message; permissionDenied = ($_.CategoryInfo.Category -eq 'PermissionDenied') }
    }
}
try {
    $zones = @(Get-CimInstance -Namespace 'root/wmi' -ClassName 'MSAcpi_ThermalZoneTemperature' -OperationTimeoutSec 2)
    foreach ($zone in $zones) {
        $samples += [pscustomobject]@{
            source = 'acpi'
            id = [string]$zone.InstanceName
            name = [string]$zone.InstanceName
            parent = ''
            value = $zone.CurrentTemperature
        }
    }
} catch {
    $failures += [pscustomobject]@{ source = 'acpi'; message = $_.Exception.Message; permissionDenied = ($_.CategoryInfo.Category -eq 'PermissionDenied') }
}
$readableZones = @($samples | Where-Object { $_.source -eq 'acpi' -and $_.value -gt 2731.5 -and $_.value -le 4231.5 })
if ($readableZones.Count -eq 0) {
    try {
        $zones = @(Get-CimInstance -Namespace 'root/cimv2' -ClassName 'Win32_PerfFormattedData_Counters_ThermalZoneInformation' -OperationTimeoutSec 5)
        foreach ($zone in $zones) {
            if ($null -eq $zone.Temperature) { continue }
            $samples += [pscustomobject]@{
                source = 'acpi'
                id = 'performance:' + [string]$zone.Name
                name = [string]$zone.Name
                parent = ''
                value = [double]$zone.Temperature * 10
            }
        }
    } catch {
        $failures += [pscustomobject]@{ source = 'thermal-performance'; message = $_.Exception.Message; permissionDenied = ($_.CategoryInfo.Category -eq 'PermissionDenied') }
    }
}
[pscustomobject]@{ samples = @($samples); failures = @($failures) } | ConvertTo-Json -Depth 4 -Compress
`

interface RawTemperatureSensor {
  source: string
  id: string
  name: string
  parent: string
  value: number | null
}

type TemperatureCommandRunner = (
  executable: string,
  arguments_: string[],
  options: ExecFileOptionsWithStringEncoding,
) => Promise<{ stdout: string; stderr: string }>

export interface TemperaturePolicy {
  alertCelsius: number
  recoveryCelsius: number
}

/** 读取高温阈值配置；使用较低的恢复阈值避免临界温度反复提醒。
 * @param environment 电脑代理的环境变量，不涉及 SMTP 凭据。
 */
export function temperaturePolicy(
  environment: NodeJS.ProcessEnv,
): TemperaturePolicy {
  const alertCelsius = Number(
    environment.COMPUTER_TEMPERATURE_ALERT_C || TEMPERATURE_ALERT_CELSIUS,
  )
  const recoveryCelsius = Number(
    environment.COMPUTER_TEMPERATURE_RECOVERY_C || alertCelsius - 5,
  )

  if (
    !Number.isFinite(alertCelsius) ||
    alertCelsius < 40 ||
    alertCelsius > 120 ||
    !Number.isFinite(recoveryCelsius) ||
    recoveryCelsius <= 0 ||
    recoveryCelsius >= alertCelsius
  ) {
    throw new Error(
      '电脑温度配置无效：提醒阈值须为 40–120°C，恢复阈值须更低且大于 0°C',
    )
  }

  return { alertCelsius, recoveryCelsius }
}

/** 分别选择核心温度来源，同时保留电脑系统热区供详情展示。
 * @param raw PowerShell 返回的温度传感器列表。
 * @param policy 提醒及降温阈值。
 * @param updatedAt 采集完成时间。
 */
export function normalizeWindowsTemperature(
  raw: RawTemperatureSensor[],
  policy: TemperaturePolicy = temperaturePolicy({}),
  updatedAt = Date.now(),
): RemoteTemperature {
  const selected: RemoteTemperatureSensor[] = []
  const thermalZones: RemoteTemperatureSensor[] = []

  for (const source of [
    'libre-hardware-monitor',
    'open-hardware-monitor',
    'nvidia-smi',
    'acpi',
  ] as const) {
    const sensors: RemoteTemperatureSensor[] = []

    for (const sensor of raw) {
      if (
        sensor.source !== source ||
        typeof sensor.id !== 'string' ||
        !sensor.id ||
        typeof sensor.name !== 'string' ||
        typeof sensor.parent !== 'string' ||
        typeof sensor.value !== 'number' ||
        !Number.isFinite(sensor.value)
      ) {
        continue
      }
      const celsius =
        source === 'acpi' ? sensor.value / 10 - 273.15 : sensor.value
      const kind =
        source === 'acpi'
          ? 'thermal-zone'
          : source === 'nvidia-smi'
            ? 'gpu'
            : new RegExp('^\\/(intelcpu|amdcpu|cpu)\\/', 'i').test(
                  sensor.parent,
                )
              ? 'cpu'
              : new RegExp(
                    '^\\/(gpu-(nvidia|amd|ati|intel)|nvidiagpu|atigpu|amdgpu|intelgpu)\\/',
                    'i',
                  ).test(sensor.parent) &&
                  new RegExp('^(GPU Core|GPU Temperature|GPU)$', 'i').test(
                    sensor.name,
                  )
                ? 'gpu'
                : null

      if (!kind || celsius <= 0 || celsius > 150) {
        continue
      }

      sensors.push({
        id: source + ':' + sensor.id,
        label: kind === 'thermal-zone' ? '系统热区' : sensor.name.slice(0, 80),
        kind,
        celsius: Math.round(celsius * 10) / 10,
        source,
      })
    }

    thermalZones.push(
      ...sensors.filter((sensor) => sensor.kind === 'thermal-zone'),
    )

    for (const kind of ['cpu', 'gpu', 'thermal-zone'] as const) {
      if (
        !selected.some((sensor) => sensor.kind === kind) &&
        (kind !== 'thermal-zone' || selected.length === 0)
      ) {
        selected.push(...sensors.filter((sensor) => sensor.kind === kind))
      }
    }
  }

  if (selected.length > 0) {
    const hottest = selected.reduce((previous, sensor) =>
      sensor.celsius > previous.celsius ? sensor : previous,
    )

    return {
      status: 'available',
      source: hottest.source!,
      celsius: hottest.celsius,
      sensors: selected,
      thermalZones,
      ...policy,
      updatedAt,
    }
  }

  return {
    status: 'unavailable',
    source: null,
    celsius: null,
    sensors: [],
    thermalZones,
    ...policy,
    updatedAt,
  }
}

/** 解析 NVIDIA GPU 核心温度；忽略不支持温度的行，保留稳定的 GPU 标识。
 * @param output nvidia-smi 的 uuid、name、temperature.gpu CSV 输出。
 */
export function parseNvidiaTemperature(output: string): RawTemperatureSensor[] {
  const sensors: RawTemperatureSensor[] = []

  for (const line of output.split(new RegExp('\\r?\\n'))) {
    const match = line.match(
      new RegExp(
        '^\\s*(GPU-[^,]+)\\s*,\\s*(.+)\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*$',
      ),
    )

    if (!match) {
      continue
    }
    const value = Number(match[3])

    if (!Number.isFinite(value) || value <= 0 || value > 150) {
      continue
    }
    const id = match[1].trim()

    sensors.push({
      source: 'nvidia-smi',
      id,
      parent: '/gpu-nvidia/' + id,
      name: match[2].trim(),
      value,
    })
  }

  return sensors
}

/** 隐藏窗口读取 Windows 与已有 NVIDIA 驱动的传感器，不安装监控器或驱动。
 * @param policy 高温提醒阈值。
 * @param run 系统命令执行器，测试时替换以复现权限差异。
 */
export async function readComputerTemperature(
  policy: TemperaturePolicy = temperaturePolicy(process.env),
  run: TemperatureCommandRunner = execute,
): Promise<RemoteTemperature> {
  if (process.platform !== 'win32') {
    return { ...normalizeWindowsTemperature([], policy), status: 'unsupported' }
  }
  const executable = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const [windows, nvidia] = await Promise.allSettled([
    run(
      executable,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(temperatureCommand, 'utf16le').toString('base64'),
      ],
      {
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 256 * 1024,
        encoding: 'utf8',
      },
    ),
    run(
      'nvidia-smi.exe',
      [
        '--query-gpu=uuid,name,temperature.gpu',
        '--format=csv,noheader,nounits',
      ],
      {
        windowsHide: true,
        timeout: 3000,
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
      },
    ),
  ])
  const gpuSensors =
    nvidia.status === 'fulfilled'
      ? parseNvidiaTemperature(nvidia.value.stdout)
      : []

  if (windows.status === 'rejected' && gpuSensors.length === 0) {
    throw windows.reason
  }
  const raw = (
    windows.status === 'fulfilled'
      ? JSON.parse(windows.value.stdout.trim())
      : { samples: [], failures: [] }
  ) as {
    samples: RawTemperatureSensor[]
    failures: { source: string; message: string; permissionDenied?: boolean }[]
  }

  if (!Array.isArray(raw.samples) || !Array.isArray(raw.failures)) {
    throw new Error('Windows 返回了无效的温度数据')
  }
  const snapshot = normalizeWindowsTemperature(
    [...raw.samples, ...gpuSensors],
    policy,
  )

  if (snapshot.status === 'unavailable' && raw.failures.length > 0) {
    console.warn('电脑温度采集暂不可用:', raw.failures)
  }

  if (snapshot.status === 'unavailable') {
    const failure = nvidia.status === 'rejected' ? nvidia.reason : undefined
    const diagnostic = [failure?.stdout, failure?.stderr, failure?.message]
      .filter((value) => typeof value === 'string')
      .join('\n')
    const permissionDenied =
      raw.failures.some((entry) => entry.permissionDenied) ||
      new RegExp(
        'insufficient permissions|access (?:is )?denied|permission denied|as an administrator|拒绝访问|权限不足',
        'i',
      ).test(diagnostic)

    if (permissionDenied) {
      return {
        ...snapshot,
        status: 'error',
        reason: 'Windows 拒绝读取温度，请检查电脑代理的运行权限后重试',
      }
    }
  }

  return snapshot
}

/** 电脑共用的温度采集器，推送独立于 Codex 任务和手机在线状态。 */
export class ComputerTemperature {
  private snapshot?: RemoteTemperature
  private pending?: Promise<RemoteTemperature>
  private timer?: ReturnType<typeof setInterval>
  private stopped = false

  /** 创建采集器并验证阈值。
   * @param publish 向认证客户端推送快照。
   * @param collect 实际采集函数，测试可注入。
   * @param policy 当前代理配置的阈值。
   */
  constructor(
    private publish: (snapshot: RemoteTemperature) => void,
    private collect = readComputerTemperature,
    private policy = temperaturePolicy(process.env),
  ) {}

  /** 启动后立即读取，之后每 20 秒采集一次。 */
  start() {
    if (this.timer) {
      return
    }

    this.stopped = false

    void this.read()

    this.timer = setInterval(() => {
      void this.read(true)
    }, TEMPERATURE_REFRESH_INTERVAL)

    this.timer.unref()
  }

  /** 合并并发采集，不重复创建系统查询进程。
   * @param force 是否由定时任务强制读取新数据。
   */
  read(force = false): Promise<RemoteTemperature> {
    if (this.pending) {
      return this.pending
    }

    if (
      !force &&
      this.snapshot &&
      Date.now() - this.snapshot.updatedAt < TEMPERATURE_REFRESH_INTERVAL
    ) {
      return Promise.resolve(this.snapshot)
    }

    this.pending = this.refresh().finally(() => {
      this.pending = undefined
    })

    return this.pending
  }

  /** 失败清空旧值，后续采样仍可恢复，停止后不再发布。 */
  private async refresh(): Promise<RemoteTemperature> {
    try {
      this.snapshot = await this.collect(this.policy)
    } catch (error) {
      console.warn(
        '电脑温度读取失败:',
        error instanceof Error ? error.message : error,
      )

      this.snapshot = {
        ...normalizeWindowsTemperature([], this.policy),
        status: 'error',
      }
    }

    if (!this.stopped) {
      this.publish(this.snapshot)
    }

    return this.snapshot
  }

  /** 退出时取消温度采集和后续事件推送。 */
  stop() {
    this.stopped = true

    clearInterval(this.timer)

    this.timer = undefined
  }
}
