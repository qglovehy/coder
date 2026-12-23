import { computed, ref } from 'vue'
import {
  notifyPhone,
  phoneNotificationResult,
} from '../services/phoneNotifications'
import { isAndroidApp } from '../services/platform'

/** 在设置中测试实际系统通知，并展示最近一次原生发布结果。 */
export function usePhoneNotificationSettings() {
  const visible = computed(isAndroidApp)
  const sending = ref(false)

  /** 直接发布测试通知，不依赖电脑连接或会话完成事件。 */
  async function sendTest() {
    if (sending.value) {
      return
    }

    sending.value = true

    try {
      await notifyPhone({
        title: 'CodeR · 测试通知',
        content: '手机系统通知测试，请在通知栏确认是否收到这条消息。',
      })
    } catch {
      // 通知服务保存失败原因，设置内持续展示，避免后台的短暂提示被错过。
    } finally {
      sending.value = false
    }
  }

  return { visible, sending, result: phoneNotificationResult, sendTest }
}
