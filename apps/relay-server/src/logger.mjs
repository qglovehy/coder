import { writeSync } from 'node:fs'

/** 创建仅记录异常的 JSON 日志，由进程守护器落盘与轮转。
 * @param options 需要脱敏的密钥和可选测试输出函数。
 */
export function createLogger(options = {}) {
  const secrets = (options.secrets || []).filter(
    (value) => typeof value === 'string' && value.length > 0,
  )
  const write =
    options.write ||
    ((level, line) => {
      writeSync(level === 'info' ? process.stdout.fd : process.stderr.fd, line)
    })

  /** 写一条有时间、等级及事件名的日志；日志输出失败不递归触发崩溃。
   * @param level 日志等级。
   * @param event 固定的服务事件名。
   * @param details 服务生成的上下文，不包含消息正文或请求头。
   */
  function log(level, event, details = {}) {
    if (level === 'info') {
      return
    }

    try {
      const line = JSON.stringify(
        { ...details, time: new Date().toISOString(), level, event },
        (key, value) => {
          if (
            typeof value !== 'string' ||
            ['time', 'level', 'event'].includes(key)
          ) {
            return value
          }
          let redacted = value

          for (const secret of secrets) {
            redacted = redacted.split(secret).join('[REDACTED]')
          }

          return redacted
        },
      )

      write(level, line + '\n')
    } catch {
      // 标准错误关闭时不影响连接处理，也不再次写入同一个失败输出。
    }
  }

  return log
}

/** 提取完整异常栈和原始原因，循环 cause 不会阻塞崩溃退出。
 * @param error 启动或进程级异常。
 * @param seen 已经记录的异常对象。
 * @param depth 当前原因链层数。
 */
export function errorDetails(error, seen = new Set(), depth = 0) {
  if (!(error instanceof Error)) {
    return {
      errorName: 'NonError',
      valueType: typeof error,
      message:
        typeof error === 'string'
          ? error.slice(0, 32000)
          : '异常不是 Error 对象',
    }
  }

  if (seen.has(error) || depth >= 8) {
    return { errorName: error.name, message: '原因链已循环或达到八层上限' }
  }

  seen.add(error)

  return {
    errorName: error.name,
    errorCode: ['string', 'number'].includes(typeof error.code)
      ? error.code
      : undefined,
    message: error.message.slice(0, 32000),
    stack: error.stack?.slice(0, 128000),
    syscall: typeof error.syscall === 'string' ? error.syscall : undefined,
    cause:
      error.cause === undefined
        ? undefined
        : errorDetails(error.cause, seen, depth + 1),
    errors:
      error instanceof AggregateError
        ? error.errors
            .slice(0, 8)
            .map((item) => errorDetails(item, seen, depth + 1))
        : undefined,
  }
}
