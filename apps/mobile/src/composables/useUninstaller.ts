import { onScopeDispose, ref, watch } from 'vue'

type UninstallerNavigation = {
  navigate: (url: string) => void
  close: () => void
}

/** 管理设置中的卸载入口，不在此处确认或执行删除。
 * @param options 当前连接、页面状态与已认证的准备请求及跳转方法。
 */
export function useUninstaller(options: {
  connected: () => boolean
  visible: () => boolean
  available: () => boolean
  request: () => Promise<{ url: string }>
  navigate: (url: string) => void
  prepareNavigation?: () => UninstallerNavigation
}) {
  const busy = ref(false)
  const error = ref('')
  let disposed = false
  let revision = 0

  watch(
    [options.connected, options.visible],
    () => {
      revision++

      error.value = ''
    },
    { flush: 'sync' },
  )

  onScopeDispose(() => {
    disposed = true
  })

  /** 准备独立网页后跳转，重复点击和失效连接不会再次发起操作。 */
  async function open() {
    if (
      busy.value ||
      disposed ||
      !options.visible() ||
      !options.connected() ||
      !options.available()
    ) {
      return
    }

    busy.value = true

    error.value = ''
    const ticket = revision
    let navigation: UninstallerNavigation | undefined
    let navigated = false

    try {
      navigation = options.prepareNavigation?.()
      const result = await options.request()

      if (
        !disposed &&
        ticket === revision &&
        options.visible() &&
        options.connected() &&
        options.available()
      ) {
        if (navigation) {
          navigation.navigate(result?.url)
        } else {
          options.navigate(result?.url)
        }

        navigated = true
      }
    } catch (cause) {
      if (!disposed && ticket === revision && options.visible()) {
        error.value =
          cause instanceof Error ? cause.message : '无法打开卸载页面，请重试'
      }
    } finally {
      if (!navigated) {
        navigation?.close()
      }

      busy.value = false
    }
  }

  return { busy, error, open }
}
