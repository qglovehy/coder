import { validEmail } from './settings'

export interface MailConfigurationInput {
  host: string
  port: string
  user: string
  password: string
  from: string
  recipient: string
  batteryReminderEnabled: boolean
  temperatureReminderEnabled: boolean
}

export interface MailConfigurationStatus extends Omit<
  MailConfigurationInput,
  'password'
> {
  configured: boolean
  passwordConfigured: boolean
}

/** 校验 SMTP 表单，已有授权码仅允许在保留原发信账号时留空。
 * @param input 用户填写的 SMTP 配置。
 * @param current 电脑返回的不含授权码的配置状态。
 */
export function mailConfigurationError(
  input: MailConfigurationInput,
  current: MailConfigurationStatus,
) {
  if (
    typeof input.batteryReminderEnabled !== 'boolean' ||
    typeof input.temperatureReminderEnabled !== 'boolean'
  ) {
    return '电脑邮件提醒选项格式无效，请重新读取配置'
  }

  if (
    [input.user, input.from, input.recipient].some(
      (value) =>
        new RegExp('[\'"\\\\]').test(value) ||
        [...value].some((character) => {
          const code = character.charCodeAt(0)

          return code < 32 || code === 127
        }),
    )
  ) {
    return '邮箱地址不能包含控制字符、引号或反斜杠'
  }

  if (!new RegExp('^[a-zA-Z0-9.-]{1,253}$').test(input.host.trim())) {
    return '请输入 SMTP 服务器地址，例如 smtp.qq.com，不要包含协议或路径'
  }

  if (
    !new RegExp('^\\d{1,5}$').test(input.port.trim()) ||
    Number(input.port) < 1 ||
    Number(input.port) > 65535
  ) {
    return 'SMTP 端口必须为 1 到 65535 的整数'
  }

  if (!validEmail(input.user.trim())) {
    return '请输入有效的发信邮箱'
  }

  if (input.from.trim() && !validEmail(input.from.trim())) {
    return '请输入有效的发件人地址，或留空使用发信邮箱'
  }

  if (input.recipient.trim() && !validEmail(input.recipient.trim())) {
    return '请输入有效的电脑提醒收信邮箱，或留空关闭电脑邮件提醒'
  }

  if (
    (input.batteryReminderEnabled || input.temperatureReminderEnabled) &&
    !validEmail(input.recipient.trim())
  ) {
    return '勾选电脑提醒时，请填写有效的电脑提醒收信邮箱'
  }

  if (
    !input.password &&
    (!current.passwordConfigured ||
      input.user.trim() !== current.user ||
      input.host.trim() !== current.host)
  ) {
    return '请输入 SMTP 授权码；更换服务器或发信邮箱时需要重新填写'
  }

  if (
    input.password &&
    (!new RegExp('^[\\x21-\\x7e]{1,256}$').test(input.password) ||
      new RegExp('[\'"\\\\]').test(input.password))
  ) {
    return 'SMTP 授权码不能包含空白、引号或反斜杠，长度不能超过 256 个字符'
  }

  return ''
}
