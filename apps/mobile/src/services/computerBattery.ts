import type { RemoteBattery } from '../types/protocol'

export const BATTERY_REFRESH_INTERVAL = 60_000

/** 将电脑电量转换为 header 展示文本。
 * @param snapshot 最近一次电脑电量快照。
 * @param connected 当前是否连接电脑。
 */
export function batteryPresentation(
  snapshot: RemoteBattery | null,
  connected: boolean,
) {
  if (!connected || !snapshot) {
    return {
      available: false,
      label: '—',
      detail: connected ? '正在读取电脑电量' : '电脑未连接',
      low: false,
    }
  }

  if (
    snapshot.status !== 'available' ||
    snapshot.percent === null ||
    !Number.isFinite(snapshot.percent) ||
    snapshot.percent < 0 ||
    snapshot.percent > 100
  ) {
    const detail =
      snapshot.status === 'no-battery'
        ? '电脑未安装电池'
        : snapshot.status === 'unsupported'
          ? '此电脑系统暂不支持电量读取'
          : snapshot.status === 'error'
            ? '电脑电量读取失败，稍后自动重试'
            : '电脑电量未知'

    return {
      available: false,
      label: snapshot.status === 'no-battery' ? '无电池' : '—',
      detail,
      low: false,
    }
  }
  const state =
    snapshot.charging === true
      ? '正在充电'
      : snapshot.pluggedIn === true
        ? '已接电，未充电'
        : snapshot.pluggedIn === false
          ? '使用电池'
          : '供电状态未知'

  return {
    available: true,
    label: snapshot.percent + '%',
    detail: '电脑剩余电量 ' + snapshot.percent + '% · ' + state,
    low:
      snapshot.percent <= 20 &&
      snapshot.charging === false &&
      snapshot.pluggedIn === false,
  }
}

export {
  LowBatteryReminder,
  ChargingBatteryReminder,
} from '@coder/protocol/batteryReminders'
