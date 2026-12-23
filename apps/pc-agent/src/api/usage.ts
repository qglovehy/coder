import type { RemoteUsage } from '@coder/protocol/remote'
import type { StoredApiConnection } from './ApiConnectionStore'
import { apiUsageEndpoint } from './usageEndpoint'
import { parseSub2ApiUsage } from './sub2apiUsage'
import { directApiFetch } from './directFetch'

/** 只读取已配置服务地址的有限 JSON，不跟随重定向或返回服务商错误原文。
 * @param endpoint 同源只读查询接口。
 * @param request 可替换的 HTTP 实现。
 * @param apiKey 当前 Key；公开站点设置不携带密钥。
 */
async function readJson(endpoint: URL, request: typeof fetch, apiKey?: string) {
  const response = await request(endpoint.href, {
    method: 'GET',
    headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
    redirect: 'error',
    signal: AbortSignal.timeout(apiKey ? 8000 : 4000),
  })

  if (!response.ok) {
    throw new Error(
      response.status === 401 || response.status === 403
        ? 'Key 无效、已失效或无权查询用量'
        : [404, 405, 501].includes(response.status)
          ? '服务商未提供 Key 用量查询接口'
          : '服务商用量查询失败，请稍后刷新',
    )
  }

  const reader = response.body?.getReader()

  if (!reader) {
    throw new Error('服务商未返回可识别的用量数据')
  }
  const chunks: Uint8Array[] = []
  let size = 0

  try {
    while (true) {
      const { value, done } = await reader.read()

      if (done) {
        break
      }

      size += value.length

      if (size > 512 * 1024) {
        await reader.cancel()

        throw new Error('用量响应超过大小限制')
      }

      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** 检查服务商整数计费单位；金额换算前不接受缺失值、布尔值或非有限数。
 * @param value 服务商返回的原始计费额度。
 */
function quota(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

/** 查询已配置接口的当前 Key 用量，兼容 New API 和 Sub2API，不执行模型调用。
 * @param connection 本机保存的接入地址和密钥。
 * @param request 可替换的 HTTP 实现，用于隔离测试。
 */
export async function readApiUsage(
  connection: StoredApiConnection,
  request = directApiFetch,
): Promise<RemoteUsage> {
  const snapshot: RemoteUsage = { buckets: [], fetchedAt: Date.now() }

  try {
    const base = new URL(connection.baseUrl)

    if (
      !['https:', 'http:'].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      (base.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
    ) {
      throw new Error('接入服务地址无效，无法查询用量')
    }

    base.pathname =
      base.pathname
        .replace(new RegExp('\\/(?:v1|v1beta)\\/?$'), '')
        .replace(new RegExp('\\/$'), '') + '/'

    const result = await readJson(
      apiUsageEndpoint(connection.baseUrl, connection.usageUrl),
      request,
      connection.apiKey,
    )
    const data = result?.data

    if (data?.object !== 'token_usage') {
      if (
        result?.success === false ||
        result?.code === false ||
        result?.error
      ) {
        throw new Error('服务商未返回可识别的 Key 用量数据')
      }

      snapshot.apiUsage = parseSub2ApiUsage(data ?? result)

      snapshot.fetchedAt = Date.now()

      return snapshot
    }

    if (
      (result?.code !== true && result?.success !== true) ||
      data?.object !== 'token_usage' ||
      !quota(data.total_used) ||
      data.total_used < 0 ||
      !quota(data.total_available) ||
      !quota(data.total_granted) ||
      typeof data.unlimited_quota !== 'boolean' ||
      !quota(data.expires_at) ||
      data.expires_at < 0
    ) {
      throw new Error('服务商未返回可识别的 Key 用量数据')
    }

    let unit: 'CNY' | 'USD' | 'quota' = 'quota'
    let divisor = 1
    let multiplier = 1
    const amount = (value: number) => (value / divisor) * multiplier

    try {
      const status = await readJson(new URL('api/status', base), request)
      const settings = status?.data
      const perUnit = settings?.quota_per_unit
      const currency = settings?.quota_display_type
      const rate = settings?.usd_exchange_rate

      if (
        typeof perUnit === 'number' &&
        Number.isFinite(perUnit) &&
        perUnit > 0 &&
        (currency === 'USD' ||
          (currency === 'CNY' &&
            typeof rate === 'number' &&
            Number.isFinite(rate) &&
            rate > 0))
      ) {
        unit = currency

        divisor = perUnit

        multiplier = currency === 'USD' ? 1 : rate
      }
    } catch {
      // 站点没有公开换算规则时保留原始额度单位，不猜测币种或倍率。
    }

    const account = data.user_quota

    if (
      ![
        data.total_granted,
        data.total_used,
        data.total_available,
        ...(account &&
        quota(account.total_used) &&
        quota(account.total_available)
          ? [account.total_used, account.total_available]
          : []),
      ].every(
        (value) =>
          Number.isFinite(amount(value)) &&
          (value === 0 || amount(value) !== 0),
      )
    ) {
      unit = 'quota'

      divisor = 1

      multiplier = 1
    }

    snapshot.apiUsage = {
      unit,
      total: data.unlimited_quota ? null : amount(data.total_granted),
      used: amount(data.total_used),
      remaining: data.unlimited_quota ? null : amount(data.total_available),
      unlimited: data.unlimited_quota,
      expiresAt: data.expires_at > 0 ? data.expires_at : null,
      ...(account &&
      quota(account.total_used) &&
      account.total_used >= 0 &&
      quota(account.total_available)
        ? {
            account: {
              used: amount(account.total_used),
              remaining: amount(account.total_available),
            },
          }
        : {}),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''

    snapshot.unavailableReason = [
      '接入服务地址无效，无法查询用量',
      'Key 无效、已失效或无权查询用量',
      '服务商未提供 Key 用量查询接口',
      '服务商用量查询失败，请稍后刷新',
      '服务商未返回可识别的用量数据',
      '服务商未返回可识别的 Key 用量数据',
      '用量响应超过大小限制',
      '额度查询接口无效，请填写 / 开头的路径或同源完整 URL',
      '额度查询接口须与服务地址同源，且不能包含账号或查询参数',
    ].includes(message)
      ? message
      : '无法读取服务商用量，请检查网络后刷新'
  }

  snapshot.fetchedAt = Date.now()

  return snapshot
}
