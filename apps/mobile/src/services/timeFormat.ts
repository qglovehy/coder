/** 部分 App 没有完整的 Intl，提醒仍按设备本地时间设置。 */
export function localTimeZoneLabel(): string {
  try {
    const zone = globalThis.Intl?.DateTimeFormat?.().resolvedOptions().timeZone

    return zone ? `${zone} 时间` : '本地时间'
  } catch {
    return '本地时间'
  }
}

/** 格式化设备本地时区的时分，不依赖 App 运行环境的 Intl。
 * @param timestamp 毫秒级时间戳。
 */
export function formatClock(timestamp: number): string {
  const date = new Date(timestamp)

  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
    return '--'
  }

  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** 按设备本地时间显示日期与时分，兼容没有 Intl 的 App。
 * @param timestamp 毫秒级时间戳。
 * @param includeYear 提醒等跨年内容显示年份。
 */
export function formatLocalDateTime(
  timestamp: number,
  includeYear = false,
): string {
  const date = new Date(timestamp)

  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
    return '--'
  }

  return `${includeYear ? date.getFullYear() + '/' : ''}${date.getMonth() + 1}/${date.getDate()} ${formatClock(timestamp)}`
}

/** 格式化额度重置时间，保留服务提供的秒级时间精度。
 * @param timestamp Unix 秒级时间戳。
 */
export function formatQuotaReset(timestamp: number): string {
  const date = new Date(timestamp * 1000)

  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
    return '--'
  }

  return `${date.getMonth() + 1}/${date.getDate()} ${formatClock(timestamp * 1000)}`
}
