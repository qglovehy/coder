import { ref } from 'vue'
import { useDeviceMonitor } from './useDeviceMonitor'
import { applicationLocked } from '../services/platform'
import type { RemoteTemperature } from '../types/protocol'
import { transport } from '../services/transport'
import { showDialog } from '../services/dialog'
import type { MailConfigurationStatus } from '@coder/protocol/mailConfiguration'
import {
  HighTemperatureReminder,
  TEMPERATURE_REFRESH_INTERVAL,
  TEMPERATURE_ALERT_CELSIUS,
  TEMPERATURE_RECOVERY_CELSIUS,
  temperatureNotice,
} from '@coder/protocol/temperatureReminders'

/** 订阅实时温度并在前台补查。
 * @param enabled 资源监控是否允许工作区读取温度。
 */
export function useComputerTemperature(enabled?: () => boolean) {
  const snapshot = ref<RemoteTemperature | null>(null)
  const now = ref(Date.now())
  const reminder = new HighTemperatureReminder()
  let modalVisible = false
  let reminderEnabled: boolean | undefined
  let reminderSettingLoading = false
  let reminderSettingRevision = 0
  let reminderSettingErrorLogged = false
  let nextReminderSettingReadAt = 0
  let temperatureSupported: boolean | undefined

  /** 仅在前台、解锁且连接有效时弹窗，后台不消耗提醒机会。
   * @param visible 当前页面是否在前台。
   */
  function checkReminder(visible: boolean = isVisible()) {
    const value = snapshot.value

    if (!value) {
      return
    }
    const canNotify =
      visible &&
      !applicationLocked.value &&
      !modalVisible &&
      reminderEnabled === true &&
      transport.status.value === 'connected'

    if (!reminder.shouldNotify(value, canNotify)) {
      return
    }

    modalVisible = true
    const notice = temperatureNotice(value)

    void showDialog({
      title: notice.title,
      content: notice.content,
      confirmText: '知道了',
      showCancel: false,
    })
      .catch((error: unknown) => {
        reminder.retry()

        console.warn('电脑高温弹窗失败:', error)
      })
      .finally(() => {
        modalVisible = false
      })
  }

  /** 读取电脑已保存的温度提醒开关；未确认前不弹窗，失败时由下轮补查重试。 */
  async function readReminderSetting() {
    if (
      reminderEnabled !== undefined ||
      reminderSettingLoading ||
      Date.now() < nextReminderSettingReadAt ||
      transport.status.value !== 'connected'
    ) {
      return
    }

    const ticket = reminderSettingRevision

    reminderSettingLoading = true

    try {
      const status =
        await transport.request<MailConfigurationStatus>('mail.configuration')

      if (ticket === reminderSettingRevision) {
        reminderEnabled = status.temperatureReminderEnabled === true

        reminderSettingErrorLogged = false

        nextReminderSettingReadAt = 0

        checkReminder()
      }
    } catch (error) {
      if (ticket === reminderSettingRevision) {
        nextReminderSettingReadAt = Date.now() + TEMPERATURE_REFRESH_INTERVAL

        if (!reminderSettingErrorLogged) {
          reminderSettingErrorLogged = true

          console.warn('电脑温度提醒设置读取失败:', error)
        }
      }
    } finally {
      if (ticket === reminderSettingRevision) {
        reminderSettingLoading = false
      }
    }
  }

  /** 应用刚保存的电脑温度提醒开关，避免旧读取结果覆盖新配置。
   * @param enabled 电脑确认保存后的提醒状态。
   */
  function setReminderEnabled(enabled: boolean) {
    reminderSettingRevision++

    reminderSettingLoading = false

    reminderEnabled = enabled

    nextReminderSettingReadAt = 0

    checkReminder()
  }

  /** 连接切换后重新读取对应电脑的提醒设置。 */
  function resetReminderSetting() {
    reminderSettingRevision++

    reminderEnabled = undefined

    reminderSettingLoading = false

    reminderSettingErrorLogged = false

    nextReminderSettingReadAt = 0
  }

  const isVisible = useDeviceMonitor<RemoteTemperature>(snapshot, {
    event: 'device.temperature.changed',
    interval: TEMPERATURE_REFRESH_INTERVAL,
    enabled,
    read: async (current) => {
      now.value = Date.now()

      void readReminderSetting()

      if (temperatureSupported === undefined) {
        const status = await transport.request<{ capabilities?: string[] }>(
          'device.status',
        )

        if (!current()) {
          return
        }

        temperatureSupported =
          status.capabilities?.includes('device.temperature') === true
      }

      if (!temperatureSupported) {
        return {
          status: 'unsupported',
          source: null,
          celsius: null,
          sensors: [],
          alertCelsius: TEMPERATURE_ALERT_CELSIUS,
          recoveryCelsius: TEMPERATURE_RECOVERY_CELSIUS,
          updatedAt: Date.now(),
          reason: '当前电脑代理尚未启用温度读取，请重启电脑代理加载更新。',
        }
      }

      return transport.request<RemoteTemperature>('device.temperature')
    },
    failure: (error, previous) => ({
      status: 'error',
      source: null,
      celsius: null,
      sensors: [],
      alertCelsius: previous?.alertCelsius ?? TEMPERATURE_ALERT_CELSIUS,
      recoveryCelsius:
        previous?.recoveryCelsius ?? TEMPERATURE_RECOVERY_CELSIUS,
      updatedAt: Date.now(),
      reason:
        error instanceof Error
          ? error.message
          : '电脑温度请求失败，稍后自动重试。',
    }),
    reset: (changed) => {
      if (changed) {
        reminder.reset()
      }

      temperatureSupported = undefined

      resetReminderSetting()
    },
    updated: (visible) => {
      now.value = Date.now()

      checkReminder(visible)
    },
    resumed: checkReminder,
  })

  return { snapshot, now, setReminderEnabled }
}
