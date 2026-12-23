/** Read required text fields without accepting missing or whitespace-only values.
 * @param value Request field.
 * @param label Human-readable field name.
 */
export function requiredText(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(label + '不能为空')
  }

  return value.trim()
}
