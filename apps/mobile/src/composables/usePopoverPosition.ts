import {
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type Ref,
} from 'vue'
import { popoverLayout, type PopoverAnchor } from '../services/popoverLayout'
import { viewportInsets } from '../services/viewport'

let sequence = 0

/** 为每个弹层读取触发器位置，折叠、旋转和键盘变化时重新限制边界。
 * @param visible 弹层的显示状态。
 * @param preferredWidth 希望展示的宽度。
 * @param placement 希望优先展示的方向。
 * @param preferredHeight 弹层可用的最大高度。
 * @param positioning 相对视口定位，或相对带有 anchorId 的父容器定位。
 * @param gap 弹层与触发器的间距，默认 8px，紧贴展示时传 0。
 * @param bounds 可测量的顶栏选择器及可选的水平居中设置。
 */
export function usePopoverPosition(
  visible: Ref<boolean>,
  preferredWidth = 280,
  placement: 'above' | 'below' | 'right' = 'above',
  preferredHeight = 360,
  positioning: 'fixed' | 'absolute' = 'fixed',
  gap = 8,
  bounds: { topBoundary?: string; centered?: boolean } = {},
) {
  const anchorId = 'popover-anchor-' + ++sequence
  // 测量前也脱离文档流，避免隐藏面板撑宽触发器父容器后读到错误坐标。
  const style = ref<Record<string, string>>({
    position: positioning,
    visibility: 'hidden',
  })
  const instance = getCurrentInstance()
  let revision = 0
  let measurementTimer: ReturnType<typeof setTimeout> | undefined
  let resizedViewport: { width: number; height: number } | undefined

  /** 测量当前触发器，不将关闭或过期测量结果应用到弹层。 */
  async function update() {
    const ticket = ++revision

    clearTimeout(measurementTimer)

    if (!visible.value) {
      return
    }

    await nextTick()
    const info =
      typeof uni.getWindowInfo === 'function'
        ? uni.getWindowInfo()
        : uni.getSystemInfoSync()
    let viewport = resizedViewport || {
      width: info.windowWidth,
      height: info.windowHeight,
    }

    resizedViewport = undefined

    /** 应用测量结果并恢复可见，测量失败仍确保弹层留在视口内。
     * @param anchor 触发器的真实坐标，失败时使用视口中点。
     * @param headerBottom 顶栏相对窗口的底边。
     */
    function apply(anchor?: PopoverAnchor, headerBottom?: number) {
      if (ticket === revision && visible.value) {
        const measured =
          anchor &&
          [anchor.left, anchor.top, anchor.bottom].every(Number.isFinite) &&
          anchor.bottom >= anchor.top

        style.value = popoverLayout(
          measured
            ? anchor
            : {
                left: 12,
                top: viewport.height / 2,
                bottom: viewport.height / 2,
              },
          viewport,
          preferredWidth,
          placement,
          preferredHeight,
          measured ? positioning : 'fixed',
          gap,
          {
            top: bounds.topBoundary
              ? (headerBottom || viewportInsets(info).top + 80) + gap
              : undefined,
            centered: bounds.centered,
          },
        )
      }
    }

    // #ifdef H5
    viewport = {
      width: window.innerWidth,
      height: window.visualViewport?.height || window.innerHeight,
    }

    apply(
      document.getElementById(anchorId)?.getBoundingClientRect(),
      bounds.topBoundary
        ? document.querySelector(bounds.topBoundary)?.getBoundingClientRect()
            .bottom
        : undefined,
    )

    return
    // #endif
    // #ifndef H5
    // App 切屏时原生测量可能不回调，不能让弹层永久透明却保留全屏遮罩。

    measurementTimer = setTimeout(() => apply(), 150)

    try {
      const query = bounds.topBoundary
        ? uni.createSelectorQuery()
        : uni.createSelectorQuery().in(instance?.proxy)

      query.select('#' + anchorId).boundingClientRect()

      if (bounds.topBoundary) {
        query.select(bounds.topBoundary).boundingClientRect()
      }

      query.exec((results) => {
        if (ticket !== revision || !visible.value) {
          return
        }

        clearTimeout(measurementTimer)

        apply(
          results?.[0] as PopoverAnchor | undefined,
          (results?.[1] as { bottom?: number } | undefined)?.bottom,
        )
      })
    } catch (error) {
      clearTimeout(measurementTimer)

      console.warn('弹层位置测量失败，已使用窗口内位置', error)

      apply()
    }
    // #endif
  }

  watch(
    visible,
    () => {
      if (!visible.value) {
        revision++

        clearTimeout(measurementTimer)
      } else {
        style.value = { position: positioning, visibility: 'hidden' }

        void update()
      }
    },
    { flush: 'post' },
  )

  /** 使用窗口事件的新尺寸，避免折叠时系统信息暂未更新。
   * @param event 当前可见窗口尺寸。
   */
  function onResize(event: {
    size: { windowWidth: number; windowHeight: number }
  }) {
    resizedViewport = {
      width: event.size.windowWidth,
      height: event.size.windowHeight,
    }

    void update()
  }

  onMounted(() => {
    uni.onWindowResize(onResize)

    // #ifdef H5
    window.visualViewport?.addEventListener('resize', update)

    // #endif
    // #ifndef H5
    uni.onKeyboardHeightChange(update)
    // #endif
  })

  onBeforeUnmount(() => {
    revision++

    clearTimeout(measurementTimer)

    uni.offWindowResize(onResize)

    // #ifdef H5
    window.visualViewport?.removeEventListener('resize', update)

    // #endif
    // #ifndef H5
    uni.offKeyboardHeightChange(update)
    // #endif
  })

  return { anchorId, style, update }
}
