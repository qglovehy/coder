import {
  computed,
  getCurrentInstance,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  shallowRef,
  watch,
} from 'vue'
import { message } from '@/services/message'
import { storeStorage } from '@/store/storage'

const storageKey = 'coder:workspace-omni-dock-order:v1'
const collapseStorageKey = 'coder:workspace-omni-dock-collapse:v1'
const dragThreshold = 5
type DockCollapseMode = 'narrow' | 'fixed'
type DockCollapsePreference = DockCollapseMode | 'visible'
const defaultCollapseModes = new Map<string, DockCollapseMode>([
  ['features', 'fixed'],
  ['mcp', 'fixed'],
  ['task-schedules', 'fixed'],
])
// #ifdef H5
const desktopCookie = 'coder-desktop-dock-order='
const collapseCookie = 'coder-desktop-dock-collapse='

/** 桌面窗口的网页端口可变化，排序使用按主机读取的 Cookie。 */
function usesDesktopCookie() {
  return (
    typeof window !== 'undefined' &&
    window.location?.hostname === '127.0.0.1' &&
    window.navigator.userAgent.includes('CodeRDesktop/')
  )
}

/** 读取同一桌面浏览器配置下保存的底栏偏好。
 * @param key 带等号的 Cookie 名称。
 */
function readDesktopPreference(key: string) {
  return decodeURIComponent(
    document.cookie
      .split(';')
      .map((item) => item.trim())
      .find((item) => item.startsWith(key))
      ?.slice(key.length) ?? '',
  )
}

/** 保存后读回确认，兼容禁用 Cookie 时静默拒绝写入的行为。
 * @param key 带等号的 Cookie 名称。
 * @param value 已序列化的底栏偏好。
 */
function writeDesktopPreference(key: string, value: string) {
  try {
    document.cookie =
      key +
      encodeURIComponent(value) +
      '; Path=/; Max-Age=31536000; SameSite=Strict'

    return readDesktopPreference(key) === value
  } catch {
    return false
  }
}
// #endif

interface DockPointer {
  id: number
  button?: HTMLElement
  x: number
  y: number
  from: number
  centers: number[]
}

interface DockTouchEvent {
  touches: ArrayLike<{ clientX: number; clientY: number; identifier?: number }>
  preventDefault?: () => void
}

/** 过滤无效按钮，并将新增按钮补到末尾。
 * @param raw 已序列化的按钮顺序。
 * @param defaults 当前版本提供的按钮及其默认顺序。
 */
function decodeOrder(raw: string, defaults: readonly string[]) {
  try {
    const stored: unknown = JSON.parse(raw || '[]')

    if (Array.isArray(stored)) {
      const known = new Set(defaults)
      const saved = stored.filter(
        (id): id is string => typeof id === 'string' && known.delete(id),
      )

      if (saved.length) {
        return [...saved, ...known]
      }
    }
  } catch {
    // 忽略损坏的存档。
  }
}

/** 桌面优先恢复跨端口顺序，其余平台沿用本机存储。
 * @param defaults 当前版本提供的按钮及其默认顺序。
 */
function restoreOrder(defaults: readonly string[]) {
  // #ifdef H5
  const desktop = usesDesktopCookie()

  if (desktop) {
    try {
      const order = decodeOrder(readDesktopPreference(desktopCookie), defaults)

      if (order) {
        return order
      }
    } catch {
      // 无法读取 Cookie 时尝试当前端口的旧存储。
    }
  }
  // #endif

  try {
    const order = decodeOrder(storeStorage.read(storageKey), defaults)

    if (order) {
      // #ifdef H5
      if (desktop) {
        writeDesktopPreference(desktopCookie, JSON.stringify(order))
      }
      // #endif

      return order
    }
  } catch {
    // 本机存储不可用时使用默认顺序。
  }

  return [...defaults]
}

/** 从本机恢复仍存在的按钮及有效的收起方式。
 * @param defaults 当前版本提供的按钮。
 */
function restoreCollapse(defaults: readonly string[]) {
  let raw = ''
  // #ifdef H5
  const desktop = usesDesktopCookie()

  if (desktop) {
    try {
      raw = readDesktopPreference(collapseCookie)
    } catch {
      // 无法读取 Cookie 时尝试当前地址的存储。
    }
  }
  // #endif

  try {
    const stored: unknown = JSON.parse(
      raw || storeStorage.read(collapseStorageKey) || '{}',
    )

    return new Map(
      Object.entries(stored && typeof stored === 'object' ? stored : {}).filter(
        (entry): entry is [string, DockCollapsePreference] =>
          entry[0] !== 'overflow' &&
          defaults.includes(entry[0]) &&
          (entry[1] === 'narrow' ||
            entry[1] === 'fixed' ||
            entry[1] === 'visible'),
      ),
    )
  } catch {
    return new Map<string, DockCollapsePreference>()
  }
}

/** 鼠标拖动或触屏长按时预览底栏排序，松手后保存本机顺序。
 * @param defaults 当前版本提供的按钮及其默认顺序。
 * @param narrow 当前工作区是否为窄屏布局。
 */
export function useOmniDockOrder(
  defaults: readonly string[],
  narrow = () => false,
) {
  const instance = getCurrentInstance()
  const rail = shallowRef<HTMLElement | { $el: HTMLElement } | null>(null)
  const order = shallowRef(restoreOrder(defaults))
  const collapseOverrides = shallowRef(restoreCollapse(defaults))
  const collapse = computed(
    () => new Map([...defaultCollapseModes, ...collapseOverrides.value]),
  )
  const collapsedOrder = computed(() =>
    order.value.filter((id) => {
      const mode = collapse.value.get(id)

      return mode === 'fixed' || (mode === 'narrow' && narrow())
    }),
  )
  const visibleOrder = computed(() =>
    order.value.filter((id) =>
      id === 'overflow'
        ? collapsedOrder.value.length > 0
        : !collapsedOrder.value.includes(id),
    ),
  )
  const drag = shallowRef<{ from: number; to: number; offset: number } | null>(
    null,
  )
  let pointer: DockPointer | null = null
  let listeners: AbortController | undefined
  let suppressClick = false
  let ignoreClickUntil = 0
  let touchHeld = false
  let pressTimer: ReturnType<typeof setTimeout> | undefined
  let touchPress: { from: number; x: number; y: number; id: number } | undefined
  let revision = 0

  /** 应用按钮的收起方式并保存到本机。
   * @param id 底栏按钮。
   * @param mode 收起方式，省略时恢复到底栏。
   */
  function setCollapse(id: string, mode?: DockCollapseMode) {
    const preference = mode ?? 'visible'

    if (
      id === 'overflow' ||
      !defaults.includes(id) ||
      (collapse.value.get(id) ?? 'visible') === preference
    ) {
      return
    }
    const next = new Map(collapseOverrides.value)

    if (preference === (defaultCollapseModes.get(id) ?? 'visible')) {
      next.delete(id)
    } else {
      next.set(id, preference)
    }

    collapseOverrides.value = next
    const serialized = JSON.stringify(Object.fromEntries(next))

    // #ifdef H5
    const desktop = usesDesktopCookie()

    if (desktop && writeDesktopPreference(collapseCookie, serialized)) {
      return
    }
    // #endif

    try {
      storeStorage.write(collapseStorageKey, serialized)

      // #ifdef H5
      if (desktop) {
        message.warning('收起设置已保存在当前地址，端口变化时可能无法恢复')
      }
      // #endif
    } catch {
      message.warning('已调整底栏，暂时无法保存收起设置')
    }
  }

  /** 记录按下位置和未受动画影响的各按钮中心。
   * @param event 底栏收到的指针按下事件。
   */
  function begin(event: PointerEvent) {
    if (pointer || event.button !== 0) {
      return
    }

    suppressClick = false
    const element = event.currentTarget
    const target = event.target

    if (
      event.pointerType !== 'mouse' ||
      !(element instanceof HTMLElement) ||
      !(target instanceof Element)
    ) {
      return
    }

    const button = target.closest<HTMLElement>('.omni-dock-button')
    const buttons = Array.from(element.children) as HTMLElement[]
    const from = button ? buttons.indexOf(button) : -1

    if (!button || from === -1) {
      return
    }

    button.setPointerCapture(event.pointerId)

    pointer = {
      id: event.pointerId,
      button,
      x: event.clientX,
      y: event.clientY,
      from,
      centers: buttons.map((item) => item.offsetLeft + item.offsetWidth / 2),
    }
  }

  /** 跟随鼠标移动，根据最近的槽位更新插入位置。
   * @param event 底栏收到的指针移动事件。
   */
  function move(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) {
      return
    }

    moveTo(event.clientX, event.clientY)
  }

  /** 共用鼠标与触屏的槽位计算，拖动过程不修改持久顺序。
   * @param clientX 当前水平坐标。
   * @param clientY 当前垂直坐标。
   */
  function moveTo(clientX: number, clientY: number) {
    if (!pointer) {
      return
    }
    const { x, y, from, centers } = pointer
    const dx = clientX - x

    if (!drag.value && Math.hypot(dx, clientY - y) < dragThreshold) {
      return
    }

    suppressClick = true
    const center = Math.max(
      centers[0],
      Math.min(centers[centers.length - 1], centers[from] + dx),
    )
    const next = centers.findIndex(
      (item, index) => center <= (item + (centers[index + 1] ?? item)) / 2,
    )

    drag.value = { from, to: next, offset: center - centers[from] }
  }

  /** 让经过的按钮依次向左或向右让出一个位置。
   * @param index 按钮在原顺序中的位置。
   */
  function buttonOffset(index: number) {
    if (!pointer || !drag.value) {
      return
    }

    const { from, to, offset } = drag.value
    const { centers } = pointer
    const shift =
      from < index && index <= to ? -1 : to <= index && index < from ? 1 : 0
    const translate =
      index === from ? offset : centers[index + shift] - centers[index]

    return { translate: `${translate}px` }
  }

  /** 结束预览并释放鼠标，不提交顺序。 */
  function reset() {
    const previous = pointer

    pointer = null

    drag.value = null

    revision++

    clearTimeout(pressTimer)

    touchPress = undefined

    touchHeld = false

    if (previous?.button?.hasPointerCapture(previous.id)) {
      previous.button.releasePointerCapture(previous.id)
    }
  }

  /** 松手时提交最终位置，普通点击无需写入。
   * @param event 底栏收到的指针松开事件。
   */
  function drop(event: PointerEvent) {
    if (!pointer || pointer.id !== event.pointerId) {
      return
    }

    if (drag.value) {
      move(event)
    }

    commit()
  }

  /** 松手时统一提交顺序，取消操作不经过此入口。 */
  function commit() {
    const final = drag.value

    reset()

    if (!final || final.from === final.to) {
      return
    }

    const visibleIds = visibleOrder.value
    const visible = [...visibleIds]
    const [moved] = visible.splice(final.from, 1)

    visible.splice(final.to, 0, moved)
    let index = 0
    const next = order.value.map((id) =>
      visibleIds.includes(id) ? visible[index++] : id,
    )

    order.value = next

    const serialized = JSON.stringify(next)

    // #ifdef H5
    const desktop = usesDesktopCookie()

    if (desktop && writeDesktopPreference(desktopCookie, serialized)) {
      return
    }
    // #endif

    try {
      storeStorage.write(storageKey, serialized)

      // #ifdef H5
      if (desktop) {
        message.warning('按钮顺序已保存在当前地址，端口变化时可能无法恢复')
      }
      // #endif
    } catch {
      message.warning('按钮已重新排列，暂时无法保存顺序')
    }
  }

  /** 指针被系统取消或丢失捕获时恢复原顺序。
   * @param event 中断本次操作的指针事件。
   */
  function cancel(event: PointerEvent) {
    if (pointer?.id === event.pointerId) {
      reset()
    }
  }

  /** 拦住拖动产生的鼠标点击和双击。
   * @param event 底栏捕获到的点击事件。
   */
  function filterClick(event: MouseEvent) {
    if (suppressClick && event.detail > 0) {
      event.preventDefault()

      event.stopImmediatePropagation()
    }
  }

  /** Esc 优先取消正在进行的排序。
   * @param event 页面捕获到的键盘事件。
   */
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && drag.value) {
      event.stopPropagation()

      reset()
    }
  }

  /** 触屏按住后通过跨端尺寸查询进入排序，不依赖 App 逻辑层 DOM。
   * @param index 按钮在当前顺序中的位置。
   * @param event 单指触摸事件。
   */
  function touchStart(index: number, event: DockTouchEvent) {
    if (
      event.touches.length !== 1 ||
      index < 0 ||
      index >= visibleOrder.value.length
    ) {
      touchCancel()

      return
    }

    touchCancel()

    suppressClick = false

    ignoreClickUntil = 0
    const point = event.touches[0]

    if (!Number.isFinite(point.clientX) || !Number.isFinite(point.clientY)) {
      return
    }

    touchPress = {
      from: index,
      x: point.clientX,
      y: point.clientY,
      id: point.identifier ?? 0,
    }
    const ticket = revision

    pressTimer = setTimeout(() => {
      touchHeld = true
      const query = uni.createSelectorQuery().in(instance?.proxy)

      query.selectAll('.omni-dock-button').boundingClientRect((result) => {
        if (ticket !== revision || !touchPress) {
          return
        }
        const rows = result as unknown as { left: number; width: number }[]

        if (
          !Array.isArray(rows) ||
          rows.length !== visibleOrder.value.length ||
          rows.some(
            (row) =>
              !Number.isFinite(row.left) ||
              !Number.isFinite(row.width) ||
              row.width <= 0,
          )
        ) {
          touchCancel()

          return
        }
        const press = touchPress

        pointer = {
          id: press.id,
          from: press.from,
          x: press.x,
          y: press.y,
          centers: rows.map((row) => row.left + row.width / 2),
        }

        drag.value = { from: press.from, to: press.from, offset: 0 }
      })

      query.exec()
    }, 450)
  }

  /** 长按前滑动取消排序，进入排序后跟随同一根手指。
   * @param event 当前触屏坐标。
   */
  function touchMove(event: DockTouchEvent) {
    if (!touchPress) {
      return
    }
    const point = event.touches[0]

    if (
      event.touches.length !== 1 ||
      (point.identifier ?? 0) !== touchPress.id ||
      !Number.isFinite(point.clientX) ||
      !Number.isFinite(point.clientY)
    ) {
      touchCancel()

      return
    }

    if (!drag.value) {
      if (
        Math.hypot(
          point.clientX - touchPress.x,
          point.clientY - touchPress.y,
        ) >= dragThreshold
      ) {
        touchCancel()
      }

      return
    }

    event.preventDefault?.()

    moveTo(point.clientX, point.clientY)
  }

  /** 触屏松手提交排序，原地长按则返回按钮位置以打开菜单。 */
  function touchEnd() {
    const menuIndex = touchHeld && !suppressClick ? drag.value?.from : undefined

    if (touchHeld) {
      ignoreClickUntil = Date.now() + 600
    }

    commit()

    return menuIndex
  }

  /** 多指、系统中断或离开组件时撤销预览，不写入顺序。 */
  function touchCancel() {
    if (touchHeld) {
      ignoreClickUntil = Date.now() + 600
    }

    reset()
  }

  /** App 包装点击没有鼠标 detail，通过手势状态防止拖动后的误触。 */
  function consumeClick() {
    return touchHeld || Boolean(drag.value) || Date.now() < ignoreClickUntil
  }

  // #ifdef H5
  onMounted(() => {
    const root = rail.value

    if (typeof window === 'undefined' || !root) {
      return
    }

    const element = '$el' in root ? root.$el : root

    if (!(element instanceof HTMLElement)) {
      return
    }

    // uni-view 会包装部分事件，拖动需要浏览器原生指针事件。
    listeners = new AbortController()
    const { signal } = listeners

    element.addEventListener('pointerdown', begin, { signal })

    element.addEventListener('pointermove', move, { signal })

    element.addEventListener('pointerup', drop, { signal })

    element.addEventListener('pointercancel', cancel, { signal })

    element.addEventListener('lostpointercapture', cancel, { signal })

    element.addEventListener('dragstart', (event) => event.preventDefault(), {
      signal,
    })

    element.addEventListener('click', filterClick, { capture: true, signal })

    element.addEventListener('dblclick', filterClick, { capture: true, signal })

    window.addEventListener('keydown', onKeydown, { capture: true, signal })

    window.addEventListener('blur', reset, { signal })

    window.addEventListener('resize', reset, { signal })
  })
  // #endif

  onDeactivated(touchCancel)

  watch(
    visibleOrder,
    () => {
      if (pointer || touchPress) {
        touchCancel()
      }
    },
    { flush: 'sync' },
  )

  onBeforeUnmount(() => {
    listeners?.abort()

    reset()
  })

  return {
    rail,
    order,
    visibleOrder,
    collapsedOrder,
    collapse,
    setCollapse,
    drag,
    buttonOffset,
    touchStart,
    touchMove,
    touchEnd,
    touchCancel,
    consumeClick,
  }
}
