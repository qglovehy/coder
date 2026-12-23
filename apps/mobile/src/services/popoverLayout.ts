export interface PopoverAnchor {
  left: number
  top: number
  bottom: number
  right?: number
  width?: number
}

/** 按实时可见视口约束弹层，空间不足时切换到触发器另一侧。
 * @param anchor 触发器的视口坐标。
 * @param viewport 当前可见视口宽高。
 * @param preferredWidth 弹层期望宽度。
 * @param placement 优先在触发器上方、下方或右侧展示。
 * @param preferredHeight 弹层可用的最大高度。
 * @param positioning 相对视口或触发器父容器的定位方式。
 * @param gap 弹层与触发器之间的间距，默认 8px，紧贴展示时传 0。
 * @param bounds 可选的顶栏下边界及水平居中方式。
 */
export function popoverLayout(
  anchor: PopoverAnchor,
  viewport: { width: number; height: number },
  preferredWidth: number,
  placement: 'above' | 'below' | 'right',
  preferredHeight = 360,
  positioning: 'fixed' | 'absolute' = 'fixed',
  gap = 8,
  bounds: { top?: number; centered?: boolean } = {},
) {
  const margin = Math.min(
    12,
    Math.max(0, Math.min(viewport.width, viewport.height) / 4),
  )
  const width = Math.max(
    1,
    Math.min(preferredWidth, viewport.width - margin * 2),
  )
  const topMargin = Math.max(
    margin,
    Math.min(bounds.top ?? 0, viewport.height - 2 * margin),
  )
  const anchorLeft = bounds.centered
    ? (anchor.left +
        (anchor.right ?? anchor.left + (anchor.width ?? 0)) -
        width) /
      2
    : anchor.left
  const left = Math.max(
    margin,
    Math.min(anchorLeft, viewport.width - width - margin),
  )

  if (placement === 'right') {
    const right = anchor.right ?? anchor.left + (anchor.width ?? 0)
    const height = Math.max(
      1,
      Math.min(preferredHeight, viewport.height - margin * 2),
    )
    const horizontal =
      right + gap + width <= viewport.width - margin
        ? right + gap
        : anchor.left - gap - width >= margin
          ? anchor.left - gap - width
          : left
    const top = Math.max(
      margin,
      Math.min(anchor.top, viewport.height - margin - height),
    )

    return {
      position: positioning,
      left:
        (positioning === 'absolute' ? horizontal - anchor.left : horizontal) +
        'px',
      right: 'auto',
      top: (positioning === 'absolute' ? top - anchor.top : top) + 'px',
      bottom: 'auto',
      width: width + 'px',
      maxHeight: height + 'px',
      transform: 'none',
      overflowY: 'auto',
      boxSizing: 'border-box',
      zIndex: '50',
    }
  }
  const above = Math.max(0, anchor.top - topMargin - gap)
  const below = Math.max(
    0,
    viewport.height - Math.max(topMargin, anchor.bottom + gap) - margin,
  )
  const side =
    placement === 'above'
      ? above >= Math.min(100, below)
        ? 'above'
        : 'below'
      : below >= Math.min(100, above)
        ? 'below'
        : 'above'
  const available = side === 'above' ? above : below

  return {
    position: positioning,
    left: (positioning === 'absolute' ? left - anchor.left : left) + 'px',
    right: 'auto',
    width: width + 'px',
    top:
      positioning === 'absolute'
        ? side === 'below'
          ? `calc(100% + ${gap}px)`
          : 'auto'
        : side === 'below'
          ? Math.max(
              topMargin,
              Math.min(anchor.bottom + gap, viewport.height - margin - 1),
            ) + 'px'
          : Math.max(
              topMargin + 1,
              Math.min(anchor.top - gap, viewport.height - margin),
            ) + 'px',
    // 上方弹层直接锚定按钮顶部，避免用可见视口高度倒算 CSS bottom 产生偏移。
    bottom:
      positioning === 'absolute' && side === 'above'
        ? `calc(100% + ${gap}px)`
        : 'auto',
    transform:
      positioning === 'fixed' && side === 'above'
        ? 'translateY(-100%)'
        : 'none',
    maxHeight:
      Math.max(
        1,
        Math.min(preferredHeight, available, viewport.height - margin * 2),
      ) + 'px',
    overflowY: 'auto',
    boxSizing: 'border-box',
    zIndex: '50',
  }
}
