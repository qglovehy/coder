import {
  relayConfigurationFromAddress,
  type RelaySecretStatus,
} from '@coder/protocol/relayConfiguration'
import { WebSocketTransport } from './transport'

interface Connection {
  connect: (url: string, token: string) => Promise<void>
  request: <T = unknown>(action: string, payload?: unknown) => Promise<T>
  disconnect: () => void
}

interface RelayConnectionOptions {
  url: string
  token: string
  directAddresses: string[]
  connection: Pick<Connection, 'connect'> &
    Partial<Pick<Connection, 'request' | 'disconnect'>>
  active: () => boolean
  bootstrap?: () => Connection
  authenticated?: () => void
  configureSecret?: (
    save: (secret: string) => Promise<void>,
    error: string,
  ) => Promise<boolean>
  pause?: (milliseconds: number) => Promise<void>
}

/** 补填密钥后保存到电脑，自动重启并验证目标连接；失败由弹窗保留并重试。
 * @param options 当前连接及密钥弹窗入口。
 * @param control 已认证的电脑控制连接。
 * @param directUrl 重新认证控制连接时使用的地址。
 * @param address 完整中转地址。
 * @param error 需要补填密钥的原因。
 */
async function configureSecret(
  options: RelayConnectionOptions,
  control: Connection,
  directUrl: string,
  address: string,
  error: string,
) {
  if (!options.configureSecret) {
    throw new Error(error || '请填写 RELAY_SECRET')
  }

  const pause =
    options.pause ||
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)))
  const success = await options.configureSecret(async (secret) => {
    if (!options.active()) {
      throw new Error('连接已取消')
    }

    await control.connect(directUrl, options.token)

    if (!options.active()) {
      throw new Error('连接已取消')
    }

    const status = await control.request<{ capabilities?: string[] }>(
      'device.status',
    )

    if (
      !status.capabilities?.includes('device.restart') ||
      !status.capabilities.includes('device.relaySecret')
    ) {
      throw new Error('当前电脑代理不支持自动重启，请更新电脑端')
    }

    const previous =
      await control.request<RelaySecretStatus>('device.relayStatus')

    if (!options.active()) {
      throw new Error('连接已取消')
    }

    await control.request('device.configureRelay', { address, secret })

    if (!options.active()) {
      throw new Error('连接已取消')
    }

    await control.request('device.restart')

    if (!options.active()) {
      throw new Error('连接已取消')
    }

    control.disconnect()

    // 电脑端给响应预留 500ms，避免把旧进程尚未退出时的连接误判为重启完成。
    await pause(1000)

    let failure: unknown

    for (let attempt = 0; attempt < 20; attempt++) {
      if (!options.active()) {
        throw new Error('连接已取消')
      }

      let relay: RelaySecretStatus

      try {
        await control.connect(directUrl, options.token)

        if (!options.active()) {
          throw new Error('连接已取消')
        }

        relay = await control.request<RelaySecretStatus>('device.relayStatus')
      } catch (cause) {
        if (!options.active()) {
          throw new Error('连接已取消')
        }

        failure = cause

        control.disconnect()

        await pause(1000)

        continue
      }

      if (relay.needsSecret) {
        throw new Error(relay.error || 'RELAY_SECRET 错误，请重新填写')
      }

      if (relay.instanceId === previous.instanceId) {
        await pause(1000)

        continue
      }

      if (!options.active()) {
        throw new Error('连接已取消')
      }

      await options.connection.connect(options.url, options.token)

      return
    }

    throw new Error(
      '代理重连失败：' +
        (failure instanceof Error ? failure.message : '请确认电脑代理已启动'),
    )
  }, error)

  if (!success || !options.active()) {
    throw new Error('连接已取消')
  }
}

/** 直连成功后检查已启用中转的密钥，普通网络故障不触发密钥输入。
 * @param options 当前连接和弹窗回调。
 */
async function inspectRelaySecret(options: RelayConnectionOptions) {
  if (
    !options.active() ||
    !options.configureSecret ||
    !options.connection.request ||
    !options.connection.disconnect
  ) {
    return
  }

  const control = options.connection as Connection
  const status = await control.request<{ capabilities?: string[] }>(
    'device.status',
  )

  if (
    !options.active() ||
    !status.capabilities?.includes('device.relaySecret')
  ) {
    return
  }

  const relay = await control.request<RelaySecretStatus>('device.relayStatus')

  if (options.active() && relay.needsSecret) {
    await configureSecret(
      options,
      control,
      options.url,
      relay.address,
      relay.error,
    )
  }
}

/** 从已认证的历史连接和电脑本机页面寻找直连入口，不向其他设备试发口令。
 * @param token 当前连接口令。
 * @param history 以前成功认证的连接。
 * @param current 上一次连接的地址及口令。
 */
export function relayDirectAddresses(
  token: string,
  history: { url: string; token: string }[],
  current: { url: string; token: string },
) {
  const addresses = [current, ...history]
    .filter(
      (entry) =>
        entry.token.trim() === token.trim() && !new RegExp('\\/ws\\/').test(entry.url),
    )
    .map((entry) => entry.url.trim())

  // #ifdef H5
  if (
    typeof window !== 'undefined' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) &&
    window.location.protocol === 'http:'
  ) {
    addresses.unshift('ws://127.0.0.1:8787')
  }
  // #endif

  return [...new Set(addresses)].filter((address) => new RegExp('^wss?:\\/\\/').test(address))
}

/** 中转报告电脑离线时，通过已知直连认证并自动保存配置，再连接中转。
 * @param options 目标地址、口令、直连候选和连接有效性检查。
 */
export async function connectWithRelaySetup(options: RelayConnectionOptions) {
  try {
    await options.connection.connect(options.url, options.token)
  } catch (cause) {
    if (
      !options.active() ||
      !(cause instanceof Error) ||
      !cause.message.includes('电脑代理不在线') ||
      !new RegExp('\\/ws\\/').test(options.url)
    ) {
      throw cause
    }

    await setupRelay(options)

    if (options.active()) {
      options.authenticated?.()
    }

    return
  }

  if (options.active()) {
    options.authenticated?.()
  }

  await inspectRelaySecret(options)
}

/** 中转离线时通过已知直连完成配置；只在缺失或错误密钥时等待补填。
 * @param options 中转目标及可信直连候选。
 */
async function setupRelay(options: RelayConnectionOptions) {
  relayConfigurationFromAddress(options.url)

  if (!options.directAddresses.length) {
    throw new Error(
      '首次配置中转，请在电脑本机页面连接，或先用电脑直连地址成功连接一次',
    )
  }

  const bootstrap = options.bootstrap?.() || new WebSocketTransport()
  let authenticated = false
  let directUrl = ''

  try {
    for (const address of options.directAddresses) {
      if (!options.active()) {
        throw new Error('连接已取消')
      }

      try {
        await bootstrap.connect(address, options.token)

        authenticated = true

        directUrl = address

        break
      } catch {
        bootstrap.disconnect()
      }
    }

    if (!options.active()) {
      throw new Error('连接已取消')
    }

    if (!authenticated) {
      throw new Error(
        '无法直连电脑完成中转配置，请启动电脑代理，并在电脑本机页面连接一次',
      )
    }

    const status = await bootstrap.request<{ capabilities?: string[] }>(
      'device.status',
    )

    if (!status.capabilities?.includes('device.configureRelay')) {
      throw new Error('当前电脑代理不支持自动配置中转，请更新电脑端')
    }

    if (!options.active()) {
      throw new Error('连接已取消')
    }

    try {
      await bootstrap.request('device.configureRelay', { address: options.url })
    } catch (cause) {
      if (
        options.configureSecret &&
        cause instanceof Error &&
        new RegExp('RELAY_SECRET|中转注册密钥错误').test(cause.message)
      ) {
        await configureSecret(
          options,
          bootstrap,
          directUrl,
          options.url,
          cause.message,
        )

        return
      }

      throw cause
    }

    if (!options.active()) {
      throw new Error('连接已取消')
    }

    await options.connection.connect(options.url, options.token)
  } finally {
    bootstrap.disconnect()
  }
}
