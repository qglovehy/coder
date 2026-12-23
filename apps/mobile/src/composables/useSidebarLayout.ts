import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { usePreferencesStore } from '../store/preferences'
import { cancelFrame, scheduleFrame } from '../services/platform'
import {
  resizeX,
  resizedWidth,
  type ResizePosition,
} from '../services/sidebarResize'

type LayoutMode = 'compact' | 'medium' | 'expanded'

/** 协调侧栏折叠、拖动宽度和折叠屏视口变化。
 * @param mode 当前单屏、双屏或三屏布局。
 * @param viewportWidth 当前可用窗口宽度。
 */
export function useSidebarLayout(
  mode: Ref<LayoutMode>,
  viewportWidth: Ref<number>,
) {
  const preferences = usePreferencesStore()
  const resizing = ref(false)
  const previewWidth = ref(0)
  let startX = 0
  let startWidth = 0
  let resizeMode: 'medium' | 'expanded' = 'expanded'
  let frame = 0
  let pendingWidth = 0
  const collapsed = computed(
    () => mode.value !== 'compact' && preferences.sidebarCollapsed,
  )
  const maximum = computed(() =>
    Math.max(180, Math.min(420, viewportWidth.value - 360)),
  )
  const width = computed(() => {
    if (mode.value === 'compact') {
      return Math.min(280, viewportWidth.value * 0.76)
    }

    return Math.min(
      maximum.value,
      Math.max(
        180,
        resizing.value
          ? previewWidth.value
          : preferences.sidebarWidths[mode.value],
      ),
    )
  })

  /** 收起或恢复宽屏侧栏；窄屏抽屉由页面单独管理。 */
  function toggle() {
    finish()

    preferences.sidebarCollapsed = !preferences.sidebarCollapsed
  }

  /** 提交一次拖动结果并释放监听，不在每一帧写持久化存储。 */
  function finish() {
    cancelFrame(frame)

    if (resizing.value) {
      preferences.sidebarWidths[resizeMode] = Math.round(pendingWidth)
    }

    resizing.value = false

    // #ifdef H5
    document.removeEventListener('pointermove', move)

    document.removeEventListener('pointerup', finish)

    document.removeEventListener('pointercancel', finish)

    window.removeEventListener('blur', finish)
    // #endif
  }

  /** 从边框开始鼠标或触屏拖动。
   * @param event 指针或 uni-app 触摸起点。
   */
  function begin(event: ResizePosition) {
    if (mode.value === 'compact' || collapsed.value || resizing.value) {
      return
    }

    const x = resizeX(event)

    if (x === undefined) {
      return
    }

    event.preventDefault?.()

    startX = x

    startWidth = width.value

    previewWidth.value = startWidth

    pendingWidth = startWidth

    resizeMode = mode.value

    resizing.value = true

    // #ifdef H5
    document.addEventListener('pointermove', move)

    document.addEventListener('pointerup', finish)

    document.addEventListener('pointercancel', finish)

    window.addEventListener('blur', finish)
    // #endif
  }

  /** 合并指针移动，预览宽度仍遵守当前视口约束。
   * @param event 指针或触摸的最新横坐标。
   */
  function move(event: ResizePosition) {
    if (!resizing.value) {
      return
    }
    const x = resizeX(event)

    if (x === undefined) {
      return
    }

    pendingWidth = resizedWidth(startWidth, startX, x, maximum.value)

    cancelFrame(frame)

    frame = scheduleFrame(() => {
      previewWidth.value = pendingWidth
    })
  }

  /** 键盘调整分隔线宽度，方向键每次移动 16px。
   * @param event 分隔线接收到的键盘事件。
   */
  function keydown(event: KeyboardEvent) {
    if (
      mode.value === 'compact' ||
      !['ArrowLeft', 'ArrowRight'].includes(event.key)
    ) {
      return
    }

    event.preventDefault()

    preferences.sidebarWidths[mode.value] = Math.max(
      180,
      Math.min(
        maximum.value,
        width.value + (event.key === 'ArrowRight' ? 16 : -16),
      ),
    )
  }

  watch([mode, viewportWidth], finish)

  onBeforeUnmount(finish)

  return { width, collapsed, resizing, toggle, begin, move, finish, keydown }
}
