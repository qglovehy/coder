import type { RemoteTemperature } from './remote'

export const TEMPERATURE_REFRESH_INTERVAL = 20_000
export const TEMPERATURE_STALE_AFTER = 60_000
export const TEMPERATURE_ALERT_CELSIUS = 60
export const TEMPERATURE_RECOVERY_CELSIUS = 55
export const TEMPERATURE_MAIL_ALERT_CELSIUS = 50
export const TEMPERATURE_MAIL_RECOVERY_CELSIUS = 45
export const TEMPERATURE_REPEAT_INTERVAL = 30 * 60_000

/** 将温度转换为关注、偏高、高温、警告四档，不将阈值当作硬件损坏界限。
 * @param celsius 当前摄氏温度。
 * @param firstThreshold 第一档提醒阈值，后续三档依次增加 10°C。
 */
export function temperatureAlertLevel(
  celsius: number,
  firstThreshold = TEMPERATURE_ALERT_CELSIUS,
): number {
  return celsius >= firstThreshold + 30
    ? 4
    : celsius >= firstThreshold + 20
      ? 3
      : celsius >= firstThreshold + 10
        ? 2
        : celsius >= firstThreshold
          ? 1
          : 0
}

/** 按当前档位生成共用邮件和 App 提醒文案。
 * @param snapshot 本次触发提醒的有效温度快照。
 */
export function temperatureNotice(snapshot: RemoteTemperature) {
  const level = temperatureAlertLevel(
    snapshot.celsius ?? 0,
    snapshot.alertCelsius,
  )
  const hottest = snapshot.sensors.find(
    (sensor) => sensor.celsius === snapshot.celsius,
  )
  const title =
    level === 4
      ? '电脑高温警告'
      : level === 3
        ? '电脑高温提醒'
        : level === 2
          ? '电脑温度偏高'
          : '电脑温度提醒'
  const advice =
    level === 4
      ? '温度很高，建议暂停高负载任务并检查散热、风扇和通风情况。'
      : level === 3
        ? '温度较高，请检查散热和通风，适当降低负载并留意是否持续升温。'
        : level === 2
          ? '温度开始偏高，请保持散热通风并留意后续温度变化。'
          : '温度已达到关注阈值，请留意后续温度变化并保持通风。'

  return {
    title,
    content:
      `${hottest?.label || '电脑'}当前温度 ${snapshot.celsius}°C。${advice}` +
      (snapshot.source === 'acpi'
        ? '\n数据来自 Windows 系统热区，不代表 CPU 核心温度。'
        : ''),
  }
}

/** 判断采样是否仍可用于展示或提醒，拒绝旧值和无效温度。
 * @param snapshot 电脑温度快照。
 * @param now 当前 Unix 毫秒时间。
 */
export function freshTemperature(
  snapshot: RemoteTemperature,
  now = Date.now(),
) {
  return (
    snapshot.status === 'available' &&
    snapshot.celsius !== null &&
    Number.isFinite(snapshot.celsius) &&
    snapshot.celsius > 0 &&
    snapshot.celsius <= 150 &&
    snapshot.updatedAt <= now + 5000 &&
    now - snapshot.updatedAt <= TEMPERATURE_STALE_AFTER
  )
}

/** 每个高温周期逐档升级提醒；邮件可有限重发，确认降温后开始新周期。 */
export class HighTemperatureReminder {
  private notifiedSensors = new Set<string>()
  private level = 0
  private sends = 0
  private repeats = 0
  private lastSentAt = 0
  private generation = 0
  private reservation?: {
    level: number
    sends: number
    repeats: number
    lastSentAt: number
    generation: number
  }

  /** 使用降温回差抑制重复提醒；来源丢失、读取失败不视为已经降温。
   * @param snapshot 当前温度及所有有效传感器。
   * @param canNotify 是否允许当前通道提醒。
   * @param now 当前 Unix 毫秒时间。
   * @param repeatCritical 是否允许警告档每隔 30 分钟补发，最多两次且每周期最多五次。
   */
  shouldNotify(
    snapshot: RemoteTemperature,
    canNotify = true,
    now = Date.now(),
    repeatCritical = false,
  ): boolean {
    if (!freshTemperature(snapshot, now)) {
      return false
    }
    const sensors = snapshot.sensors.filter(
      (sensor) =>
        Number.isFinite(sensor.celsius) &&
        sensor.celsius > 0 &&
        sensor.celsius <= 150,
    )
    const hot = sensors.filter(
      (sensor) => sensor.celsius >= snapshot.alertCelsius,
    )

    if (
      this.notifiedSensors.size > 0 &&
      [...this.notifiedSensors].every((id) =>
        sensors.some(
          (sensor) =>
            sensor.id === id && sensor.celsius <= snapshot.recoveryCelsius,
        ),
      )
    ) {
      this.reset()
    }

    if (this.notifiedSensors.size > 0) {
      for (const sensor of hot) {
        this.notifiedSensors.add(sensor.id)
      }
    }

    if (!canNotify || hot.length === 0) {
      return false
    }
    const level = temperatureAlertLevel(
      Math.max(...hot.map((sensor) => sensor.celsius)),
      snapshot.alertCelsius,
    )
    const repeat =
      repeatCritical &&
      level === 4 &&
      this.level === 4 &&
      now - this.lastSentAt >= TEMPERATURE_REPEAT_INTERVAL &&
      this.repeats < 2

    if (this.sends >= 5 || (level <= this.level && !repeat)) {
      return false
    }

    this.reservation = {
      level: this.level,
      sends: this.sends,
      repeats: this.repeats,
      lastSentAt: this.lastSentAt,
      generation: this.generation,
    }

    this.level = Math.max(this.level, level)

    this.sends++

    this.repeats += repeat ? 1 : 0

    this.lastSentAt = now

    for (const sensor of hot) {
      this.notifiedSensors.add(sensor.id)
    }

    return true
  }

  /** 更换电脑或发送失败时允许重新提醒。 */
  reset() {
    this.notifiedSensors.clear()

    this.level = 0

    this.sends = 0

    this.repeats = 0

    this.lastSentAt = 0

    this.reservation = undefined

    this.generation++
  }

  /** 本次发送失败时只撤销本次提醒记录，不撤销之前成功的档位。 */
  retry() {
    const previous = this.reservation

    if (!previous || previous.generation !== this.generation) {
      return
    }

    this.level = previous.level

    this.sends = previous.sends

    this.repeats = previous.repeats

    this.lastSentAt = previous.lastSentAt

    this.reservation = undefined
  }
}
