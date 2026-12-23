/** 在视口内定位提示，优先放在触发元素下方，空间不足时翻到上方。
 * @param anchor 触发元素的视口位置。
 * @param width 提示实际宽度。
 * @param height 提示实际高度。
 * @param viewport 当前可见视口边界。
 */
export function tooltipPosition(
  anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  width: number,
  height: number,
  viewport: { left: number; top: number; width: number; height: number },
) {
  const minLeft = viewport.left + 8
  const minTop = viewport.top + 8
  const maxLeft = Math.max(minLeft, viewport.left + viewport.width - width - 8)
  const maxTop = Math.max(minTop, viewport.top + viewport.height - height - 8)
  const below = anchor.bottom + 8
  const top = below <= maxTop ? below : anchor.top - height - 8

  return {
    left: Math.min(
      maxLeft,
      Math.max(minLeft, (anchor.left + anchor.right - width) / 2),
    ),
    top: Math.min(maxTop, Math.max(minTop, top)),
  }
}

/** 委托处理提示，不增加触发元素包装层，避免改变布局和滚动容器裁切。
 * @param page 当前页面文档。
 * @param view 当前页面窗口。
 */
export function installTooltips(
  page: Document = document,
  view: Window = window,
) {
  const selector =
    '[data-tooltip], [title], button[aria-label], uni-button[aria-label]'
  const tooltip = page.createElement('div')
  const id = 'coder-tooltip'
  let anchor: Element | null = null
  let hovered: Element | null = null
  let focused: Element | null = null
  let timer = 0
  let observer: MutationObserver | undefined

  tooltip.id = id

  tooltip.className = 'app-tooltip'

  tooltip.setAttribute('role', 'tooltip')

  /** 找到事件目标所属的提示触发元素。
   * @param target 原始事件目标。
   */
  function trigger(target: EventTarget | null) {
    const element = target instanceof Element ? target.closest(selector) : null
    const title = element?.getAttribute('title')

    // 富文本或后续新增控件仍可能提供原生 title，首次交互时一并接管。
    if (element && title !== null && title !== undefined) {
      if (element.getAttribute('data-tooltip') === null) {
        element.setAttribute('data-tooltip', title)
      }

      element.removeAttribute('title')
    }

    return element
  }

  /** 读取显式提示或按钮的无障碍名称，空值用于关闭提示。
   * @param element 当前触发元素。
   */
  function label(element: Element) {
    return (
      element.getAttribute('data-tooltip') ??
      element.getAttribute('aria-label') ??
      ''
    ).trim()
  }

  /** 清理本提示的描述关系，保留元素已有的其他无障碍描述。 */
  function hide() {
    view.clearTimeout(timer)

    observer?.disconnect()

    if (anchor) {
      const descriptions = (anchor.getAttribute('aria-describedby') || '')
        .split(new RegExp('\\s+'))
        .filter((value) => value && value !== id)

      if (descriptions.length) {
        anchor.setAttribute('aria-describedby', descriptions.join(' '))
      } else {
        anchor.removeAttribute('aria-describedby')
      }
    }

    anchor = null

    tooltip.remove()
  }

  /** 更新动态提示及边缘定位；元素被卸载后立即清理。 */
  function refresh() {
    if (!anchor?.isConnected || !label(anchor)) {
      hide()

      return
    }

    const text = label(anchor)

    tooltip.className =
      'app-tooltip ' +
      (page.documentElement.dataset?.theme === 'light'
        ? 'theme-light'
        : 'theme-dark')

    if (tooltip.textContent !== text) {
      tooltip.textContent = text
    }

    const viewport = view.visualViewport
    const bounds = {
      left: viewport?.offsetLeft || 0,
      top: viewport?.offsetTop || 0,
      width: viewport?.width || page.documentElement.clientWidth,
      height: viewport?.height || page.documentElement.clientHeight,
    }

    tooltip.style.maxWidth =
      Math.max(0, Math.min(320, bounds.width - 16)) + 'px'

    tooltip.style.maxHeight = Math.max(0, bounds.height - 16) + 'px'
    const position = tooltipPosition(
      anchor.getBoundingClientRect(),
      tooltip.offsetWidth,
      tooltip.offsetHeight,
      bounds,
    )

    tooltip.style.left = position.left + 'px'

    tooltip.style.top = position.top + 'px'
  }

  /** 延迟展示当前提示，快速移过图标时不闪烁。
   * @param element 需要展示提示的元素。
   */
  function show(element: Element | null) {
    if (element === anchor) {
      return
    }

    hide()

    if (!element || !label(element)) {
      return
    }

    timer = view.setTimeout(() => {
      if (!element.isConnected) {
        return
      }

      anchor = element
      const descriptions = new Set(
        (element.getAttribute('aria-describedby') || '')
          .split(new RegExp('\\s+'))
          .filter(Boolean),
      )

      descriptions.add(id)

      element.setAttribute('aria-describedby', [...descriptions].join(' '))

      page.body.append(tooltip)

      refresh()

      if (!anchor) {
        return
      }

      observer = new MutationObserver(refresh)

      observer.observe(page.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-tooltip', 'aria-label'],
      })

      observer.observe(page.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      })
    }, 400)
  }

  /** 在鼠标悬停或键盘聚焦时展示，触屏点击不模拟悬停。
   * @param event 鼠标或键盘聚焦事件。
   */
  function enter(event: Event) {
    if (event.type === 'pointerover') {
      if ((event as PointerEvent).pointerType !== 'mouse') {
        return
      }

      if (event.target instanceof Node && tooltip.contains(event.target)) {
        view.clearTimeout(timer)

        return
      }

      hovered = trigger(event.target)
    } else {
      focused = trigger(event.target)

      if (!focused?.matches(':focus-visible')) {
        focused = null

        return
      }
    }

    show(hovered || focused)
  }

  /** 保留提示本身的悬停，离开触发区域后再隐藏。
   * @param event 指针离开或焦点离开事件。
   */
  function leave(event: Event) {
    const next = (event as MouseEvent | FocusEvent).relatedTarget

    if (event.type === 'pointerout') {
      if ((event as PointerEvent).pointerType !== 'mouse') {
        return
      }

      if (next instanceof Node && tooltip.contains(next)) {
        view.clearTimeout(timer)

        return
      }

      hovered = trigger(next)
    } else {
      focused = trigger(next)
    }

    view.clearTimeout(timer)

    if (hovered || focused) {
      show(hovered || focused)
    } else {
      timer = view.setTimeout(hide, 120)
    }
  }

  /** 交互、页面隐藏或 Escape 后收起提示。
   * @param event 触发关闭的浏览器事件。
   */
  function dismiss(event: Event) {
    if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Escape') {
      return
    }

    if (event.type === 'scroll' && event.target === tooltip) {
      return
    }

    hovered = null

    focused = null

    hide()
  }

  const bindings: [EventTarget, string, EventListener, boolean][] = [
    [page, 'pointerover', enter, true],
    [page, 'pointerout', leave, true],
    [page, 'focusin', enter, true],
    [page, 'focusout', leave, true],
    [page, 'pointerdown', dismiss, true],
    [page, 'keydown', dismiss, true],
    [page, 'scroll', dismiss, true],
    [page, 'visibilitychange', dismiss, true],
    [view, 'blur', dismiss, false],
    [view, 'resize', dismiss, false],
  ]

  if (view.visualViewport) {
    bindings.push(
      [view.visualViewport, 'resize', dismiss, false],
      [view.visualViewport, 'scroll', dismiss, false],
    )
  }

  for (const [target, type, listener, capture] of bindings) {
    target.addEventListener(type, listener, capture)
  }

  return () => {
    hide()

    for (const [target, type, listener, capture] of bindings) {
      target.removeEventListener(type, listener, capture)
    }
  }
}
