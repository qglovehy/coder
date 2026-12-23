import { ref } from 'vue'

/** 管理密钥输入及重试；只有保存、重启和重连全部成功后才完成等待。 */
export function useRelaySecret() {
  const visible = ref(false)
  const secret = ref('')
  const saving = ref(false)
  const error = ref('')
  let submit: ((secret: string) => Promise<void>) | undefined
  let finish: ((success: boolean) => void) | undefined
  let revision = 0

  /** 更新当前输入，密钥只保留在本次弹窗内存。
   * @param value 用户输入的中转密钥。
   */
  function updateSecret(value: string) {
    if (!saving.value) {
      secret.value = value
    }
  }

  /** 清理密钥并结束旧连接的等待，迟到响应不能影响新弹窗。 */
  function cancel() {
    revision++

    visible.value = false

    secret.value = ''

    saving.value = false

    submit = undefined

    finish?.(false)

    finish = undefined
  }

  /** 等待用户填写，不因遮罩点击或校验失败结束。
   * @param save 验证、保存密钥并重启重连的操作。
   * @param reason 电脑返回的缺失或错误密钥提示。
   */
  function open(save: (secret: string) => Promise<void>, reason: string) {
    cancel()

    submit = save

    error.value = reason

    visible.value = true

    return new Promise<boolean>((resolve) => {
      finish = resolve
    })
  }

  /** 保存期间阻止重复提交；失败留在原弹窗，允许修正密钥后重试。 */
  async function save() {
    if (saving.value || !submit) {
      return
    }

    if (secret.value.trim().length < 32) {
      error.value = 'RELAY_SECRET 至少 32 个字符'

      return
    }

    const ticket = revision

    saving.value = true

    error.value = ''

    try {
      await submit(secret.value.trim())

      if (ticket === revision) {
        finish?.(true)

        finish = undefined

        cancel()
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value =
          cause instanceof Error ? cause.message : '保存失败，请重试'
      }
    } finally {
      if (ticket === revision) {
        saving.value = false
      }
    }
  }

  return { visible, secret, saving, error, open, save, cancel, updateSecret }
}
