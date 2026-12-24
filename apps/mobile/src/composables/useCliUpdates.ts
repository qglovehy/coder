import { ref, watch } from 'vue'
import type { CliUpdateStatus } from '@coder/protocol/cliUpdates'
import type { WebSocketTransport } from '@/services/transport'

/** 同步代理上的 CLI 版本与下载进度，关闭页面或断开连接后丢弃旧响应。
 * @param options 页面可见性、连接状态及更新保护条件。
 * @param channel 与当前电脑代理的连接。
 */
export function useCliUpdates(
  options: {
    visible: () => boolean
    connected: () => boolean
    blocked?: () => boolean
    followCatalog?: boolean
    checkOnOpen?: boolean
  },
  channel: Pick<WebSocketTransport, 'request' | 'subscribe'>,
) {
  const states = ref<CliUpdateStatus[]>([])
  const checking = ref(false)
  const error = ref('')
  let revision = 0
  let reading = false
  let starting = false
  let catalogChanged = false
  let timer: ReturnType<typeof setTimeout> | undefined

  /** 更新快照，并在后台安装期间继续读取进度。
   * @param result 代理返回的 CLI 状态。
   */
  function apply(result: CliUpdateStatus[]) {
    if (!Array.isArray(result)) {
      throw new Error('代理未返回 CLI 工具状态')
    }

    states.value = result

    clearTimeout(timer)

    if (catalogChanged || result.some((state) => state.updating)) {
      catalogChanged = false

      timer = setTimeout(() => void read(), 1500)
    }
  }

  /** 检查当前页面是否可以向代理发起请求。 */
  function available() {
    return options.visible() && options.connected() && !options.blocked?.()
  }

  /** 读取工具状态，或重新检查安装位置与官方版本。
   * @param check 是否重新检查本机和官方版本。
   */
  async function read(check = false) {
    if (!available() || starting || checking.value || (reading && !check)) {
      return
    }

    const ticket = ++revision

    reading = true

    checking.value = check

    if (check) {
      error.value = ''
    }

    try {
      const result = await channel.request<CliUpdateStatus[]>(
        check ? 'cli.checkUpdates' : 'cli.updateStatus',
      )

      if (ticket === revision) {
        apply(result)
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value =
          cause instanceof Error
            ? cause.message
            : '无法读取 CLI 工具状态，请重试'

        if (catalogChanged || states.value.some((state) => state.updating)) {
          catalogChanged = false

          clearTimeout(timer)

          timer = setTimeout(() => void read(), 1500)
        }
      }
    } finally {
      if (ticket === revision) {
        reading = false

        checking.value = false
      }
    }
  }

  /** 使用设置页同一个安装入口，版本检查失败后可直接重试下载。
   * @param state 要下载或更新的 CLI。
   */
  async function update(state: CliUpdateStatus) {
    if (
      !available() ||
      checking.value ||
      starting ||
      state.updating ||
      (!state.available && state.installed)
    ) {
      return
    }

    const ticket = ++revision

    reading = false

    starting = true

    state.updating = true

    state.error = ''

    error.value = ''

    try {
      const payload = { provider: state.provider }

      if (!state.available && !state.installable) {
        const result = await channel.request<CliUpdateStatus[]>(
          'cli.checkUpdates',
          payload,
        )

        if (ticket !== revision) {
          return
        }

        const checked = result.find((item) => item.provider === state.provider)

        if (!checked?.installable || checked.updating) {
          apply(result)

          return
        }
      }

      const result = await channel.request<CliUpdateStatus[]>(
        'cli.update',
        payload,
      )

      if (ticket === revision) {
        apply(result)
      }
    } catch (cause) {
      if (ticket === revision) {
        state.updating = false

        error.value =
          cause instanceof Error ? cause.message : '无法启动 CLI 下载或更新'

        // 请求超时后补读一次，确认代理是否已经开始安装。
        clearTimeout(timer)

        timer = setTimeout(() => void read(), 1500)
      }
    } finally {
      if (ticket === revision) {
        starting = false
      }
    }
  }

  watch(
    [options.visible, options.connected],
    ([visible, connected], _, onCleanup) => {
      if (!visible || !connected) {
        return
      }

      void read(options.checkOnOpen !== false)
      const unsubscribe = options.followCatalog
        ? channel.subscribe?.((event) => {
            if (event.action === 'cli.catalogChanged') {
              if (reading || starting) {
                catalogChanged = true
              } else {
                void read()
              }
            }
          })
        : undefined

      onCleanup(() => {
        revision++

        clearTimeout(timer)

        unsubscribe?.()

        reading = false

        starting = false

        catalogChanged = false

        checking.value = false

        states.value = []

        error.value = ''
      })
    },
    { immediate: true },
  )

  return { states, checking, error, read, update }
}
