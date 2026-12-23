import type { RemoteBattery } from './remote'

/** 低电量期间只提醒一次，恢复电量或接电后允许下一次提醒。 */
export class LowBatteryReminder {
  private notified = false

  /** 判断最新采样是否需要提醒；未知和错误采样不重置提醒记录。
   * @param snapshot 当前电脑电量快照。
   * @param canNotify 当前是否允许弹窗；不允许时仅更新重置状态。
   */
  shouldNotify(snapshot: RemoteBattery, canNotify = true): boolean {
    if (
      snapshot.charging === true ||
      snapshot.pluggedIn === true ||
      (snapshot.status === 'available' &&
        snapshot.percent !== null &&
        snapshot.percent > 20)
    ) {
      this.notified = false

      return false
    }

    if (
      snapshot.status !== 'available' ||
      snapshot.percent === null ||
      snapshot.charging !== false ||
      snapshot.pluggedIn !== false ||
      this.notified ||
      !canNotify
    ) {
      return false
    }

    this.notified = true

    return true
  }

  /** 更换电脑或弹窗调用失败后允许重新提醒。 */
  reset() {
    this.notified = false
  }
}

/** 充电达到 95% 后每轮只提醒一次，确认停止充电后允许下一轮提醒。 */
export class ChargingBatteryReminder {
  private notified = false

  /** 判断充电采样是否达到提醒条件；未知和错误采样保留提醒记录。
   * @param snapshot 当前电脑电量快照。
   * @param canNotify 当前是否允许弹窗；不允许时仅更新重置状态。
   */
  shouldNotify(snapshot: RemoteBattery, canNotify = true): boolean {
    if (snapshot.status !== 'available') {
      return false
    }

    if (snapshot.charging === false) {
      this.notified = false

      return false
    }

    if (
      snapshot.charging !== true ||
      snapshot.percent === null ||
      snapshot.percent < 95 ||
      this.notified ||
      !canNotify
    ) {
      return false
    }

    this.notified = true

    return true
  }

  /** 弹窗调用失败后允许重新提醒。 */
  reset() {
    this.notified = false
  }
}
