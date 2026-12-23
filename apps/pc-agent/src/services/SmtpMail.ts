import nodemailer from 'nodemailer'
import { validEmail } from '@coder/protocol/settings'
import { mailEnvironment } from './MailConfiguration'

export interface MailContent {
  to: string
  subject: string
  text: string
}

/** 读取电脑本地 SMTP 配置，密码不回传手机或写入日志。
 * @param environment 电脑代理加载后的环境变量。
 */
export function smtpConfiguration(
  environment: NodeJS.ProcessEnv = mailEnvironment(),
) {
  const port = Number(environment.SMTP_PORT || 465)
  const host = environment.SMTP_HOST?.trim() || ''
  const user = environment.SMTP_USER?.trim() || ''
  const from = environment.SMTP_FROM?.trim() || user
  const pass = environment.SMTP_PASS || ''

  if (
    !host ||
    new RegExp('[\\s/@?#]').test(host) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !validEmail(user) ||
    !validEmail(from) ||
    !pass
  ) {
    return null
  }

  return { host, port, user, from, pass }
}

/** 按提醒类别检查电脑已保存的邮件开关，旧配置未设置开关时保留原行为。
 * @param kind 电源电量或电脑温度邮件的类别。
 * @param environment 包含最新 SMTP 配置和独立提醒开关的环境。
 */
export function mailReminderRecipient(
  kind: 'battery' | 'temperature',
  environment = mailEnvironment(),
) {
  const key =
    kind === 'battery'
      ? 'SMTP_BATTERY_REMINDER_ENABLED'
      : 'SMTP_TEMPERATURE_REMINDER_ENABLED'

  if (environment[key] !== undefined && environment[key] !== '1') {
    return ''
  }

  return smtpConfiguration(environment) ? environment.SMTP_TO?.trim() || '' : ''
}

/** 使用电脑 SMTP 配置发送纯文本完成摘要。
 * @param content 明确的收信邮箱、主题和结果摘要。
 */
export async function sendSmtp(content: MailContent) {
  const configuration = smtpConfiguration()

  if (!configuration) {
    throw new Error('电脑尚未配置完整的 SMTP 发信信息')
  }
  const transporter = nodemailer.createTransport({
    host: configuration.host,
    port: configuration.port,
    secure: configuration.port === 465,
    requireTLS: configuration.port !== 465,
    auth: { user: configuration.user, pass: configuration.pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })

  try {
    await transporter.sendMail({ ...content, from: configuration.from })
  } finally {
    transporter.close()
  }
}
