import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

interface Point {
  x: number
  y: number
}

interface ImageGestureEvent {
  clientX?: number
  clientY?: number
  button?: number
  touches?: ArrayLike<{ clientX: number; clientY: number }>
  deltaY?: number
  deltaMode?: number
  preventDefault?: () => void
}

/** 管理预览图片的双指缩放、滚轮缩放和拖动，不触发页面本身的缩放。 */
export function useImageZoom() {
  const maxScale = 8
  const scale = ref(1)
  const offset = ref<Point>({ x: 0, y: 0 })
  const dragging = ref(false)
  let stage = { left: 0, top: 0, width: 0, height: 0 }
  let image = { width: 0, height: 0 }
  let gesture: {
    distance: number
    scale: number
    point: Point
    offset: Point
  } | null = null
  let ignoreClickUntil = 0
  const style = computed(() =>
    scale.value === 1
      ? {}
      : {
          transform:
            'translate3d(' +
            offset.value.x +
            'px, ' +
            offset.value.y +
            'px, 0) scale(' +
            scale.value +
            ')',
        },
  )

  /** 重新适配图片时恢复居中，并清理上一次手势。 */
  function reset() {
    image = { width: 0, height: 0 }

    stage = { left: 0, top: 0, width: 0, height: 0 }

    scale.value = 1

    offset.value = { x: 0, y: 0 }

    gesture = null

    dragging.value = false

    ignoreClickUntil = 0
  }

  /** 保存图片可视区域，旋转屏幕或换图后不沿用旧偏移。
   * @param bounds 图片舞台在当前视口中的位置和尺寸。
   * @param size 图片适配舞台后的基础尺寸。
   */
  function fit(
    bounds: { left?: number; top?: number; width: number; height: number },
    size: { width: number; height: number },
  ) {
    reset()

    stage = {
      left: bounds.left || 0,
      top: bounds.top || 0,
      width: bounds.width,
      height: bounds.height,
    }

    image = size
  }

  /** 限制偏移，保证图片始终覆盖舞台内可查看的区域。
   * @param point 缩放或拖动后的图片中心偏移。
   */
  function move(point: Point) {
    const limitX = Math.max(0, (image.width * scale.value - stage.width) / 2)
    const limitY = Math.max(0, (image.height * scale.value - stage.height) / 2)

    offset.value = {
      x: Math.max(-limitX, Math.min(limitX, point.x)),
      y: Math.max(-limitY, Math.min(limitY, point.y)),
    }
  }

  /** 以手指中点或鼠标位置为锚点放大，避免图片跳到其他位置。
   * @param next 新缩放倍率，限制在适配尺寸的一至八倍。
   * @param anchor 舞台中心坐标系中的操作位置。
   * @param previous 本次手势开始时的缩放和偏移。
   */
  function zoom(
    next: number,
    anchor: Point,
    previous = { scale: scale.value, offset: offset.value, point: anchor },
  ) {
    if (!image.width || !image.height || !Number.isFinite(next)) {
      return
    }
    const ratio = Math.max(1, Math.min(maxScale, next)) / previous.scale

    scale.value = Math.max(1, Math.min(maxScale, next))

    move({
      x: anchor.x - (previous.point.x - previous.offset.x) * ratio,
      y: anchor.y - (previous.point.y - previous.offset.y) * ratio,
    })
  }

  /** 通过预览工具栏以舞台中央为锚点调整倍率。
   * @param next 要设置的倍率。
   */
  function setScale(next: number) {
    zoom(next, { x: 0, y: 0 })
  }

  /** 将视口坐标换算到舞台中心，拒绝无效输入。
   * @param x 鼠标或触点的横坐标。
   * @param y 鼠标或触点的纵坐标。
   */
  function point(x: number | undefined, y: number | undefined): Point | null {
    return Number.isFinite(x) && Number.isFinite(y)
      ? {
          x: x! - stage.left - stage.width / 2,
          y: y! - stage.top - stage.height / 2,
        }
      : null
  }

  /** 读取触点中点和距离，单双指切换时重新建立手势基准。
   * @param event 当前触屏事件。
   */
  function touches(event: ImageGestureEvent) {
    const first = event.touches?.[0]
    const second = event.touches?.[1]

    if (!first) {
      return null
    }
    const center = second
      ? point(
          (first.clientX + second.clientX) / 2,
          (first.clientY + second.clientY) / 2,
        )
      : point(first.clientX, first.clientY)
    const distance = second
      ? Math.hypot(
          first.clientX - second.clientX,
          first.clientY - second.clientY,
        )
      : 0

    return center && Number.isFinite(distance)
      ? { point: center, distance }
      : null
  }

  /** 开始单指拖动或双指缩放。
   * @param event 原生 App 或网页的触屏事件。
   */
  function startTouch(event: ImageGestureEvent) {
    const value = touches(event)

    gesture = value
      ? { ...value, scale: scale.value, offset: offset.value }
      : null

    dragging.value = Boolean(value && (value.distance > 0 || scale.value > 1))

    if (value?.distance) {
      ignoreClickUntil = Date.now() + 400
    }
  }

  /** 触屏移动时按手势基准更新倍率或偏移。
   * @param event 含一个或两个当前触点的移动事件。
   */
  function moveTouch(event: ImageGestureEvent) {
    const value = touches(event)

    if (!gesture || !value) {
      return
    }

    if (Boolean(value.distance) !== Boolean(gesture.distance)) {
      startTouch(event)

      return
    }

    if (value.distance && gesture.distance) {
      zoom(
        (gesture.scale * value.distance) / gesture.distance,
        value.point,
        gesture,
      )
    } else if (scale.value > 1) {
      move({
        x: gesture.offset.x + value.point.x - gesture.point.x,
        y: gesture.offset.y + value.point.y - gesture.point.y,
      })
    } else {
      return
    }

    event.preventDefault?.()

    ignoreClickUntil = Date.now() + 400
  }

  /** 手势结束后允许继续单指拖动，同时拦截合成点击误关闭。
   * @param event 当前剩余触点。
   */
  function endTouch(event: ImageGestureEvent) {
    if (dragging.value) {
      ignoreClickUntil = Date.now() + 400
    }

    startTouch(event)
  }

  /** 鼠标滚轮按光标位置平滑缩放，不滚动底层聊天。
   * @param event 含滚动方向、单位与光标位置的滚轮事件。
   */
  function wheel(event: ImageGestureEvent) {
    const anchor = point(event.clientX, event.clientY)

    if (!anchor || !Number.isFinite(event.deltaY) || !image.width) {
      return
    }
    const unit =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.height : 1
    const delta = Math.max(-500, Math.min(500, event.deltaY! * unit))

    zoom(scale.value * Math.exp(-delta * 0.002), anchor)

    event.preventDefault?.()
  }

  /** 放大后使用鼠标左键拖动。
   * @param event 鼠标按下位置和按键。
   */
  function startMouse(event: ImageGestureEvent) {
    const anchor = point(event.clientX, event.clientY)

    if (event.button !== 0 || scale.value <= 1 || !anchor) {
      return
    }

    gesture = {
      distance: 0,
      scale: scale.value,
      offset: offset.value,
      point: anchor,
    }

    dragging.value = true

    event.preventDefault?.()
  }

  /** 鼠标移出图片后仍继续拖动，直到释放左键。
   * @param event 当前鼠标位置。
   */
  function moveMouse(event: ImageGestureEvent) {
    const anchor = point(event.clientX, event.clientY)

    if (!dragging.value || !gesture || !anchor) {
      return
    }

    move({
      x: gesture.offset.x + anchor.x - gesture.point.x,
      y: gesture.offset.y + anchor.y - gesture.point.y,
    })

    ignoreClickUntil = Date.now() + 400
  }

  /** 释放鼠标或切出窗口时停止拖动。 */
  function endMouse() {
    dragging.value = false

    gesture = null
  }

  /** 手势后的合成点击不能关闭预览，普通留白点击仍可关闭。 */
  function canClose() {
    return Date.now() >= ignoreClickUntil
  }

  onMounted(() => {
    // #ifdef H5
    if (typeof window !== 'undefined') {
      window.addEventListener('mousemove', moveMouse)

      window.addEventListener('mouseup', endMouse)

      window.addEventListener('blur', endMouse)
    }
    // #endif
  })

  onBeforeUnmount(() => {
    // #ifdef H5
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', moveMouse)

      window.removeEventListener('mouseup', endMouse)

      window.removeEventListener('blur', endMouse)
    }
    // #endif
  })

  return {
    scale,
    maxScale,
    setScale,
    dragging,
    style,
    fit,
    reset,
    wheel,
    startTouch,
    moveTouch,
    endTouch,
    startMouse,
    canClose,
  }
}
