/** 解析额度接口，只向接入服务的同源地址发送当前 Key。
 * @param baseUrl 已配置的模型服务地址。
 * @param value 可选的根路径或完整 HTTPS URL。
 */
export function apiUsageEndpoint(baseUrl: string, value?: unknown) {
  const base = new URL(baseUrl)

  if (value === undefined || value === '') {
    base.pathname =
      base.pathname
        .replace(new RegExp('\\/(?:v1|v1beta)\\/?$'), '')
        .replace(new RegExp('\\/$'), '') + '/'

    return new URL('api/usage/token/', base)
  }

  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    new RegExp('\\p{Cc}', 'u').test(value) ||
    !value.trim() ||
    !new RegExp('^(?:\\/(?!\\/)|https?:\\/\\/)', 'i').test(value.trim())
  ) {
    throw new Error('额度查询接口无效，请填写 / 开头的路径或同源完整 URL')
  }
  let endpoint: URL

  try {
    endpoint = new URL(value.trim(), base)
  } catch {
    throw new Error('额度查询接口无效，请填写 / 开头的路径或同源完整 URL')
  }

  if (
    endpoint.origin !== base.origin ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error('额度查询接口须与服务地址同源，且不能包含账号或查询参数')
  }

  return endpoint
}
