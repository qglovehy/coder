import { onScopeDispose, ref, watch } from 'vue'
import type { AgentStartupStatus } from '@coder/protocol/agentStartup'

/** 查询电脑实际自启动状态，系统修改完成后再更新开关。
 * @param options 弹窗可见性、连接状态、其他操作状态与认证请求方法。
 */
export function useAgentStartup(options: {
  visible: () => boolean
  connected: () => boolean
  busy: () => boolean
  request: (
    action: string,
    payload?: { enabled: boolean },
  ) => Promise<AgentStartupStatus>
}) {
  const state = ref<AgentStartupStatus | null>(null)
  const loading = ref(false)
  const error = ref('')
  let revision = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  /** 只应用当前连接的有效状态，系统仍忙时继续轮询。
   * @param result 电脑返回的实际系统状态或进行中的操作快照。
   */
  function apply(result: AgentStartupStatus) {
    if (
      !result ||
      typeof result.enabled !== 'boolean' ||
      typeof result.supported !== 'boolean' ||
      typeof result.busy !== 'boolean'
    ) {
      throw new Error('电脑未返回有效自启动状态，请更新代理后重试')
    }

    state.value = result

    error.value = result.error

    clearTimeout(timer)

    if (result.busy) {
      timer = setTimeout(() => void read(), 1500)
    }
  }

  /** 读取实际状态，读取失败时保留未知态，避免显示错误的开关值。 */
  async function read() {
    if (
      !options.visible() ||
      !options.connected() ||
      options.busy() ||
      loading.value
    ) {
      return
    }

    const ticket = revision

    loading.value = true

    try {
      const result = await options.request('device.startupStatus')

      if (ticket === revision) {
        apply(result)
      }
    } catch (cause) {
      if (ticket === revision) {
        state.value = null

        error.value =
          cause instanceof Error ? cause.message : '无法读取自启动状态'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** 提交开关目标并轮询系统实际状态。
   * @param enabled 是否启用并立即准备相关服务。
   */
  async function configure(enabled: boolean) {
    if (
      !state.value?.supported ||
      state.value.busy ||
      loading.value ||
      !options.connected() ||
      options.busy()
    ) {
      return
    }

    const ticket = ++revision

    state.value = { ...state.value, busy: true }

    error.value = ''

    clearTimeout(timer)

    try {
      const result = await options.request('device.setStartup', { enabled })

      if (ticket === revision) {
        apply(result)
      }
    } catch (cause) {
      if (ticket === revision) {
        state.value = null

        error.value =
          cause instanceof Error ? cause.message : '未确认自启动设置'
      }
    }
  }

  /** 切换开机设置，关闭时保留已运行服务。 */
  async function toggle() {
    await configure(!state.value?.enabled)
  }

  /** 已启用但准备失败时，直接重新准备服务而不先关闭开关。 */
  async function retry() {
    if (state.value?.enabled) {
      await configure(true)
    }
  }

  watch(
    () => [options.visible(), options.connected()],
    () => {
      revision++

      clearTimeout(timer)

      state.value = null

      error.value = ''

      loading.value = false

      void read()
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    revision++

    clearTimeout(timer)
  })

  return { state, loading, error, read, toggle, retry }
}
