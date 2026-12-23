import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onReady, onShow } from '@dcloudio/uni-app'
import { cancelFrame, scheduleFrame } from '../services/platform'
import { viewportInsets } from '../services/viewport'

/** 优先获取实时窗口信息，兼容尚未实现新 API 的平台。 */
function readWindowInfo() {
  return typeof uni.getWindowInfo === 'function'
    ? uni.getWindowInfo()
    : uni.getSystemInfoSync()
}

/** 根据窗口实时宽度适配三种折叠形态，兼顾旋转和软键盘高度。 */
export function useFoldLayout() {
  const initial = readWindowInfo()
  const width = ref(initial.windowWidth)
  const height = ref(initial.windowHeight)
  const insets = ref(viewportInsets(initial))
  const mode = computed(() =>
    width.value >= 1100
      ? 'expanded'
      : width.value >= 700
        ? 'medium'
        : 'compact',
  )
  let frame = 0
  // #ifndef APP-PLUS || H5
  let keyboardHeight = 0
  // #endif
  let resizedViewport: { windowWidth: number; windowHeight: number } | undefined
  const viewportStyle = computed(() => {
    const style: Record<string, string> = {
      height: height.value + 'px',
      '--viewport-height': height.value + 'px',
      '--viewport-width': width.value + 'px',
    }

    // #ifndef H5
    style['--safe-inset-top'] = insets.value.top + 'px'

    style['--safe-inset-bottom'] = insets.value.bottom + 'px'

    style['--safe-inset-left'] = insets.value.left + 'px'

    style['--safe-inset-right'] = insets.value.right + 'px'
    // #endif

    return style
  })

  /** 折叠、旋转及键盘变化在一帧内合并。 */
  function update() {
    cancelFrame(frame)

    frame = scheduleFrame(() => {
      const info = { ...readWindowInfo(), ...resizedViewport }

      resizedViewport = undefined

      width.value = info.windowWidth

      height.value = Math.max(1, info.windowHeight)

      insets.value = viewportInsets(info)

      // App 使用 adjustResize，窗口高度已扣除键盘；其他原生平台补偿遮挡。
      // #ifndef APP-PLUS || H5
      height.value = Math.max(1, height.value - keyboardHeight)
      // #endif

      // #ifdef H5
      width.value = window.innerWidth

      height.value = window.visualViewport?.height || window.innerHeight
      // #endif
    })
  }

  /** 使用窗口事件提供的新尺寸，避免折叠过程中系统信息尚未更新。
   * @param event 当前可用窗口宽高。
   */
  function onResize(event: {
    size: { windowWidth: number; windowHeight: number }
  }) {
    resizedViewport = event.size

    update()
  }

  // #ifndef APP-PLUS || H5
  /** 补偿未自动调整窗口高度的平台软键盘遮挡。
   * @param event 平台报告的键盘高度。
   */
  function onKeyboard(event: { height: number }) {
    keyboardHeight = event.height

    update()
  }
  // #endif

  onMounted(() => {
    uni.onWindowResize(onResize)

    // #ifdef H5
    window.visualViewport?.addEventListener('resize', update)

    // #endif
    // #ifndef APP-PLUS || H5
    uni.onKeyboardHeightChange(onKeyboard)
    // #endif

    update()
  })

  onReady(update)

  onShow(update)

  onBeforeUnmount(() => {
    cancelFrame(frame)

    uni.offWindowResize(onResize)

    // #ifdef H5
    window.visualViewport?.removeEventListener('resize', update)

    // #endif
    // #ifndef APP-PLUS || H5
    uni.offKeyboardHeightChange(onKeyboard)
    // #endif
  })

  const contentWidth = computed(
    () => width.value - insets.value.left - insets.value.right,
  )

  return { width, height, contentWidth, mode, viewportStyle }
}
