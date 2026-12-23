/** 分块累积 JSON 行，仅在完整行到达时拼接，避免长响应反复扫描。 */
export class JsonLineBuffer {
  private fragments: string[] = []
  private length = 0
  private oversizedHead: string | undefined
  private oversizedTail = ''

  /** 创建有上限的协议行缓冲。
   * @param consume 接收完整 JSON 行的回调。
   * @param maxLength 单行最多保留的字符数，防止异常输出无限占用内存。
   * @param onOversized 丢弃后通知调用方，便于隔离对应请求。
   */
  constructor(
    private consume: (line: string) => void,
    private maxLength = 64 * 1024 * 1024,
    private onOversized?: (head: string, tail: string) => void,
  ) {}

  /** 按换行边界处理新分块，每个字符仅扫描一次。
   * @param chunk 已解码为 UTF-8 文本的标准输出分块。
   */
  push(chunk: string) {
    let start = 0

    while (start < chunk.length) {
      const end = chunk.indexOf('\n', start)
      const fragment = end < 0 ? chunk.slice(start) : chunk.slice(start, end)

      if (
        this.onOversized &&
        (this.oversizedHead !== undefined ||
          this.length + fragment.length > this.maxLength)
      ) {
        if (this.oversizedHead === undefined) {
          let head = ''

          for (const piece of this.fragments) {
            head += piece.slice(0, 256 - head.length)

            if (head.length === 256) {
              break
            }
          }

          this.oversizedHead = head + fragment.slice(0, 256 - head.length)

          this.fragments = []

          this.length = 0
        }

        this.oversizedTail = (this.oversizedTail + fragment.slice(-256)).slice(
          -256,
        )

        if (end < 0) {
          return
        }

        this.onOversized(this.oversizedHead, this.oversizedTail)

        this.oversizedHead = undefined

        this.oversizedTail = ''

        start = end + 1

        continue
      }

      if (this.length + fragment.length > this.maxLength) {
        this.fragments = []

        this.length = 0

        throw new Error(
          'Codex 单行响应超过缓冲上限，已停止进程以避免内存持续增长',
        )
      }

      this.fragments.push(fragment)

      this.length += fragment.length

      if (end < 0) {
        return
      }
      const line = this.fragments.join('')

      this.fragments = []

      this.length = 0

      if (line.trim()) {
        this.consume(line)
      }

      start = end + 1
    }
  }
}
