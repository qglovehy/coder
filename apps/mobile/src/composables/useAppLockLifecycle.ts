import { onHide, onShow } from '@dcloudio/uni-app'
import { onBeforeUnmount } from 'vue'
import { useAppLockStore } from '../store/appLock'

/** 进入前台时检查当天验证记录，后台显示隐私遮罩。 */
export function useAppLockLifecycle() {
  const lock = useAppLockStore()

  if (!lock.native) {
    return
  }

  onShow(() => {
    lock.show()
  })

  onHide(() => {
    lock.hide()
  })

  onBeforeUnmount(() => {
    lock.cancel()
  })
}
