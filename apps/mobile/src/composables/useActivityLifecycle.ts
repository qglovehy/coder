import { onBeforeUnmount } from 'vue'
import { onError, onUnhandledRejection } from '@dcloudio/uni-app'
import { flushActivity, recordActivity } from '../services/activityLog'

/** 收集 App 与 H5 的运行错误及退出信号，不拦截原平台处理。 */
export function useActivityLifecycle() {
  onError((error) => recordActivity('client.runtime_error', { error }, 'error'))

  onUnhandledRejection((event) =>
    recordActivity(
      'client.unhandled_rejection',
      { reason: event.reason },
      'error',
    ),
  )

  // #ifdef H5
  /** 页面关闭或导航离开时立即发送末尾记录，未确认数据仍保留本地缓冲。 */
  function pageHide() {
    recordActivity('app.page_hidden')

    void flushActivity()
  }

  window.addEventListener('pagehide', pageHide)

  onBeforeUnmount(() => window.removeEventListener('pagehide', pageHide))
  // #endif
}
