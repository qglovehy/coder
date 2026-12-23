import type { RemoteTemperature } from '@coder/protocol/remote'
import { validEmail } from '@coder/protocol/settings'
import {
  HighTemperatureReminder,
  TEMPERATURE_MAIL_ALERT_CELSIUS,
  TEMPERATURE_MAIL_RECOVERY_CELSIUS,
  temperatureNotice,
} from '@coder/protocol/temperatureReminders'
import { sendSmtp, mailReminderRecipient, type MailContent } from './SmtpMail'

/** 按电脑系统热区温度发送分档邮件，从 50°C 开始，持续警告时有限重发。 */
export class TemperatureMail {
  private reminder = new HighTemperatureReminder()
  private pending = false

  /** 注入现有邮件接口，测试期间不连接真实邮箱。
   * @param send 现有 SMTP 发送函数。
   * @param recipient 现有 SMTP_TO 收信地址，未配置时为空。
   */
  constructor(
    private send: (content: MailContent) => Promise<void> = sendSmtp,
    private recipient: () => string = () =>
      mailReminderRecipient('temperature'),
  ) {}

  /** 仅检查电脑系统热区，显卡或 CPU 升温不触发邮件；失败允许下次重试。
   * @param snapshot 当前电脑温度及数据来源。
   */
  async observe(snapshot: RemoteTemperature) {
    const sensors = (snapshot.thermalZones ?? snapshot.sensors).filter(
      (sensor) =>
        sensor.kind === 'thermal-zone' &&
        Number.isFinite(sensor.celsius) &&
        sensor.celsius > 0 &&
        sensor.celsius <= 150,
    )
    const systemSnapshot: RemoteTemperature = {
      ...snapshot,
      source: 'acpi',
      celsius: sensors.length
        ? Math.max(...sensors.map((sensor) => sensor.celsius))
        : null,
      sensors,
      alertCelsius: TEMPERATURE_MAIL_ALERT_CELSIUS,
      recoveryCelsius: TEMPERATURE_MAIL_RECOVERY_CELSIUS,
    }
    const to = this.recipient()

    if (
      !this.reminder.shouldNotify(
        systemSnapshot,
        !this.pending && validEmail(to),
        Date.now(),
        true,
      )
    ) {
      return
    }

    this.pending = true

    try {
      const notice = temperatureNotice(systemSnapshot)

      await this.send({
        to,
        subject: 'CodeR · ' + notice.title,
        text: notice.content,
      })
    } catch (error) {
      this.reminder.retry()

      throw error
    } finally {
      this.pending = false
    }
  }
}
