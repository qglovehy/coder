import type { RemoteBattery } from '@coder/protocol/remote'
import { validEmail } from '@coder/protocol/settings'
import {
  LowBatteryReminder,
  ChargingBatteryReminder,
} from '@coder/protocol/batteryReminders'
import { sendSmtp, mailReminderRecipient, type MailContent } from './SmtpMail'

/** 电脑独立发送插电、拔电提醒，每轮一次，失败在下次采样重试。 */
export class BatteryMail {
  private low = new LowBatteryReminder()
  private charging = new ChargingBatteryReminder()
  private pending = false

  /** 注入 SMTP 和收信地址，使测试与真实邮箱隔离。
   * @param send 邮件传输。
   * @param recipient 当前有效收信地址，未配置时为空。
   */
  constructor(
    private send: (content: MailContent) => Promise<void> = sendSmtp,
    private recipient: () => string = () => mailReminderRecipient('battery'),
  ) {}

  /** 检查最新电量，处理供电周期变化并避免并发重复发信。
   * @param snapshot 电脑电量采样。
   */
  async observe(snapshot: RemoteBattery) {
    const to = this.recipient()
    const enabled = !this.pending && validEmail(to)
    const low = this.low.shouldNotify(snapshot, enabled)
    const charging = this.charging.shouldNotify(snapshot, enabled)

    if (!low && !charging) {
      return
    }

    this.pending = true

    try {
      await this.send({
        to,
        subject: low ? 'CodeR · 电脑需要插电' : 'CodeR · 电脑需要拔电',
        text: low
          ? '电脑剩余电量 ' + snapshot.percent + '%，请及时连接电源充电。'
          : '电脑电量已达到 ' + snapshot.percent + '%，请关闭电源，停止充电。',
      })
    } catch (error) {
      if (low) {
        this.low.reset()
      } else {
        this.charging.reset()
      }

      throw error
    } finally {
      this.pending = false
    }
  }
}
