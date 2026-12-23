export interface ResizePosition {
  clientX?: number
  touches?: ArrayLike<{ clientX: number }>
  detail?: { x?: number }
  preventDefault?: () => void
}

/** 读取浏览器指针和 uni-app 触摸坐标，不把缺失坐标当作零。
 * @param event 平台报告的移动或按下事件。
 */
export function resizeX(event: ResizePosition): number | undefined {
  const x = event.clientX ?? event.touches?.[0]?.clientX ?? event.detail?.x

  return typeof x === 'number' && Number.isFinite(x) ? x : undefined
}

/** 将拖动位移限制在当前窗口允许的侧栏尺寸内。
 * @param startWidth 拖动开始时的侧栏宽度。
 * @param startX 拖动起点的横坐标。
 * @param x 当前横坐标。
 * @param maximum 当前视口下允许的最大宽度。
 */
export function resizedWidth(
  startWidth: number,
  startX: number,
  x: number,
  maximum: number,
) {
  return Math.max(180, Math.min(maximum, startWidth + x - startX))
}
