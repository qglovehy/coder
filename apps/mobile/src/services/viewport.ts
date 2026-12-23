export interface ViewportInfo {
  windowHeight: number
  screenHeight?: number
  screenTop?: number
  windowBottom?: number
  statusBarHeight?: number
  safeArea?: { top?: number; bottom?: number }
  safeAreaInsets?: {
    top?: number
    bottom?: number
    left?: number
    right?: number
  }
}

/** 只补偿仍覆盖窗口的安全区域，避免原生窗口已避让后再次留白。
 * @param info 当前窗口的位置、尺寸及系统安全区域。
 */
export function viewportInsets(info: ViewportInfo) {
  const insets = info.safeAreaInsets
  const topOffset = Math.max(0, info.screenTop || 0)
  const excludedBottom = Math.max(
    0,
    info.windowBottom || 0,
    (info.screenHeight || info.windowHeight) - topOffset - info.windowHeight,
  )
  const top = Math.max(
    0,
    insets?.top || 0,
    info.safeArea?.top || 0,
    info.statusBarHeight || 0,
  )
  const bottom = Math.max(
    0,
    insets?.bottom || 0,
    info.safeArea?.bottom === undefined
      ? 0
      : (info.screenHeight || info.windowHeight) - info.safeArea.bottom,
  )

  return {
    top: Math.max(0, top - topOffset),
    bottom: Math.max(0, bottom - excludedBottom),
    left: Math.max(0, insets?.left || 0),
    right: Math.max(0, insets?.right || 0),
  }
}
