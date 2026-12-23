import { onScopeDispose, ref, watch } from 'vue'
import {
  speechConfigurationError,
  type SpeechConfigurationInput,
  type SpeechConfigurationStatus,
} from '@coder/protocol/speechConfiguration'
import { transport } from '../services/transport'

/** 将旧代理误走项目校验的错误解释为接口未加载，其他错误保留原始原因。
 * @param cause 语音配置请求返回的错误。
 * @param fallback 未提供有效错误原因时使用的提示。
 */
function configurationFailure(cause: unknown, fallback: string) {
  const text = cause instanceof Error ? cause.message : fallback

  if (
    new RegExp('项目不能为空|暂不支持此操作|未知操作|unknown action', 'i').test(
      text,
    )
  ) {
    return '电脑代理尚未加载语音配置接口，请更新并重启 PC Agent，再重新读取配置状态。'
  }

  return text
}

/** 管理语音配置草稿，关闭或更换连接时清空密钥并忽略迟到结果。
 * @param options 配置视图状态、刷新标记以及保存成功回调。
 */
export function useSpeechConfiguration(options: {
  visible: () => boolean
  connected: () => boolean
  context?: () => string
  refresh?: () => number
  saved?: () => void
}) {
  const state = ref<SpeechConfigurationStatus | null>(null)
  const draft = ref<SpeechConfigurationInput>({
    appId: '',
    secretId: '',
    secretKey: '',
  })
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  const success = ref(false)
  let revision = 0

  /** 校验状态响应，防止旧代理或错误数据被显示为已配置。
   * @param value 电脑返回的不含凭据的语音配置状态。
   */
  function apply(value: SpeechConfigurationStatus) {
    if (
      !value ||
      typeof value.configured !== 'boolean' ||
      typeof value.appId !== 'string' ||
      typeof value.secretIdConfigured !== 'boolean' ||
      typeof value.secretKeyConfigured !== 'boolean'
    ) {
      throw new Error('无法读取语音配置，请更新电脑代理后重试')
    }

    state.value = value

    draft.value.appId = value.appId
  }

  /** 获取电脑有效配置状态，已有密钥不会写入表单。 */
  async function read() {
    if (
      !options.visible() ||
      !options.connected() ||
      loading.value ||
      saving.value
    ) {
      return
    }

    const ticket = revision

    loading.value = true

    error.value = ''

    success.value = false

    try {
      const result = await transport.request<SpeechConfigurationStatus>(
        'speech.configuration',
      )

      if (ticket === revision) {
        apply(result)
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value = configurationFailure(cause, '无法读取语音配置')
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** 保存当前凭据一次，成功后立即擦除密钥草稿。 */
  async function save() {
    if (!state.value || !options.connected() || saving.value || loading.value) {
      return
    }

    error.value = speechConfigurationError(draft.value, state.value)

    success.value = false

    if (error.value) {
      return
    }

    const ticket = revision

    saving.value = true

    try {
      const result = await transport.request<SpeechConfigurationStatus>(
        'speech.configure',
        { ...draft.value },
      )

      if (ticket === revision) {
        apply(result)

        draft.value.secretId = ''

        draft.value.secretKey = ''

        success.value = true

        options.saved?.()
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value = configurationFailure(
          cause,
          '未确认语音配置保存结果，请重新检查',
        )
      }
    } finally {
      if (ticket === revision) {
        saving.value = false
      }
    }
  }

  /** 释放旧连接的状态和凭据，不取消电脑端已经受理的保存。 */
  function clear() {
    revision++

    state.value = null

    draft.value = { appId: '', secretId: '', secretKey: '' }

    loading.value = false

    saving.value = false

    error.value = ''

    success.value = false
  }

  watch(
    () => [
      options.visible(),
      options.connected(),
      options.context?.(),
      options.refresh?.(),
    ],
    () => {
      clear()

      void read()
    },
    { immediate: true },
  )

  onScopeDispose(clear)

  return { state, draft, loading, saving, error, success, read, save }
}
