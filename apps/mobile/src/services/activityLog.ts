import { ref } from 'vue'
import {
  activitySecretKey,
  activityMetadata,
  sanitizeActivity,
  type ActivityLogLevel,
  type ClientActivity,
} from '@coder/protocol/activityLogs'
import { projectListIdentity } from './projectListCache'

interface ActivitySink {
  ready: () => boolean
  send: (entries: ClientActivity[]) => Promise<unknown>
}

const visitId =
  Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
const limit = 500
let sequence = 0
let entries: ClientActivity[] = []
let sink: ActivitySink | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let storageTimer: ReturnType<typeof setTimeout> | undefined
let sending: Promise<void> | undefined
let context = ''
let storageKey = ''
const secrets = new Set<string>()
export const activityLogError = ref('')

/** 保存尚未传到电脑的轻量事件，已确认日志只保存在电脑。
 * @param persist 是否立即更新本地缓冲，后台和错误时使用。
 */
function save(persist = true) {
  if (!persist || !storageKey || typeof uni === 'undefined') {
    return
  }

  clearTimeout(storageTimer)

  storageTimer = undefined

  try {
    if (entries.length) {
      uni.setStorageSync(storageKey, entries)
    } else {
      uni.removeStorageSync(storageKey)
    }
  } catch {
    activityLogError.value = '客户端日志缓冲保存失败，离线记录将在关闭后丢失'
  }
}

/** 安装传输适配器，日志模块不反向依赖连接层。
 * @param value 已认证连接上的批量写入入口。
 */
export function installActivitySink(value: ActivitySink) {
  sink = value
}

/** 隔离不同电脑和口令的日志队列，连接失败期间的记录等待同一电脑恢复。
 * @param url 当前电脑地址。
 * @param token 当前连接口令，仅在内存用于脱敏。
 */
export function beginActivityContext(url: string, token: string) {
  secrets.add(token)
  const identity = projectListIdentity(url, token)

  if (context === identity) {
    return
  }

  const initial = context ? [] : entries

  save()

  context = identity

  storageKey = 'coder:activity-buffer:' + identity

  entries = initial

  activityLogError.value = ''

  try {
    const stored: unknown = uni.getStorageSync(storageKey)

    if (Array.isArray(stored)) {
      entries = [
        ...initial,
        ...stored
          .filter(
            (item) =>
              item &&
              typeof item.id === 'string' &&
              typeof item.event === 'string' &&
              typeof item.at === 'string' &&
              Date.parse(item.at) >= Date.now() - 7 * 86400000 &&
              ['info', 'warn', 'error'].includes(item.level),
          )
          .slice(-limit),
      ]
        .slice(-limit)
        .map((item) => ({
          ...item,
          event: new RegExp(
            '^program_update\\.reload_(started|requested|failed)$',
          ).test(item.event)
            ? 'app.' + item.event
            : item.event,
          details: sanitizeActivity(activityMetadata(item.details), secrets),
        })) as ClientActivity[]
    }
  } catch {
    activityLogError.value = '客户端日志缓冲读取失败'
  }
}

/** 记录有意义的本地操作，不记录键盘逐字输入和滚动帧。
 * @param event 语义化事件名。
 * @param details 目标、选择项、错误或状态。
 * @param level 事件级别。
 */
export function recordActivity(
  event: string,
  details: unknown = {},
  level: ActivityLogLevel = 'info',
) {
  const entry: ClientActivity = {
    id: visitId + '-' + ++sequence,
    at: new Date().toISOString(),
    event,
    level,
    details: sanitizeActivity(activityMetadata({ visitId, details }), secrets),
  }

  if (JSON.stringify(entry.details).length > 4096) {
    entry.details = {
      truncated: true,
      excerpt: JSON.stringify(entry.details).slice(0, 4096),
    }
  }

  if (entries.length >= limit) {
    const removed = entries.splice(0, entries.length - limit + 2)
    const omitted = removed.reduce(
      (count, entry) =>
        count +
        (entry.event === 'client.buffer_overflow'
          ? Number((entry.details as { omitted?: number }).omitted) || 1
          : 1),
      0,
    )

    entries.unshift({
      ...entry,
      id: entry.id + '-gap',
      event: 'client.buffer_overflow',
      level: 'warn',
      details: { omitted, reason: '离线日志缓冲达到上限' },
    })
  }

  entries.push(entry)

  if (!storageTimer && storageKey && typeof uni !== 'undefined') {
    storageTimer = setTimeout(() => {
      storageTimer = undefined

      save()
    }, 500)
  }

  if (!timer && sink?.ready()) {
    timer = setTimeout(() => {
      timer = undefined

      void flushActivity()
    }, 150)
  }
}

/** 将事件按批落盘，只有电脑确认后才移除缓冲；失败保持原记录。 */
export function flushActivity(): Promise<void> {
  save()

  if (sending) {
    return sending
  }

  clearTimeout(timer)

  timer = undefined

  if (!sink?.ready() || !entries.length) {
    return Promise.resolve()
  }
  const ticket = context
  const batch: ClientActivity[] = []
  let size = 0

  for (const entry of entries.slice(0, 25)) {
    const length = JSON.stringify(entry).length * 3

    if (batch.length && size + length > 64000) {
      break
    }

    batch.push(entry)

    size += length
  }
  const ids = new Set(batch.map((entry) => entry.id))

  sending = sink
    .send(batch)
    .then(() => {
      if (ticket === context) {
        entries = entries.filter((entry) => !ids.has(entry.id))

        activityLogError.value = ''

        save()
      }
    })
    .catch((cause: unknown) => {
      if (ticket === context) {
        activityLogError.value = String(
          sanitizeActivity(
            cause instanceof Error ? cause.message : '客户端日志同步失败',
            secrets,
          ),
        )
      }
    })
    .finally(() => {
      sending = undefined

      if (entries.length && sink?.ready()) {
        timer = setTimeout(
          () => {
            timer = undefined

            void flushActivity()
          },
          activityLogError.value ? 5000 : 150,
        )
      }
    })

  return sending
}

/** 提交配置前登记凭据，防止前端错误提示回显到日志缓冲。
 * @param value 请求中的脱敏来源字段。
 */
export function protectActivitySecrets(value: unknown) {
  if (!value || typeof value !== 'object') {
    return
  }

  for (const [key, field] of Object.entries(value)) {
    if (activitySecretKey(key) && typeof field === 'string' && field) {
      secrets.add(field)
    } else if (field && typeof field === 'object') {
      protectActivitySecrets(field)
    }
  }
}

/** 获取允许记录的平台字段，避免上传设备唯一标识。 */
export function activityRuntime() {
  try {
    const info = uni.getSystemInfoSync() as unknown as Record<string, unknown>

    return Object.fromEntries(
      [
        'uniPlatform',
        'platform',
        'osName',
        'osVersion',
        'appVersion',
        'appWgtVersion',
        'uniRuntimeVersion',
      ].map((key) => [key, info[key]]),
    )
  } catch {
    return { available: false }
  }
}
