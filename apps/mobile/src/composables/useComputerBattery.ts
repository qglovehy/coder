import { ref } from 'vue'
import { useDeviceMonitor } from './useDeviceMonitor'
import type { RemoteBattery } from '../types/protocol'
import { transport } from '../services/transport'
import { showDialog } from '../services/dialog'
import {
  BATTERY_REFRESH_INTERVAL,
  ChargingBatteryReminder,
  LowBatteryReminder,
} from '../services/computerBattery'

/** 订阅电脑电量推送，前台每分钟补查。
 * @param enabled 资源监控是否允许工作区读取电量。
 */
export function useComputerBattery(enabled?: () => boolean) {
  const snapshot = ref<RemoteBattery | null>(null)
  const lowBatteryReminder = new LowBatteryReminder()
  const chargingBatteryReminder = new ChargingBatteryReminder()
  let modalVisible = false

  /** 仅在前台显示电量提醒；后台仍更新各轮提醒的重置状态。
   * @param visible 当前页面是否在前台。
   */
  function checkReminder(visible: boolean) {
    const value = snapshot.value

    if (!value) {
      return
    }

    const canNotify = visible && !modalVisible
    const notifyLow = lowBatteryReminder.shouldNotify(value, canNotify)
    const notifyCharging = chargingBatteryReminder.shouldNotify(
      value,
      canNotify,
    )

    if (!notifyLow && !notifyCharging) {
      return
    }

    modalVisible = true
    const reminder = notifyLow ? lowBatteryReminder : chargingBatteryReminder
    const title = notifyLow ? '电脑电量不足' : '电脑充电提醒'
    const content = notifyLow
      ? '电脑剩余电量 ' + value.percent + '%，请及时连接电源充电。'
      : '电脑电量已达到 ' + value.percent + '%，请关闭电源，停止充电。'

    void showDialog({
      title,
      content,
      showCancel: false,
      confirmText: '确定',
    })
      .catch((error: unknown) => {
        reminder.reset()

        console.warn(title + '弹窗失败:', error)
      })
      .finally(() => {
        modalVisible = false
      })
  }

  useDeviceMonitor<RemoteBattery>(snapshot, {
    event: 'device.battery.changed',
    interval: BATTERY_REFRESH_INTERVAL,
    enabled,
    read: () => transport.request<RemoteBattery>('device.battery'),
    failure: (_error, previous) => ({
      status: 'error',
      percent: null,
      charging: null,
      pluggedIn: null,
      updatedAt: previous?.updatedAt ?? 0,
    }),
    reset: (changed) => {
      if (changed) {
        lowBatteryReminder.reset()

        chargingBatteryReminder.reset()
      }
    },
    updated: checkReminder,
  })

  return { snapshot }
}
