import { onHide, onLaunch, onShow } from '@dcloudio/uni-app'
import { onBeforeUnmount } from 'vue'
import { captureAndroidShare } from '../services/incomingShares'

interface NativeGlobalEvents {
  addEventListener: (name: string, callback: () => void) => void
  removeEventListener: (name: string, callback: () => void) => void
}

/** 接收冷启动和后台唤起的 Android 系统分享，不依赖电脑连接完成。 */
export function useIncomingShares() {
  let events: NativeGlobalEvents | undefined
  let timers: ReturnType<typeof setTimeout>[] = []
  let poll: ReturnType<typeof setInterval> | undefined

  /** 唤起后短时重试，等待原生层更新 Intent 和 runtime.arguments。 */
  function capture() {
    timers.forEach(clearTimeout)

    timers = []

    captureAndroidShare()

    // #ifdef APP-PLUS
    if (plus.os.name === 'Android') {
      timers = [100, 350, 1000].map((delay) =>
        setTimeout(() => captureAndroidShare(), delay),
      )
    }
    // #endif
  }

  /** 明确的新分享事件与普通回到前台区分，允许重复分享同一文件。 */
  function newIntent() {
    captureAndroidShare(true)

    capture()
  }

  /** 停止后台轮询和短时重试，避免后台持续读取原生 Intent。 */
  function stop() {
    clearInterval(poll)

    poll = undefined

    timers.forEach(clearTimeout)

    timers = []
  }

  /** 前台兜底检查：系统截图面板分享回自己时可能没有 App onShow 回调。 */
  function resume() {
    stop()

    capture()

    // #ifdef APP-PLUS
    if (plus.os.name === 'Android') {
      poll = setInterval(() => captureAndroidShare(), 1000)
    }
    // #endif
  }

  onLaunch(() => {
    // #ifdef APP-PLUS
    if (plus.os.name === 'Android') {
      events = (plus as unknown as { globalEvent: NativeGlobalEvents })
        .globalEvent

      events.addEventListener('newintent', newIntent)

      capture()
    }
    // #endif
  })

  onShow(resume)

  onHide(stop)

  onBeforeUnmount(() => {
    stop()

    events?.removeEventListener('newintent', newIntent)
  })
}
