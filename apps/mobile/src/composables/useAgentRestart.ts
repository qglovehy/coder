import { onScopeDispose, ref, watch } from 'vue'

/** 确认重启操作，并区分已受理、重连完成和未确认的网络失败。
 * @param options 当前连接与认证请求方法。
 */
export function useAgentRestart(options: {
  connected: () => boolean
  confirm: () => Promise<boolean>
  request: () => Promise<{ restarting: true }>
}) {
  const busy = ref(false)
  const note = ref('')
  const error = ref('')
  let revision = 0
  let requested = false
  let accepted = false
  let disconnected = false
  let timeout: ReturnType<typeof setTimeout> | undefined

  /** 释放本次等待状态，防止迟到响应影响后续重启。 */
  function reset() {
    revision++

    clearTimeout(timeout)

    busy.value = false

    requested = false

    accepted = false

    disconnected = false
  }

  /** 用户确认后只发送一次重启请求，不因断线自动重发。 */
  async function restart() {
    if (busy.value || !options.connected()) {
      return
    }

    busy.value = true

    note.value = ''

    error.value = ''
    const ticket = revision

    try {
      const confirmed = await options.confirm()

      if (ticket !== revision) {
        return
      }

      if (!confirmed || !options.connected()) {
        reset()

        return
      }

      requested = true

      note.value = '正在发送重启请求…'
      const result = await options.request()

      if (ticket !== revision) {
        return
      }

      if (result?.restarting !== true) {
        throw new Error('电脑未确认重启，请更新代理后重试')
      }

      accepted = true

      note.value = '代理正在重启，等待自动重连…'

      timeout = setTimeout(() => {
        reset()

        note.value = ''

        error.value = '重启后未能重新连接，请在电脑检查代理及重启日志。'
      }, 60000)
    } catch (cause) {
      if (ticket === revision) {
        reset()

        note.value = ''

        error.value =
          cause instanceof Error ? cause.message : '未确认代理重启，请检查连接'
      }
    }
  }

  watch(options.connected, (connected) => {
    if (!busy.value) {
      return
    }

    if (!requested) {
      reset()

      return
    }

    if (!connected) {
      disconnected = true
    } else if (accepted && disconnected) {
      reset()

      note.value = '已重新连接电脑代理'
    }
  })

  onScopeDispose(reset)

  return { busy, note, error, restart }
}
