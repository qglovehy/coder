import {
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  onDeactivated,
  ref,
  watch,
} from 'vue'

interface DragEvent {
  clientX?: number
  clientY?: number
  button?: number
  touches?: ArrayLike<{ clientX: number; clientY: number }>
  preventDefault?: () => void
}
interface Rect {
  top: number
  bottom: number
  left: number
  right: number
  height: number
}
interface ProjectRect extends Rect {
  dataset: { projectId: string }
}

/** 长按项目名称排序，靠近边缘时驱动跨端滚动容器。
 * @param disabled 当前列表是否无法操作。
 * @param reorder 完成拖动后提交源项目和目标项目。
 * @param scrollTo 向滚动容器发送绝对位置指令。
 */
export function useProjectDrag(
  disabled: () => boolean,
  reorder: (source: string, target: string) => void,
  scrollTo: (top: number) => void,
) {
  const instance = getCurrentInstance()
  const dragging = ref('')
  const target = ref('')
  let rectangles: ProjectRect[] = []
  let viewport: Rect | null = null
  let scrollTop = 0
  let maximumScroll = 0
  let revision = 0
  let pressTimer: ReturnType<typeof setTimeout> | undefined
  let scrollTimer: ReturnType<typeof setInterval> | undefined
  let pending = ''
  let origin = { x: 0, y: 0 }
  let pointer = origin
  let ignoreClickUntil = 0

  /** 读取触屏或鼠标位置，拒绝缺失和无效坐标。
   * @param event 当前输入事件。
   */
  function position(event: DragEvent) {
    const touch = event.touches?.[0]
    const x = touch?.clientX ?? event.clientX
    const y = touch?.clientY ?? event.clientY

    return typeof x === 'number' &&
      typeof y === 'number' &&
      Number.isFinite(x) &&
      Number.isFinite(y)
      ? { x, y }
      : null
  }

  /** 计算滚动后的落点，展开的会话间隙也可作为项目放置区域。 */
  function locateTarget() {
    if (!viewport || !rectangles.length) {
      return
    }

    if (pointer.x < viewport.left || pointer.x > viewport.right) {
      target.value = ''

      return
    }
    const y =
      Math.max(viewport.top, Math.min(viewport.bottom, pointer.y)) -
      viewport.top +
      scrollTop
    const row = rectangles.reduce((nearest, item) =>
      Math.abs((item.top + item.bottom) / 2 - y) <
      Math.abs((nearest.top + nearest.bottom) / 2 - y)
        ? item
        : nearest,
    )

    target.value =
      row.dataset.projectId === dragging.value ? '' : row.dataset.projectId
  }

  /** 指针停在上下边缘时持续滚动，越靠近边缘速度越快。 */
  function autoScroll() {
    if (disabled()) {
      cancel()

      return
    }

    if (!viewport || pointer.x < viewport.left || pointer.x > viewport.right) {
      return
    }
    const edge = Math.min(48, viewport.height / 3)
    const up = Math.max(
      0,
      Math.min(1, (viewport.top + edge - pointer.y) / edge),
    )
    const down = Math.max(
      0,
      Math.min(1, (pointer.y - viewport.bottom + edge) / edge),
    )
    const next = Math.max(
      0,
      Math.min(maximumScroll, scrollTop + (down - up) * 18),
    )

    if (next !== scrollTop) {
      scrollTop = next

      scrollTo(next)

      locateTarget()
    }
  }

  /** 菜单关闭并完成布局后读取项目与视口，用内容坐标避免滚动后尺寸过期。
   * @param ticket 本次长按的版本标识。
   */
  async function measure(ticket: number) {
    await nextTick()

    if (ticket !== revision || !dragging.value) {
      return
    }
    const query = uni.createSelectorQuery().in(instance?.proxy)
    let measuredRows: ProjectRect[] | null = null

    query.select('.project-scroll').boundingClientRect()

    query.select('.project-scroll-content').boundingClientRect()

    query
      .selectAll('.sortable-project-heading')
      .fields({ rect: true, dataset: true }, (result) => {
        measuredRows = result as unknown as ProjectRect[]
      })

    query.exec((results) => {
      if (ticket !== revision || !dragging.value) {
        return
      }
      const [frame, content] = results as unknown as [Rect | null, Rect | null]
      const rows = measuredRows

      if (
        !frame ||
        !content ||
        !Number.isFinite(frame.height) ||
        frame.height <= 0 ||
        !Number.isFinite(content.height) ||
        !Array.isArray(rows) ||
        rows.some(
          (row) =>
            !row?.dataset?.projectId ||
            !Number.isFinite(row.top) ||
            !Number.isFinite(row.bottom),
        )
      ) {
        cancel()

        return
      }

      viewport = frame

      maximumScroll = Math.max(0, content.height - frame.height)

      scrollTop = Math.max(0, Math.min(maximumScroll, frame.top - content.top))

      rectangles = rows.map((row) => ({
        ...row,
        top: row.top - content.top,
        bottom: row.bottom - content.top,
      }))

      locateTarget()

      scrollTimer = setInterval(autoScroll, 32)
    })
  }

  /** 丢弃计时器、迟到尺寸查询及窗口监听，取消时不提交排序。 */
  function cancel() {
    if (dragging.value) {
      ignoreClickUntil = Date.now() + 500
    }

    revision++

    clearTimeout(pressTimer)

    clearInterval(scrollTimer)

    pressTimer = undefined

    scrollTimer = undefined

    pending = ''

    dragging.value = ''

    target.value = ''

    rectangles = []

    viewport = null

    // #ifdef H5
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', move)

      window.removeEventListener('mouseup', drop)

      window.removeEventListener('blur', cancel)
    }
    // #endif
  }

  /** 长按前保留普通滚动，移动超出阈值则取消本次长按。
   * @param id 被按住名称的项目标识。
   * @param event 名称上的鼠标或触屏按下事件。
   */
  function press(id: string, event: DragEvent) {
    if (
      disabled() ||
      (event.button !== undefined && event.button !== 0) ||
      (event.touches && event.touches.length !== 1)
    ) {
      return
    }
    const point = position(event)

    if (!point) {
      return
    }

    cancel()

    pending = id

    origin = point

    pointer = point

    pressTimer = setTimeout(() => {
      if (!pending || disabled()) {
        cancel()

        return
      }

      dragging.value = pending

      pending = ''

      ignoreClickUntil = Date.now() + 500

      void measure(++revision)
    }, 400)

    // #ifdef H5
    if (!event.touches && typeof window !== 'undefined') {
      window.addEventListener('mousemove', move)

      window.addEventListener('mouseup', drop)

      window.addEventListener('blur', cancel)
    }
    // #endif
  }

  /** 更新落点，只有已进入拖动时才阻止触屏默认滚动。
   * @param event 列表中的触屏移动或窗口鼠标移动事件。
   */
  function move(event: DragEvent) {
    if (event.touches && event.touches.length !== 1) {
      cancel()

      return
    }
    const point = position(event)

    if (!point) {
      return
    }

    pointer = point

    if (pending && Math.hypot(point.x - origin.x, point.y - origin.y) > 8) {
      cancel()
    }

    if (dragging.value) {
      event.preventDefault?.()

      locateTarget()
    }
  }

  /** 松手后提交最后落点，清理状态防止下一次点击误触折叠。 */
  function drop() {
    const source = dragging.value
    const destination = target.value

    cancel()

    if (source && destination && !disabled()) {
      reorder(source, destination)
    }
  }

  /** 丢弃拖动结束后平台合成的点击。 */
  function consumeClick() {
    return Boolean(dragging.value) || Date.now() < ignoreClickUntil
  }

  /** 同步实际滚动位置；普通手势滚动时取消待触发的长按。
   * @param event 跨端滚动容器的当前位置。
   */
  function onScroll(event: { detail: { scrollTop: number } }) {
    if (pending) {
      cancel()
    }

    if (Number.isFinite(event.detail.scrollTop)) {
      scrollTop = event.detail.scrollTop

      locateTarget()
    }
  }

  watch(disabled, (value) => {
    if (value) {
      cancel()
    }
  })

  onDeactivated(cancel)

  onBeforeUnmount(cancel)

  return { dragging, target, press, move, drop, cancel, consumeClick, onScroll }
}
