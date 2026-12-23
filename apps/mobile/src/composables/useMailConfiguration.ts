import { onScopeDispose, ref, watch } from 'vue'
import {
  mailConfigurationError,
  type MailConfigurationInput,
  type MailConfigurationStatus,
} from '@coder/protocol/mailConfiguration'
import { transport } from '../services/transport'

/** 管理 SMTP 表单，仅在内存保留授权码，关闭或断线时清空。
 * @param options 表单可见性、电脑连接和保存完成回调。
 */
export function useMailConfiguration(options: {
  visible: () => boolean
  connected: () => boolean
  saved?: (status: MailConfigurationStatus) => void
}) {
  const state = ref<MailConfigurationStatus | null>(null)
  const draft = ref<MailConfigurationInput>({
    host: '',
    port: '465',
    user: '',
    password: '',
    from: '',
    recipient: '',
    batteryReminderEnabled: false,
    temperatureReminderEnabled: false,
  })
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  const success = ref(false)
  let revision = 0

  /** 仅接受具有完整状态字段的响应，不从电脑加载已有授权码。
   * @param value 电脑返回的非敏感 SMTP 配置。
   */
  function apply(value: MailConfigurationStatus) {
    if (
      !value ||
      typeof value.configured !== 'boolean' ||
      typeof value.passwordConfigured !== 'boolean' ||
      typeof value.batteryReminderEnabled !== 'boolean' ||
      typeof value.temperatureReminderEnabled !== 'boolean' ||
      ['host', 'port', 'user', 'from', 'recipient'].some(
        (key) =>
          typeof (value as unknown as Record<string, unknown>)[key] !==
          'string',
      )
    ) {
      throw new Error('无法读取 SMTP 配置，请更新并重启电脑代理')
    }

    const {
      host,
      port,
      user,
      from,
      recipient,
      configured,
      passwordConfigured,
      batteryReminderEnabled,
      temperatureReminderEnabled,
    } = value

    state.value = {
      host,
      port,
      user,
      from,
      recipient,
      configured,
      passwordConfigured,
      batteryReminderEnabled,
      temperatureReminderEnabled,
    }

    draft.value = {
      host,
      port,
      user,
      from,
      recipient,
      password: '',
      batteryReminderEnabled,
      temperatureReminderEnabled,
    }
  }

  /** 展示旧代理接口缺失的明确原因，其他错误保留可操作的提示。
   * @param cause 电脑配置接口返回的失败原因。
   */
  function failure(cause: unknown) {
    const reason =
      cause instanceof Error ? cause.message : '无法确认 SMTP 配置，请重新读取'

    return new RegExp('项目不能为空|暂不支持此操作|未知操作|unknown action', 'i').test(reason)
      ? '电脑代理尚未加载 SMTP 配置接口，请更新并重启 PC Agent 后重试。'
      : reason
  }

  /** 读取当前电脑的共享发信配置，失败后允许主动重试。 */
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
      const result =
        await transport.request<MailConfigurationStatus>('mail.configuration')

      if (ticket === revision) {
        apply(result)
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value = failure(cause)
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** 独立保存电脑发信设置，成功后清空授权码并刷新邮箱状态。 */
  async function save() {
    if (!state.value || !options.connected() || loading.value || saving.value) {
      return
    }

    success.value = false

    error.value = mailConfigurationError(draft.value, state.value)

    if (error.value) {
      return
    }

    const ticket = revision

    saving.value = true

    try {
      const result = await transport.request<MailConfigurationStatus>(
        'mail.configure',
        { ...draft.value },
      )

      if (ticket === revision) {
        apply(result)

        success.value = true

        options.saved?.(result)
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value = failure(cause)
      }
    } finally {
      if (ticket === revision) {
        saving.value = false
      }
    }
  }

  /** 释放旧电脑的草稿，忽略关闭后返回的请求结果。 */
  function clear() {
    revision++

    state.value = null

    draft.value = {
      host: '',
      port: '465',
      user: '',
      password: '',
      from: '',
      recipient: '',
      batteryReminderEnabled: false,
      temperatureReminderEnabled: false,
    }

    loading.value = false

    saving.value = false

    error.value = ''

    success.value = false
  }

  watch(
    () => [options.visible(), options.connected()],
    () => {
      clear()

      void read()
    },
    { immediate: true },
  )

  onScopeDispose(clear)

  return { state, draft, loading, saving, error, success, read, save }
}
