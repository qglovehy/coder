import { onHide, onShow } from '@dcloudio/uni-app'
import { onScopeDispose, ref, watch } from 'vue'
import {
  validResourceMonitor,
  type RemoteMemory,
  type RemoteResourceProcesses,
  type ResourceMonitorStatus,
} from '@coder/protocol/computerMemory'
import { applicationLocked, applicationVisible, pageVisible } from '../services/platform'
import { transport } from '../services/transport'

/** 仅在已连接的前台页面查询内存，丢弃断线前的旧快照。
 * @param supported 代理支持内存读取且当前连接有效。
 * @param agentKey 当前电脑连接标识。
 */
export function useComputerMemory(
  supported: () => boolean,
  agentKey: () => string,
) {
  const snapshot = ref<RemoteMemory | null>(null)
  const status = ref<ResourceMonitorStatus | null>(null)
  const saving = ref(false)
  const error = ref('')
  const foreground = ref(true)
  const pageShown = ref(pageVisible())
  const windowShown = ref(true)
  let revision = 0
  let connection = 0
  let statusRevision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingProcesses: Promise<RemoteResourceProcesses | null> | undefined

  /** 一轮读取完成后才安排下一轮，避免叠加查询。
   * @param ticket 本轮连接和页面状态版本。
   */
  async function refresh(ticket: number) {
    try {
      const value = await transport.request<RemoteMemory | null>(
        'device.memory',
      )

      if (ticket === revision) {
        snapshot.value = value
      }
    } catch {
      if (ticket === revision) {
        snapshot.value = null
      }
    } finally {
      if (ticket === revision) {
        timer = setTimeout(
          () => void refresh(ticket),
          (status.value?.intervalSeconds ?? 30) * 1000,
        )
      }
    }
  }

  onShow(() => {
    foreground.value = true
  })

  onHide(() => {
    foreground.value = false
  })

  // #ifdef H5
  const desktop = window as Window & {
    __coderWindowVisibility?: boolean
    chrome?: {
      webview?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & {
        postMessage: (value: string) => void
      }
    }
  }
  const native = desktop.__coderWindowVisibility ? desktop.chrome?.webview : undefined
  const onPageVisibility = () => {
    pageShown.value = pageVisible()
  }
  const onWindowVisibility = (event: Event) => {
    const { data } = event as MessageEvent

    if (data === 'coder-window:hidden' || data === 'coder-window:visible') {
      windowShown.value = data === 'coder-window:visible'
    }
  }

  if (native) {
    windowShown.value = false

    native.addEventListener('message', onWindowVisibility)

    native.postMessage('coder-window-ready')
  }

  document.addEventListener('visibilitychange', onPageVisibility)

  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', onPageVisibility)

    native?.removeEventListener('message', onWindowVisibility)
  })
  // #endif

  /** 刷新电脑级设置，忽略连接切换或推送前的迟到结果。 */
  async function load() {
    const ticket = connection
    const change = ++statusRevision

    try {
      const result = await transport.request('device.resourceMonitorStatus')

      if (
        ticket === connection &&
        change === statusRevision &&
        validResourceMonitor(result)
      ) {
        status.value = result
      }
    } catch {
      if (ticket === connection && change === statusRevision) {
        error.value = '无法读取资源监控设置'
      }
    }
  }

  /** 等待代理确认写入，并让当前设备所有客户端采用同一份设置。
   * @param value 修改后的监控开关和采集间隔。
   */
  async function configure(value: ResourceMonitorStatus) {
    if (!status.value || saving.value || !validResourceMonitor(value)) {
      return
    }
    const ticket = connection

    saving.value = true

    error.value = ''

    try {
      const result = await transport.request('device.setResourceMonitor', value)

      if (!validResourceMonitor(result)) {
        throw new Error('电脑未确认资源监控设置')
      }

      if (
        ticket === connection &&
        (status.value?.enabled !== result.enabled ||
          status.value?.intervalSeconds !== result.intervalSeconds)
      ) {
        status.value = result
      }
    } catch (cause) {
      if (ticket === connection) {
        error.value =
          cause instanceof Error ? cause.message : '无法保存资源监控设置'
      }
    } finally {
      if (ticket === connection) {
        saving.value = false
      }
    }
  }

  const unsubscribe = transport.subscribe((event) => {
    if (
      supported() &&
      event.action === 'device.resourceMonitor.changed' &&
      validResourceMonitor(event.payload)
    ) {
      statusRevision++

      if (
        status.value?.enabled !== event.payload.enabled ||
        status.value?.intervalSeconds !== event.payload.intervalSeconds
      ) {
        status.value = event.payload
      }
    }
  })

  watch(
    [supported, agentKey],
    ([available]) => {
      connection++

      statusRevision++

      status.value = null

      saving.value = false

      error.value = ''

      if (available) {
        void load()
      }
    },
    { immediate: true, flush: 'sync' },
  )

  watch(
    [status, foreground, applicationVisible, applicationLocked, pageShown, windowShown],
    ([settings, active, visible, locked, pageIsShown, windowIsShown]) => {
      const ticket = ++revision

      clearTimeout(timer)

      pendingProcesses = undefined

      snapshot.value = null

      if (settings?.enabled && active && visible && !locked && pageIsShown && windowIsShown) {
        void refresh(ticket)
      }
    },
    { immediate: true, flush: 'sync' },
  )

  onScopeDispose(() => {
    revision++

    connection++

    clearTimeout(timer)

    unsubscribe()
  })

  /** 与资源详情共用当前读取，离开前台或切换电脑后丢弃结果。 */
  function readProcesses() {
    if (
      !status.value?.enabled ||
      !foreground.value ||
      !applicationVisible.value ||
      applicationLocked.value ||
      !pageShown.value ||
      !windowShown.value
    ) {
      return Promise.resolve(null)
    }

    if (pendingProcesses) {
      return pendingProcesses
    }
    const ticket = revision
    const pending = transport
      .request<RemoteResourceProcesses | null>('device.processMemory')
      .then((value) => (ticket === revision ? value : null))
      .finally(() => {
        if (pendingProcesses === pending) {
          pendingProcesses = undefined
        }
      })

    pendingProcesses = pending

    return pending
  }

  return { snapshot, status, saving, error, configure, load, readProcesses }
}
