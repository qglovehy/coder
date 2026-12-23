/** 只接受本机启动入口的连接信息，移除地址栏中的临时口令。
 * @param address 当前 H5 完整地址，远程来源不参与自动配置。
 */
export function localSetupConnection(address: string) {
  const url = new URL(address)

  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    Number(url.port) < 9006 ||
    Number(url.port) > 65535 ||
    Boolean(url.username || url.password)
  ) {
    return null
  }

  const [route, query = ''] = url.hash.slice(1).split('?')
  const parameters = new URLSearchParams(query)
  const payload = parameters.get('localSetup')

  if (payload === null) {
    return null
  }

  parameters.delete('localSetup')

  const remaining = parameters.toString()

  url.hash = route + (remaining ? '?' + remaining : '')

  let connection: { agentUrl: string; agentToken: string } | null = null

  try {
    const value = JSON.parse(payload) as { port?: unknown; token?: unknown }

    if (
      Number.isInteger(value?.port) &&
      Number(value.port) >= 1 &&
      Number(value.port) <= 65535 &&
      typeof value?.token === 'string' &&
      value.token.length > 0 &&
      value.token.length <= 2048 &&
      !new RegExp('[\\r\\n\\0]').test(value.token)
    ) {
      connection = {
        agentUrl: 'ws://127.0.0.1:' + value.port,
        agentToken: value.token,
      }
    }
  } catch {
    // 无效交接参数不改变已保存连接，页面继续显示普通连接入口。
  }

  return { cleanUrl: url.href, connection }
}
