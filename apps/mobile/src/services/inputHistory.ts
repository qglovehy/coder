/** 输入历史游标，回到最新位置时恢复尚未发送的草稿。 */
export class InputHistory {
  private index = -1
  private draft = ''
  private entries: string[] = []

  /** 判断当前是否正在浏览历史输入。 */
  get browsing() {
    return this.index >= 0
  }

  /** 清除当前导航状态，下一次上键重新保存草稿。 */
  reset() {
    this.index = -1

    this.entries = []
  }

  /** 读取上一条输入，开始导航时对最近一百条历史拍快照。
   * @param current 尚未发送的当前草稿。
   * @param entries 从旧到新排列的历史输入。
   */
  previous(current: string, entries: string[]) {
    if (this.index === -1) {
      this.draft = current

      this.entries = entries.slice(-100).reverse()
    }

    if (!this.entries.length) {
      return current
    }

    this.index = Math.min(this.index + 1, this.entries.length - 1)

    return this.entries[this.index]
  }

  /** 读取下一条输入，到达最新位置时恢复草稿。
   * @param current 未进入历史导航时保持不变的当前草稿。
   */
  next(current: string) {
    if (this.index < 0) {
      return current
    }

    this.index--

    return this.index === -1 ? this.draft : this.entries[this.index]
  }
}
