import { onHide, onShow } from '@dcloudio/uni-app'
import { onBeforeUnmount, watch, type Ref } from 'vue'
import {
  applicationVisible,
  applicationLocked,
  pageVisible,
} from '../services/platform'
import { transport } from '../services/transport'
import { usePreferencesStore } from '../store/preferences'

interface Monitor<T> {
  event: 'device.battery.changed' | 'device.temperature.changed'
  interval: number
  enabled?: () => boolean
  read: (current: () => boolean) => Promise<T | undefined>
  failure: (error: unknown, previous: T | null) => T
  reset: (changedComputer: boolean) => void
  updated: (visible: boolean) => void
  resumed?: (visible: boolean) => void
}

/** 合并同一连接的前台补查，断线或切换电脑后丢弃旧响应。
 * @param snapshot 当前电脑的最后一次采样。
 * @param monitor 设备的读取、异常和提醒策略。
 */
export function useDeviceMonitor<T extends { updatedAt: number }>(
  snapshot: Ref<T | null>,
  monitor: Monitor<T>,
) {
  const preferences = usePreferencesStore()
  let computer = preferences.agentUrl
  let foreground = true
  let disposed = false
  let revision = 0
  let loading = false
  let timer: ReturnType<typeof setInterval> | undefined
  const enabled = monitor.enabled ?? (() => true)
  const visible = () => foreground && applicationVisible.value && pageVisible()
  const connected = () =>
    !disposed &&
    enabled() &&
    transport.status.value === 'connected' &&
    computer === preferences.agentUrl

  /** 只接受当前连接的最新采样。
   * @param value 推送或补查快照。
   */
  function apply(value: T) {
    if (!connected()) {
      return
    }

    if (!snapshot.value || value.updatedAt >= snapshot.value.updatedAt) {
      snapshot.value = value
    }

    monitor.updated(visible())
  }

  /** 失败时保留在请求发出后到达的推送。 */
  async function refresh() {
    if (loading || !connected() || !visible()) {
      return
    }
    const ticket = revision
    const current = () => ticket === revision && connected()
    const previous = snapshot.value

    loading = true

    try {
      const value = await monitor.read(current)

      if (value && current()) {
        apply(value)
      }
    } catch (error) {
      if (current() && previous === snapshot.value) {
        snapshot.value = monitor.failure(error, previous)
      }
    } finally {
      if (current()) {
        loading = false
      }
    }
  }

  /** 停止前台定时器。 */
  function stop() {
    clearInterval(timer)

    timer = undefined
  }

  /** 丢弃旧连接的快照和未完成的请求。 */
  function reset() {
    revision++

    loading = false

    snapshot.value = null
    const changed = computer !== preferences.agentUrl

    computer = preferences.agentUrl

    monitor.reset(changed)

    stop()
  }

  /** 恢复前台时立即补查，重复通知不增加定时器。 */
  function resume() {
    if (computer !== preferences.agentUrl) {
      reset()
    }

    if (!connected() || !visible()) {
      stop()

      return
    }

    timer ??= setInterval(refresh, monitor.interval)

    void refresh()

    monitor.resumed?.(true)
  }

  const unsubscribe = transport.subscribe((message) => {
    if (message.action === monitor.event) {
      apply(message.payload as T)
    } else if (message.action === 'transport.disconnected') {
      reset()
    } else if (
      message.action === 'transport.connected' ||
      message.action === 'transport.resumed'
    ) {
      if (message.action === 'transport.connected') {
        reset()
      }

      resume()
    }
  })
  const unwatch = watch([applicationVisible, applicationLocked], resume)
  const unwatchEnabled = watch(enabled, (allowed) => {
    if (allowed) {
      resume()
    } else {
      reset()
    }
  }, { flush: 'sync' })

  onShow(() => {
    foreground = true

    resume()
  })

  onHide(() => {
    foreground = false

    stop()
  })

  // #ifdef H5
  document.addEventListener('visibilitychange', resume)

  // #endif
  onBeforeUnmount(() => {
    disposed = true

    reset()

    unwatch()

    unwatchEnabled()

    unsubscribe()

    // #ifdef H5
    document.removeEventListener('visibilitychange', resume)
    // #endif
  })

  resume()

  return visible
}
