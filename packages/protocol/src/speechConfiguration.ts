export interface SpeechConfigurationStatus {
  configured: boolean
  appId: string
  secretIdConfigured: boolean
  secretKeyConfigured: boolean
}

export interface SpeechConfigurationInput {
  appId: string
  secretId: string
  secretKey: string
}

/** 检查新配置，已有凭据允许留空保留，拒绝无法安全存入环境文件的字符。
 * @param input 用户当前填写的语音配置。
 * @param current 电脑返回的不含密钥的现有配置状态。
 */
export function speechConfigurationError(
  input: SpeechConfigurationInput,
  current: SpeechConfigurationStatus,
) {
  if (!new RegExp('^\\d{1,20}$').test(input.appId.trim())) {
    return '请输入有效的数字 AppID'
  }

  for (const [field, configured] of [
    ['secretId', current.secretIdConfigured],
    ['secretKey', current.secretKeyConfigured],
  ] as const) {
    const value = input[field].trim()
    const label = field === 'secretId' ? 'SecretId' : 'SecretKey'

    if (!value && !configured) {
      return '请输入 ' + label
    }

    if (
      value &&
      (!new RegExp('^[\\x21-\\x7e]{1,256}$').test(value) ||
        new RegExp('[\'"\\\\]').test(value))
    ) {
      return label + ' 不能包含空白、引号或反斜杠，长度不能超过 256 个字符'
    }
  }

  return ''
}
