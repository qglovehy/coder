import { onMounted, onBeforeUnmount } from 'vue'

/** 在 H5 为全能模式按钮补齐 Enter 和空格操作。 */
export function useOmniKeyboard() {
  // #ifdef H5
  if (typeof document === 'undefined') {
    return
  }

  /** 处理 uni-button 把键盘事件交给内部控件之前的按键。
   * @param event 功能栏或浮层收到的键盘事件。
   */
  function onKeydown(event: KeyboardEvent) {
    const target = event.target

    if (
      (event.key !== 'Enter' && event.key !== ' ') ||
      !(target instanceof HTMLElement) ||
      !target.matches(
        'uni-button[data-omni-keyboard]:not([disabled]):not([aria-disabled="true"])',
      )
    ) {
      return
    }

    event.preventDefault()

    if (!event.repeat) {
      target.click()
    }
  }

  onMounted(() => document.addEventListener('keydown', onKeydown, true))

  onBeforeUnmount(() =>
    document.removeEventListener('keydown', onKeydown, true),
  )
  // #endif
}
