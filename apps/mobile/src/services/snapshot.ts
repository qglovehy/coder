/** 比较 JSON 快照内容，忽略属性顺序及等价的缺省值。
 * @param left 当前已展示的数据。
 * @param right 新获取的快照数据。
 */
export function sameSnapshot(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true
  }

  if (
    !left ||
    !right ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return false
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameSnapshot(value, right[index]))
    )
  }

  const previous = left as Record<string, unknown>
  const incoming = right as Record<string, unknown>
  const keys = new Set([...Object.keys(previous), ...Object.keys(incoming)])

  return [...keys].every((key) => sameSnapshot(previous[key], incoming[key]))
}
