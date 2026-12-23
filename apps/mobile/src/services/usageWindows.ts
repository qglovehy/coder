import type { RemoteUsage } from '../types/protocol'
import { themeValue, type ThemeName } from './theme'
import type { CliProvider } from './cliProfiles'
import { isCodexProvider } from '@coder/protocol/apiConnections'
import { formatDecimal } from '@coder/mixed-answer/source'
import { formatQuotaReset } from './timeFormat'

/** Return the active CLI's real windows, preserving Codex's existing fixed layout.
 * @param snapshot Account quota snapshot from the selected CLI.
 * @param provider Active CLI identifier.
 */
export function usageWindows(
  snapshot: RemoteUsage,
  provider: CliProvider = 'codex',
) {
  if (
    provider === 'grok' &&
    !snapshot.windows?.length &&
    snapshot.usagePeriod
  ) {
    return [
      {
        key: 'grok-credits',
        label: snapshot.usagePeriod.label,
        minutes: snapshot.usagePeriod.windowDurationMins,
        resetsAt: snapshot.usagePeriod.resetsAt,
        window: null,
        unavailable: true,
      },
    ]
  }

  const windows = isCodexProvider(provider)
    ? codexWindows(snapshot)
    : (snapshot.windows || []).map((window) => ({
        key: provider + '-' + window.id,
        label: window.label,
        minutes: window.windowDurationMins,
        window,
      }))

  return windows.map((item) => ({
    ...item,
    resetsAt: item.window?.resetsAt ?? null,
    unavailable: false,
  }))
}

/** 按 CLI 习惯显示剩余比例，Grok 与官方一致，在真正耗尽前不显示零。
 * @param usedPercent 官方已用比例。
 * @param provider 当前 CLI 标识。
 */
export function usageRemainingPercent(
  usedPercent: number,
  provider: CliProvider = 'codex',
) {
  const remaining = Math.max(0, Math.min(100, 100 - usedPercent))

  if (provider === 'grok') {
    return Math.ceil(remaining)
  }

  const precision = 1

  return Math.round(remaining * precision) / precision
}

/** Format remaining API key quota for the compact workspace header.
 * @param snapshot Latest usage returned by the selected API connection.
 */
export function apiUsageRemaining(snapshot: RemoteUsage) {
  const usage = snapshot.apiUsage

  if (!usage) {
    return { period: 'Key', label: '—' }
  }

  if (usage.unlimited) {
    return { period: 'Key', label: '不限额' }
  }

  if (usage.remaining === null) {
    return { period: 'Key', label: '—' }
  }

  const prefix = usage.unit === 'CNY' ? '¥' : usage.unit === 'USD' ? '$' : ''
  const formatted = formatDecimal(usage.remaining, 2, 2)

  return {
    period: 'Key',
    label: prefix + formatted,
  }
}

/** 按服务商单位格式化 API 额度，保留很小的非零金额。
 * @param value 服务商返回的金额或原始额度。
 * @param unit 服务商声明的单位。
 */
export function formatApiQuotaAmount(
  value: number | null,
  unit: NonNullable<RemoteUsage['apiUsage']>['unit'],
) {
  if (value === null || !Number.isFinite(value)) {
    return '—'
  }
  const prefix = unit === 'CNY' ? '¥' : unit === 'USD' ? '$' : ''

  if (value !== 0 && Math.abs(value) < 0.000001) {
    return (value > 0 ? '< ' : '> -') + prefix + '0.000001'
  }

  return (
    prefix + (prefix ? formatDecimal(value, 2, 2) : formatDecimal(value, 0, 6))
  )
}

/** 生成会话额度查询的正文，使用接入返回的实际窗口和货币。
 * @param snapshot 会话当前接入的额度快照。
 * @param provider 会话当前模型的接入标识。
 */
export function describeUsage(snapshot: RemoteUsage, provider: CliProvider) {
  if (
    snapshot.localModel ||
    snapshot.unavailableReason === '本地模型不提供服务商额度'
  ) {
    return ['本地模型 · 不限额']
  }
  const lines: string[] = []
  const key = snapshot.apiUsage
  const reset = (time: number | null) =>
    time && Number.isFinite(time) && time > 0
      ? ' · ' + formatQuotaReset(time) + ' 重置'
      : ''

  if (key) {
    const amount = (value: number | null) =>
      formatApiQuotaAmount(value, key.unit)

    if (key.unlimited || key.remaining !== null) {
      lines.push(
        'Key 剩余额度 · ' + (key.unlimited ? '不限额' : amount(key.remaining)),
      )
    }

    if (key.used !== null) {
      lines.push('Key 已用额度 · ' + amount(key.used))
    }

    if (!key.unlimited && key.total !== null) {
      lines.push('Key 总额度 · ' + amount(key.total))
    }

    if (key.account) {
      lines.push('账户余额 · ' + amount(key.account.remaining))

      if (key.account.used !== undefined) {
        lines.push('账户累计消耗 · ' + amount(key.account.used))
      }
    }

    for (const window of key.windows ?? []) {
      lines.push(
        window.name +
          '剩余额度 · ' +
          amount(window.remaining) +
          ' / ' +
          amount(window.total) +
          reset(window.resetsAt),
      )
    }

    if (lines.length && key.unit === 'quota') {
      lines.push('单位 · 服务商计费额度')
    }
  }

  for (const balance of snapshot.balances ?? []) {
    lines.push(
      '可用余额 · ' + (balance.currency === 'CNY' ? '¥' : '$') + balance.total,
    )
  }

  const windows = snapshot.windows?.length
    ? snapshot.windows
    : snapshot.buckets.flatMap((bucket) =>
        [bucket.primary, bucket.secondary].flatMap((window) => {
          if (!window) {
            return []
          }
          const minutes = window.windowDurationMins
          const period =
            minutes === 10080
              ? '1 周'
              : minutes && minutes % 60 === 0
                ? minutes / 60 + ' 小时'
                : minutes
                  ? minutes + ' 分钟'
                  : '额度窗口'
          const label =
            isCodexProvider(provider) && bucket.id === 'codex'
              ? period
              : [bucket.name, period].filter(Boolean).join(' ')

          return [{ ...window, label }]
        }),
      )

  for (const window of windows) {
    if (
      Number.isFinite(window.usedPercent) &&
      (!window.resetsAt || window.resetsAt * 1000 > Date.now())
    ) {
      lines.push(
        window.label +
          '剩余额度 · ' +
          usageRemainingPercent(window.usedPercent, provider) +
          '%' +
          reset(window.resetsAt),
      )
    }
  }

  if (snapshot.rateLimitResetCredits?.availableCount) {
    lines.push(
      '可用额度重置次数 · ' + snapshot.rateLimitResetCredits.availableCount,
    )
  }

  if (!lines.length) {
    lines.push(
      snapshot.usagePeriod
        ? snapshot.usagePeriod.label +
            ' · 服务商未返回剩余比例' +
            reset(snapshot.usagePeriod.resetsAt)
        : snapshot.unavailableReason || '当前接入未提供剩余额度',
    )
  }

  return lines
}

/** 固定选取 Codex 的五小时与七天窗口，不展示备用额度桶。
 * @param snapshot 电脑端返回的完整额度快照。
 */
export function codexWindows(snapshot: RemoteUsage) {
  const bucket = snapshot.buckets.find((item) => item.id === 'codex')
  const windows = [bucket?.primary, bucket?.secondary]

  return [
    { key: 'codex-five-hour', label: '5 小时', minutes: 300 },
    { key: 'codex-seven-day', label: '7 天', minutes: 10080 },
  ].map((item) => ({
    ...item,
    window:
      windows.find((window) => window?.windowDurationMins === item.minutes) ??
      null,
  }))
}

/** 电量、额度及剩余上下文在 40% 起显示绿色，低值在 15～25、30～40 平滑过渡。
 * @param remaining 剩余额度百分比，0 到 100。
 * @param theme 当前生效的明暗主题。
 */
export function quotaColor(
  remaining: number,
  theme: ThemeName = 'dark',
): string {
  if (!Number.isFinite(remaining)) {
    return 'var(--neutral-aa)'
  }

  const percent = Math.max(0, Math.min(100, remaining))
  const low = themeValue(theme, '--quota-low')
  const mid = themeValue(theme, '--quota-mid')
  const full = themeValue(theme, '--quota-full')

  if (percent <= 15) {
    return low
  }

  if (percent >= 25 && percent <= 30) {
    return mid
  }

  if (percent >= 40) {
    return full
  }

  const start = percent < 25 ? low : mid
  const end = percent < 25 ? mid : full
  const position = percent < 25 ? (percent - 15) / 10 : (percent - 30) / 10
  const ratio = position * position * (3 - 2 * position)
  const channels = [1, 3, 5].map((offset) => {
    const from = parseInt(start.slice(offset, offset + 2), 16)
    const to = parseInt(end.slice(offset, offset + 2), 16)

    return Math.round(from + (to - from) * ratio)
      .toString(16)
      .padStart(2, '0')
  })

  return '#' + channels.join('')
}
