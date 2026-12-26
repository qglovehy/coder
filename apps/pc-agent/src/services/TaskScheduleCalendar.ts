// 国务院办公厅公布的全国放假及补班日期，使用北京时间。
const chinaCalendar: Record<
  number,
  { holidays: [number, number][]; makeup: number[] }
> = {
  // 国办发明电〔2025〕7号
  2026: {
    holidays: [
      [101, 103],
      [215, 223],
      [404, 406],
      [501, 505],
      [619, 621],
      [925, 927],
      [1001, 1007],
    ],
    makeup: [104, 214, 228, 509, 920, 1010],
  },
  // 国办发明电〔2026〕10号
  2027: {
    holidays: [
      [101, 103],
      [205, 213],
      [403, 405],
      [501, 505],
      [609, 609],
      [915, 915],
      [1001, 1007],
    ],
    makeup: [131, 214, 508, 926, 1009],
  },
}

export const chinaCalendarYears = Object.keys(chinaCalendar).map(Number)
const chinaOffset = 8 * 60 * 60 * 1000

/** 从开始时间起找下一个符合官方放假或补班安排的北京时间。 */
export function nextChinaCalendarTime(
  at: number,
  repeat: 'workday' | 'holiday',
  now: number,
) {
  const anchor = new Date(at + chinaOffset)
  const next = new Date(Math.max(at, now + 1) + chinaOffset)

  next.setUTCHours(
    anchor.getUTCHours(),
    anchor.getUTCMinutes(),
    anchor.getUTCSeconds(),
    anchor.getUTCMilliseconds(),
  )

  if (+next - chinaOffset < at || +next - chinaOffset <= now) {
    next.setUTCDate(next.getUTCDate() + 1)
  }

  for (;;) {
    const calendar = chinaCalendar[next.getUTCFullYear()]

    if (!calendar) {
      return null
    }
    const date = (next.getUTCMonth() + 1) * 100 + next.getUTCDate()
    const holiday = calendar.holidays.some(
      ([start, end]) => date >= start && date <= end,
    )
    const workday =
      calendar.makeup.includes(date) ||
      (!holiday && next.getUTCDay() >= 1 && next.getUTCDay() <= 5)

    if (repeat === 'holiday' ? holiday : workday) {
      return +next - chinaOffset
    }

    next.setUTCDate(next.getUTCDate() + 1)
  }
}
