import type { RemoteTemperature } from '../types/protocol'
import { freshTemperature } from '@coder/protocol/temperatureReminders'
import { quotaColor } from './usageWindows'
import type { ThemeName } from './theme'

/** 与电量的颜色方向相反：≤50°C 绿色，70°C 橙色，≥90°C 红色，中间平滑变化。
 * @param celsius 当前摄氏温度，未知为 null。
 * @param theme 当前明暗主题。
 */
export function temperatureColor(
  celsius: number | null,
  theme: ThemeName = 'dark',
) {
  if (celsius === null || !Number.isFinite(celsius)) {
    return 'var(--neutral-aa)'
  }
  const remaining =
    celsius <= 70
      ? 40 - (Math.max(50, celsius) - 50) / 2
      : 25 - (Math.min(90, celsius) - 70) / 2

  return quotaColor(remaining, theme)
}

/** 转换温度展示，热区明确注明来源，过期或断线不显示旧温度。
 * @param snapshot 最近的电脑采样。
 * @param connected 当前是否连接电脑。
 * @param now 当前 Unix 毫秒时间。
 */
export function temperaturePresentation(
  snapshot: RemoteTemperature | null,
  connected: boolean,
  now = Date.now(),
) {
  const unavailable = { available: false, label: '—°C', hot: false }

  if (!connected || !snapshot) {
    return {
      ...unavailable,
      detail: connected ? '正在读取电脑温度' : '电脑未连接',
    }
  }

  if (!freshTemperature(snapshot, now)) {
    return {
      ...unavailable,
      detail:
        snapshot.reason ||
        (snapshot.status === 'unavailable'
          ? '此电脑未提供可读的温度传感器'
          : snapshot.status === 'unsupported'
            ? '此电脑系统暂不支持温度读取'
            : snapshot.status === 'error'
              ? '电脑温度读取失败，稍后自动重试'
              : '电脑温度数据已过期，正在重新读取'),
    }
  }
  const sensors = snapshot.sensors.filter(
    (sensor) =>
      Number.isFinite(sensor.celsius) &&
      sensor.celsius > 0 &&
      sensor.celsius <= 150,
  )
  const gpu = sensors.filter((sensor) => sensor.kind === 'gpu')
  const zones = (snapshot.thermalZones ?? sensors).filter(
    (sensor) =>
      sensor.kind === 'thermal-zone' &&
      Number.isFinite(sensor.celsius) &&
      sensor.celsius > 0 &&
      sensor.celsius <= 150,
  )
  const sourceNames = {
    acpi: 'Windows 系统热区',
    'libre-hardware-monitor': 'Libre Hardware Monitor',
    'open-hardware-monitor': 'Open Hardware Monitor',
    'nvidia-smi': 'NVIDIA 驱动，GPU 核心温度',
  }
  const describe = (values: typeof sensors) =>
    values
      .map((sensor) => {
        const source = sensor.source ?? snapshot.source

        return `${sensor.label} ${sensor.celsius}°C${source ? `（${sourceNames[source]}）` : ''}`
      })
      .join('\n')
  const details = [
    zones.length
      ? `电脑温度：${Math.max(...zones.map((sensor) => sensor.celsius))}°C\n${describe(zones)}`
      : '电脑温度：暂不可读，未提供系统温度传感器',
    gpu.length
      ? `显卡温度：${Math.max(...gpu.map((sensor) => sensor.celsius))}°C\n${describe(gpu)}`
      : '显卡温度：暂不可读，未提供显卡温度传感器',
  ]

  return {
    available: true,
    label: Math.round(snapshot.celsius!) + '°C',
    hot: snapshot.celsius! >= snapshot.alertCelsius,
    detail: details.join('\n\n'),
  }
}
