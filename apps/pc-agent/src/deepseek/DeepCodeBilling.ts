import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { RemoteUsage } from '@coder/protocol/remote'
import { nativeSessions, nativeSessionId } from './DeepCodeHistory'

/** Official reference prices verified on the stated date, USD per million tokens. */
export const deepcodePricing: NonNullable<
  NonNullable<RemoteUsage['billing']>['pricing']
> = {
  source: 'https://api-docs.deepseek.com/quick_start/pricing/',
  checkedAt: '2026-10-18',
  currency: 'USD',
  rates: [
    {
      model: 'deepseek-flash',
      currency: 'CNY',
      cacheHit: [0.02, 0.04],
      cacheMiss: [1, 2],
      output: [4, 8],
    },
    {
      model: 'deepseek-v4-pro',
      currency: 'CNY',
      cacheHit: [0.15, 0.3],
      cacheMiss: [4.5, 9],
      output: [13.5, 27],
    },
    {
      model: 'deepseek-flash',
      currency: 'USD',
      cacheHit: [0.003, 0.006],
      cacheMiss: [0.15, 0.3],
      output: [0.6, 1.2],
    },
    {
      model: 'deepseek-v4-pro',
      currency: 'USD',
      cacheHit: [0.022, 0.044],
      cacheMiss: [0.66, 1.32],
      output: [1.98, 3.96],
    },
  ],
  peakHours:
    '高峰：周一至周五北京时间 09:00–12:00、14:00–18:00（中国法定节假日除外）；其余时段为低峰，价格为高峰的一半。',
  tools:
    'Search / Fetch：各 ¥5 或 $0.75 / 1,000 次成功请求。官方集成工具调用目前免费，2026-11-01 北京时间 00:00 起按次收费；Deep Code 内置工具可能使用其他服务，以实际服务账单为准。赠送余额优先扣减。Flash 旧别名按当前 Flash 价格计费。',
}

/** Preserve missing counters as unknown rather than inventing zero usage.
 * @param value Native CLI counter.
 */
function counter(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null
}

/** Aggregate local native counters and show a reference cost range without claiming an invoice.
 * @param cliDirectory Private CLI home containing remote conversation homes.
 * @param official Whether the account uses DeepSeek's official API pricing.
 * @param currency Currency used for estimates, matched to the account balance when available.
 */
export function deepcodeBilling(
  cliDirectory: string,
  official: boolean,
  currency: 'CNY' | 'USD' = 'USD',
): NonNullable<RemoteUsage['billing']> {
  const root = join(cliDirectory, 'conversations')
  const models = new Map<
    string,
    NonNullable<RemoteUsage['billing']>['models'][number]
  >()
  const warnings: string[] = []

  if (existsSync(root)) {
    for (const folder of readdirSync(root, { withFileTypes: true })) {
      if (
        !folder.isDirectory() ||
        folder.isSymbolicLink() ||
        !nativeSessionId.test(folder.name)
      ) {
        continue
      }

      try {
        for (const session of nativeSessions(join(root, folder.name))) {
          const usage = session.entry.usagePerModel

          if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {
            continue
          }

          for (const [model, raw] of Object.entries(usage)) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
              continue
            }

            const value = raw as Record<string, unknown>
            const input = counter(value.prompt_tokens)
            const cacheHit = counter(
              value.prompt_cache_hit_tokens ??
                (
                  value.prompt_tokens_details as
                    Record<string, unknown> | undefined
                )?.cached_tokens,
            )
            const entry = {
              model,
              requests: counter(value.total_reqs),
              input,
              output: counter(value.completion_tokens),
              cacheHit,
              cacheMiss:
                counter(value.prompt_cache_miss_tokens) ??
                (input !== null && cacheHit !== null && input >= cacheHit
                  ? input - cacheHit
                  : null),
              reasoning: counter(
                (
                  value.completion_tokens_details as
                    Record<string, unknown> | undefined
                )?.reasoning_tokens,
              ),
              estimatedMin: null,
              estimatedMax: null,
            }
            const previous = models.get(model)

            if (previous) {
              for (const key of [
                'requests',
                'input',
                'output',
                'cacheHit',
                'cacheMiss',
                'reasoning',
              ] as const) {
                previous[key] =
                  previous[key] !== null && entry[key] !== null
                    ? previous[key]! + entry[key]!
                    : null
              }
            } else {
              models.set(model, entry)
            }
          }
        }
      } catch {
        warnings.push('部分本机会话用量未能读取，当前统计不完整。')
      }
    }
  }

  for (const entry of models.values()) {
    const model = [
      'deepseek-v4-flash',
      'deepseek-v4-flash-vision-exp',
    ].includes(entry.model)
      ? 'deepseek-flash'
      : entry.model
    const rate = official
      ? deepcodePricing.rates.find(
          (item) => item.model === model && item.currency === currency,
        )
      : undefined

    if (
      rate &&
      entry.cacheHit !== null &&
      entry.cacheMiss !== null &&
      entry.output !== null
    ) {
      entry.estimatedMin =
        (entry.cacheHit * rate.cacheHit[0] +
          entry.cacheMiss * rate.cacheMiss[0] +
          entry.output * rate.output[0]) /
        1_000_000

      entry.estimatedMax =
        (entry.cacheHit * rate.cacheHit[1] +
          entry.cacheMiss * rate.cacheMiss[1] +
          entry.output * rate.output[1]) /
        1_000_000
    }
  }

  return {
    scope: '本机 Deep Code 累计（含归档；不含其他设备和客户端，可能跨账号）',
    models: [...models.values()],
    pricing: official
      ? { ...structuredClone(deepcodePricing), currency }
      : null,
    warnings: [
      ...new Set(warnings),
      '用量仅包含 CLI 写入会话历史的计数，可能不含标题生成等辅助请求；不是账户的完整账单。',
      '费用范围按所列参考单价估算，未按历史时段或历史价格结算；不含额外工具费。思考 token 属于输出，不重复计费；实际扣费以服务商账单为准。',
    ],
  }
}
