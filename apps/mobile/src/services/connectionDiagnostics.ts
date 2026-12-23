import { protectActivitySecrets, recordActivity } from './activityLog'

interface DiagnosticDetails {
  endpoint?: string
  action?: string
  requestId?: string
  generation?: number
  durationMs?: number
  pending?: number
  code?: number
  reason?: string
  delayMs?: number
}

const events: { at: string; event: string; details: DiagnosticDetails }[] = []
const secrets = new Set<string>()
let receivedFrames = 0
let receivedCharacters = 0
let lastReceivedAt = ''

/** 登记连接口令，仅用于从错误中移除敏感信息，不写入诊断报告。
 * @param token 当前电脑连接口令。
 */
export function protectConnectionSecret(token: string) {
  protectActivitySecrets({ token })

  if (token) {
    secrets.add(token)

    if (secrets.size > 8) {
      secrets.delete(secrets.values().next().value!)
    }
  }
}

/** 移除原生错误可能携带的口令、请求正文和 URL 查询参数。
 * @param reason 原生连接错误或关闭原因。
 */
function safeReason(reason: string) {
  let value = reason

  for (const secret of secrets) {
    value = value.split(secret).join('[已隐藏]')
  }

  return value
    .replace(new RegExp('\\{[\\s\\S]*', 'g'), '[请求数据已隐藏]')
    .replace(new RegExp('(?:data|payload)\\s*[:=][\\s\\S]*', 'gi'), '[请求数据已隐藏]')
    .replace(new RegExp('\\?[^\\s]+', 'g'), '?[已隐藏]')
    .replace(
      new RegExp('(?:token|password|authorization|api[-_]?key)\\s*[:=]\\s*\\S+', 'gi'),
      '[凭据已隐藏]',
    )
    .slice(0, 200)
}

/** 记录有界的连接与请求时间线，不接收业务参数和响应正文。
 * @param event 连接阶段或请求结果名称。
 * @param details 请求名称、耗时及关闭信息。
 */
export function recordConnectionDiagnostic(
  event: string,
  details: DiagnosticDetails = {},
) {
  if (
    !details.action?.startsWith('logs.') &&
    (event.startsWith('connection.') ||
      new RegExp('(?:timeout|error|send_fail|invalid|fail)').test(event))
  ) {
    recordActivity(
      event.startsWith('connection.') || event.startsWith('request.')
        ? event
        : 'client.' + event,
      {
        ...details,
        ...(details.reason ? { reason: safeReason(details.reason) } : {}),
        ...(details.endpoint ? { endpoint: safeReason(details.endpoint) } : {}),
      },
      new RegExp('(?:timeout|error|fail|invalid)').test(event) ? 'error' : 'info',
    )
  }

  events.push({
    at: new Date().toISOString(),
    event,
    details: {
      ...details,
      ...(details.endpoint ? { endpoint: safeReason(details.endpoint) } : {}),
      ...(details.reason ? { reason: safeReason(details.reason) } : {}),
    },
  })

  if (events.length > 100) {
    events.shift()
  }
}

/** 累计收包情况，不逐帧写日志或存储正文。
 * @param characters 本次收到的文本长度。
 */
export function recordConnectionReceive(characters: number) {
  receivedFrames++

  receivedCharacters += characters

  lastReceivedAt = new Date().toISOString()
}

/** 生成可复制的诊断报告；仅选择应用版本和运行平台字段。 */
export function connectionDiagnosticReport() {
  const runtime: Record<string, unknown> = {}

  try {
    const information = uni.getSystemInfoSync() as unknown as Record<
      string,
      unknown
    >

    for (const key of [
      'uniPlatform',
      'platform',
      'osName',
      'osVersion',
      'appVersion',
      'appWgtVersion',
      'uniCompileVersion',
      'uniRuntimeVersion',
    ]) {
      if (typeof information[key] === 'string') {
        runtime[key] = information[key]
      }
    }
  } catch {
    runtime.available = false
  }

  return JSON.stringify(
    {
      format: 'coder-app-connection-v1',
      createdAt: new Date().toISOString(),
      runtime,
      receivedFrames,
      receivedCharacters,
      lastReceivedAt,
      events,
    },
    null,
    2,
  )
}
