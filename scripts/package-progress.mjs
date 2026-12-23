/** 交互终端原地刷新进度条，重定向或测试环境保留普通逐行输出。
 * @param output 标准输出流或隔离测试中的替代输出。
 */
export function consolePackageProgress(output = process.stdout) {
  let inline = false

  return (message) => {
    if (output.isTTY && new RegExp('^压缩 ZIP ').test(message)) {
      output.write('\r' + message + '\u001b[K')

      inline = true
    } else {
      if (inline) {
        output.write('\n')

        inline = false
      }

      output.write(message + '\n')
    }
  }
}

/** 生成 ZIP 压缩使用的终端进度条。
 * @param percent 当前完成百分比。
 */
function progressBar(percent) {
  const filled = Math.max(0, Math.min(20, Math.floor(percent / 5)))

  return '[' + '='.repeat(filled) + ' '.repeat(20 - filled) + ']'
}

/** 记录 ZIP 的文件完成量和实际写入量，限频刷新并确保显示完成状态。
 * @param report 输出回调。
 * @param total 待压缩文件总数。
 * @param clock 可替换的毫秒时钟。
 */
export function zipProgressReporter(report, total, clock = Date.now) {
  let last = -Infinity
  let completed = false

  return ({ processed, written }) => {
    const now = clock()

    if (!report || completed || (now - last < 2000 && processed < total)) {
      return
    }

    last = now

    completed = processed >= total
    const percent = Math.min(100, Math.floor((processed / total) * 100))

    report(
      '压缩 ZIP ' +
        progressBar(percent) +
        ' ' +
        percent +
        '%（' +
        processed +
        '/' +
        total +
        ' 个文件，已写入 ' +
        (written / 1024 ** 2).toFixed(1) +
        ' MiB）',
    )
  }
}
