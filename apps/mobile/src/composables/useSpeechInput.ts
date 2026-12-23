import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  startSpeechRecognition,
  type SpeechSession,
} from '../services/speechRecognition'
import { transport } from '../services/transport'
import { applicationVisible } from '../services/platform'
import { useMessageError } from './useMessageError'

interface SpeechInputOptions {
  disabled: () => boolean
  context: () => string
  append: (text: string) => void
}

/** 管理语音输入状态，切换会话、后台和超时都释放录音。
 * @param options 输入框禁用状态、会话标识和草稿写入回调。
 */
export function useSpeechInput(options: SpeechInputOptions) {
  const listening = ref(false)
  const error = ref('')

  useMessageError(error, '语音识别失败，请查看输入框提示后重试')

  const partial = ref('')
  const volume = ref(0)
  const seconds = ref(0)
  const disabled = computed(
    () =>
      options.disabled() ||
      !applicationVisible.value ||
      transport.status.value !== 'connected',
  )
  let session: SpeechSession | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let onStopped: ((completed: boolean) => void) | undefined

  /** 通知等待发送的输入框本轮语音是否正常结束。
   * @param completed 本轮识别是否正常结束。
   */
  function settleStop(completed: boolean) {
    const callback = onStopped

    onStopped = undefined

    callback?.(completed)
  }

  /** 取消当前语音，失效回调不进入新的会话草稿。 */
  function cancel() {
    revision++

    clearTimeout(timer)

    listening.value = false
    const cancelPending = session

    session = undefined

    partial.value = ''

    volume.value = 0

    seconds.value = 0

    try {
      cancelPending?.cancel()
    } catch {
      // 页面离开时原生模块可能已销毁，不覆盖现有草稿。
    }

    settleStop(false)
  }

  /** 结束录音并等待最终识别结果。
   * @param complete 等待发送时使用的完成回调。
   */
  function stop(complete?: (completed: boolean) => void) {
    if (!session) {
      complete?.(false)

      return
    }

    onStopped ??= complete

    session.stop()
  }

  /** 点击话筒启动识别，再次点击结束录音并等待文字。 */
  function toggle() {
    if (listening.value) {
      stop()

      return
    }

    if (disabled.value) {
      return
    }
    const ticket = ++revision
    const context = options.context()

    error.value = ''

    partial.value = ''

    volume.value = 0

    seconds.value = 0

    listening.value = true

    timer = setTimeout(() => {
      cancel()

      error.value = '语音识别超时，请检查网络后重试'
    }, 100000)

    try {
      const active = startSpeechRecognition({
        activity: (level, duration) => {
          if (ticket === revision) {
            volume.value = level

            seconds.value = duration
          }
        },
        partial: (text) => {
          if (ticket === revision) {
            partial.value = text
          }
        },
        result: (text) => {
          if (
            ticket === revision &&
            context === options.context() &&
            !disabled.value
          ) {
            options.append(text)
          }
        },
        error: (message) => {
          if (ticket === revision) {
            error.value = message
          }
        },
        end: () => {
          if (ticket === revision) {
            clearTimeout(timer)

            listening.value = false

            session = undefined

            partial.value = ''

            settleStop(!error.value)
          }
        },
      })

      if (listening.value && ticket === revision) {
        session = active
      }
    } catch (cause) {
      cancel()

      error.value = cause instanceof Error ? cause.message : '无法启动语音输入'
    }
  }

  watch(
    [disabled, options.context],
    () => {
      cancel()

      error.value = ''
    },
    { flush: 'sync' },
  )

  /** 浏览器标签页隐藏时立即结束麦克风会话。 */
  function visibilityChanged() {
    // #ifdef H5
    if (document.visibilityState !== 'visible') {
      cancel()
    }
    // #endif
  }

  onMounted(() => {
    // #ifdef H5
    document.addEventListener('visibilitychange', visibilityChanged)
    // #endif
  })

  onBeforeUnmount(() => {
    cancel()

    // #ifdef H5
    document.removeEventListener('visibilitychange', visibilityChanged)
    // #endif
  })

  return { listening, error, partial, volume, seconds, toggle, stop, cancel }
}
