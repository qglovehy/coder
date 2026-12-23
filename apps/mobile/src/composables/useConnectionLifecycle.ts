import { onHide, onLaunch, onShow } from '@dcloudio/uni-app'
import { onBeforeUnmount } from 'vue'
import { transport } from '../services/transport'
import { applicationVisible } from '../services/platform'
import { flushActivity, recordActivity } from '../services/activityLog'

/** 从后台或网络切换返回时恢复连接；页面数据由传输事件同步。 */
export function useConnectionLifecycle() {
  /** 合并前台恢复请求，失败交给连接层继续退避重连。 */
  function resume() {
    void transport.resume().catch(() => {})
  }

  /** Wi-Fi 或移动网络恢复后检查连接。
   * @param event 当前网络是否可用。
   */
  function networkChanged(event: { isConnected: boolean }) {
    recordActivity('app.network_changed', { connected: event.isConnected })

    if (event.isConnected && applicationVisible.value) {
      resume()
    }
  }

  onLaunch(() => {
    uni.onNetworkStatusChange(networkChanged)
  })

  onShow(() => {
    recordActivity('app.foreground')

    applicationVisible.value = true

    resume()
  })

  onHide(() => {
    recordActivity('app.background')

    void flushActivity()

    applicationVisible.value = false
  })

  onBeforeUnmount(() => {
    uni.offNetworkStatusChange(networkChanged)
  })
}
