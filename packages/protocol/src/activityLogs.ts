export type ActivityLogLevel = 'info' | 'warn' | 'error'

export interface ClientActivity {
  id: string
  at: string
  event: string
  level: ActivityLogLevel
  details: unknown
}

export interface ActivityLogFile {
  id: string
  name: string
  bytes: number
  modifiedAt: string
}

export interface ActivityLogList {
  directory: string
  days: string[]
  day: string
  files: ActivityLogFile[]
  hasMore: boolean
  error: string
}

export interface ActivityLogPage {
  id: string
  path: string
  text: string
  offset: number
  nextOffset: number
  totalBytes: number
}

const credentialKey = new RegExp(
  '^(?:token|password|passwd|pass|authorization|authorizationcode|callbackurl|usercode|cookie|setcookie|apikey|secret|secretid|accesskey|secretkey|privatekey|credential|frpconfig|smtp[^ ]*password)$',
  'i',
)
const binaryKey = new RegExp(
  '^(?:data|base64|bytes|buffer|audiobase64|imagebase64)$',
  'i',
)
const conversationKey = new RegExp(
  '^(?:text|prompt|messages|turns|items|content|body|input|output|stdout|stderr|delta|diff|command|args|arguments|answers|question|questions|plan|preview|snippet|transcript|instructions|customInstructions|systemPrompt|description|reasoning|summary|html|image|screenshot)$',
  'i',
)

/** 只保留操作元数据；会话正文、提示词、工具输入输出及二进制只保留数量。
 * @param value 业务参数、响应或事件。
 */
export function activityMetadata(value: unknown): unknown {
  const seen = new WeakSet<object>()

  /** 正文只保留长度或条数，重复脱敏时保持摘要不变。
   * @param field 原始正文或已生成的摘要。
   */
  function omit(field: unknown) {
    if (typeof field === 'string') {
      return { omitted: true, characters: field.length }
    }

    if (Array.isArray(field)) {
      return { omitted: true, count: field.length }
    }
    const summary = field as { characters?: unknown; count?: unknown } | null

    return {
      omitted: true,
      ...(typeof summary?.characters === 'number'
        ? { characters: summary.characters }
        : {}),
      ...(typeof summary?.count === 'number' ? { count: summary.count } : {}),
    }
  }

  /** 限制运行错误对象的循环引用与深度，日志不能影响原操作。
   * @param item 当前节点。
   * @param depth 当前嵌套层数。
   */
  function visit(item: unknown, depth: number): unknown {
    if (item instanceof Error || !item || typeof item !== 'object') {
      return item
    }

    if (depth > 16 || seen.has(item)) {
      return '[不可展开]'
    }

    seen.add(item)

    if (Array.isArray(item)) {
      return item.slice(0, 1000).map((field) => visit(field, depth + 1))
    }

    return Object.fromEntries(
      Object.entries(item).map(([key, field]) => [
        key,
        conversationKey.test(key) ||
        (binaryKey.test(key) && typeof field !== 'number')
          ? omit(field)
          : visit(field, depth + 1),
      ]),
    )
  }

  return visit(value, 0)
}

/** 判断凭据字段；用归一化名称兼容 API Key、连接口令及环境变量。
 * @param key 原始字段名。
 */
export function activitySecretKey(key: string) {
  const name = key.replace(new RegExp('[-_\\s]', 'g'), '')

  return (
    credentialKey.test(name) ||
    new RegExp(
      '(?:token|secret|secretid|secretkey|apikey|password|privatekey|smtppass)$',
      'i',
    ).test(name)
  )
}

/** 清理诊断数据中的凭据和二进制，保留操作、文字及关联标识。
 * @param value 待记录的业务数据。
 * @param secrets 已知口令和密钥，仅在内存用于替换。
 */
export function sanitizeActivity(
  value: unknown,
  secrets: Iterable<string> = [],
): unknown {
  const protectedValues = [...secrets]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  const seen = new WeakSet<object>()

  /** 清理文本中的已知密钥和常见凭据格式。
   * @param text 业务文本或错误堆栈。
   */
  function clean(text: string) {
    let result = text

    for (const secret of protectedValues) {
      result = result.split(secret).join('[已隐藏]')
    }

    result = result
      .replace(
        new RegExp(
          '("(?:text|prompt|content|input|output|delta|diff|customInstructions|instructions)"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"',
          'gi',
        ),
        '$1"[正文已省略]"',
      )
      .replace(
        new RegExp(
          '((?:text|prompt|content|input|output|payload|data)\\s*=\\s*)[^\\r\\n]*',
          'gi',
        ),
        '$1[正文已省略]',
      )
      .replace(new RegExp('Bearer\\s+[^\\s"\'<>]+', 'gi'), 'Bearer [已隐藏]')
      .replace(
        new RegExp(
          '((?:token|password|api[-_]?key|secret|authorization)["\']?\\s*[:=]\\s*)(?:"[^"]*"|\'[^\']*\'|[^\\s,;&}]+)',
          'gi',
        ),
        '$1[已隐藏]',
      )
      .replace(
        new RegExp(
          '([?&](?:[^=&\\s]*(?:token|key|secret|password)|auth|code|state)=)[^&#\\s]*',
          'gi',
        ),
        '$1[已隐藏]',
      )
      .replace(new RegExp(':\\/\\/[^\\s/@]+:[^\\s/@]+@', 'g'), '://[已隐藏]@')
      .replace(
        new RegExp(
          '-----BEGIN [^-]*PRIVATE KEY-----[\\s\\S]*?-----END [^-]*PRIVATE KEY-----',
          'g',
        ),
        '[私钥已隐藏]',
      )
      .replace(new RegExp('\\bsk-[a-zA-Z0-9_-]{12,}', 'g'), '[密钥已隐藏]')
      .replace(
        new RegExp('data:[^;,\\s]+;base64,[a-zA-Z0-9+/=]+', 'g'),
        '[二进制已省略]',
      )

    return result.length > 131072
      ? result.slice(0, 131072) + `[省略 ${result.length - 131072} 字符]`
      : result
  }

  /** 有界遍历，防止循环引用或异常深度干扰业务。
   * @param item 当前节点。
   * @param depth 当前嵌套深度。
   */
  function visit(item: unknown, depth: number): unknown {
    if (typeof item === 'string') {
      return clean(item)
    }

    if (
      item === null ||
      typeof item === 'number' ||
      typeof item === 'boolean'
    ) {
      return item
    }

    if (item === undefined) {
      return null
    }

    if (item instanceof Error) {
      return {
        name: item.name,
        message: clean(item.message),
        stack: clean(item.stack || ''),
      }
    }

    if (typeof item !== 'object' || depth > 16 || seen.has(item)) {
      return '[不可展开]'
    }

    seen.add(item)

    if (Array.isArray(item)) {
      const result = item.slice(0, 1000).map((field) => visit(field, depth + 1))

      if (item.length > 1000) {
        result.push(`[其余 ${item.length - 1000} 项已省略]`)
      }

      return result
    }

    return Object.fromEntries(
      Object.entries(item).map(([key, field]) => [
        key,
        activitySecretKey(key)
          ? '[已隐藏]'
          : binaryKey.test(key) && typeof field !== 'number'
            ? `[二进制已省略${typeof field === 'string' ? `，${field.length} 字符` : ''}]`
            : visit(field, depth + 1),
      ]),
    )
  }

  return visit(value, 0)
}
