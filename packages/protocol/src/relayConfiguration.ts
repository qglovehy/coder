export interface RelayConfiguration {
  relayEnabled: boolean
  relayUrl: string
  deviceId: string
}

export interface RelaySecretStatus {
  address: string
  needsSecret: boolean
  error: string
  instanceId: string
}

const relayAddressError = '中转地址格式应为 ws://服务器IP:端口/ws/电脑标识'

/** 拆分中转地址。手机 App 逻辑层没有 URL 构造器，不能用 new URL。
 * @param address 去掉首尾空白后的 WebSocket 地址。
 */
function parseRelayAddress(address: string) {
  const match = new RegExp(
    '^(wss?):\\/\\/([^/?#]+)([^?#]*)(?:\\?([^#]*))?(?:#(.*))?$',
    'i',
  ).exec(address)

  if (
    !match ||
    match[4] ||
    match[5] ||
    match[2].includes('@') ||
    match[2].endsWith(':')
  ) {
    throw new Error(relayAddressError)
  }

  const protocol = match[1].toLowerCase()
  let host = match[2]
  let port = ''

  if (host.startsWith('[')) {
    const end = host.indexOf(']')

    if (end <= 1 || (host.length > end + 1 && host[end + 1] !== ':')) {
      throw new Error(relayAddressError)
    }

    port = host.slice(end + 2)

    host = host.slice(0, end + 1)
  } else {
    const colon = host.lastIndexOf(':')

    if (colon >= 0) {
      port = host.slice(colon + 1)

      host = host.slice(0, colon)
    }
  }

  if (!host || (!host.startsWith('[') && host.includes(':'))) {
    throw new Error(relayAddressError)
  }

  const defaultPort = protocol === 'wss' ? 443 : 80
  let explicitPort = ''

  if (port) {
    if (!new RegExp('^\\d{1,5}$').test(port) || Number(port) > 65535) {
      throw new Error(relayAddressError)
    }

    if (Number(port) !== defaultPort) {
      explicitPort = String(Number(port))
    }
  }

  const device = new RegExp('^\\/ws\\/([a-zA-Z0-9_-]{1,64})\\/?$').exec(
    match[3] || '/',
  )

  if (!device) {
    throw new Error(relayAddressError)
  }

  const origin =
    protocol +
    '://' +
    host.toLowerCase() +
    (explicitPort ? ':' + explicitPort : '')

  return {
    relayEnabled: true,
    relayUrl: origin,
    deviceId: device[1],
  }
}

/** 从手机连接地址提取电脑中转配置，拒绝凭据和额外路径。
 * @param address 用户填写的完整中转 WebSocket 地址。
 */
export function relayConfigurationFromAddress(
  address: string,
): RelayConfiguration {
  return parseRelayAddress(address.trim())
}
