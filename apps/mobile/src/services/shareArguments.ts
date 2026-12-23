export interface ShareArguments {
  uris: string[]
  text: string
  mime: string
  shared: boolean
}

/** 从第三方启动参数提取分享文件，仅解析明确的字段，不接收远程下载地址。
 * @param raw DCloud runtime.arguments 返回的原始字符串。
 */
export function parseShareArguments(raw: string): ShareArguments {
  const result: ShareArguments = { uris: [], text: '', mime: '', shared: false }

  if (!raw || raw.length > 200000) {
    return result
  }

  /** 接收单个文件 URI 或 URI 数组，并限制数量。
   * @param value 启动参数中的文件字段。
   */
  function add(value: unknown) {
    const values = Array.isArray(value) ? value : [value]

    for (const item of values) {
      if (
        typeof item === 'string' &&
        new RegExp('^(content|file):\\/\\/').test(item) &&
        item.length <= 8192 &&
        !result.uris.includes(item) &&
        result.uris.length < 9
      ) {
        result.uris.push(item)
      }
    }
  }

  if (new RegExp('^(content|file):\\/\\/').test(raw)) {
    add(raw)

    result.shared = true

    return result
  }

  try {
    const parsed: unknown = JSON.parse(raw)

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return result
    }
    const root = parsed as Record<string, unknown>
    const groups = [root]

    for (const key of ['extras', 'extra', 'intent']) {
      const value = root[key]

      if (value && typeof value === 'object' && !Array.isArray(value)) {
        groups.push(value as Record<string, unknown>)
      }
    }

    for (const group of groups) {
      for (const key of [
        'android.intent.extra.STREAM',
        'stream',
        'uri',
        'uris',
        'data',
        'fileUri',
        'filePath',
      ]) {
        add(group[key])
      }

      if (
        group.action === 'android.intent.action.SEND' ||
        group.action === 'android.intent.action.SEND_MULTIPLE'
      ) {
        result.shared = true
      }
      const mime = group.mimeType || group.type

      if (typeof mime === 'string' && new RegExp('^[\\w.+-]+\\/[\\w.+*-]+$').test(mime)) {
        result.mime = mime
      }
      const text = group['android.intent.extra.TEXT']

      if (typeof text === 'string') {
        result.text = text.slice(0, 50000)

        result.shared = true
      }
    }

    if (result.shared || result.uris.length) {
      const text = root.text

      if (!result.text && typeof text === 'string') {
        result.text = text.slice(0, 50000)
      }
    }

    result.shared ||= result.uris.length > 0
  } catch {
    // URL Scheme 或无效 JSON 不视为文件分享。
  }

  return result
}
