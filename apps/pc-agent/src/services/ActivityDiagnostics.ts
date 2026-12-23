import {
  activityLogs,
  type ActivityLogs,
  type ActivityLogSession,
} from './ActivityLogs'

/** 记录代理的关键运行错误，保留原控制台和 Node 默认崩溃行为。
 * @param logs 独立日志模块，测试可替换。
 */
export function installActivityDiagnostics(
  logs: ActivityLogs = activityLogs(),
) {
  logs.protect(process.env)
  const originalError = console.error
  const originalWarn = console.warn
  let session: ActivityLogSession | undefined

  /** 将控制台和致命异常写入独立代理错误会话。
   * @param event 错误来源。
   * @param details 堆栈或控制台参数。
   * @param level 日志级别。
   */
  function record(event: string, details: unknown, level: 'warn' | 'error') {
    session ??= logs.start({
      role: 'agent-errors',
      pid: process.pid,
      provider:
        process.env.CODER_CODEX_PROFILE ||
        process.env.CODER_API_CONNECTION_ID ||
        process.env.UNI_PLATFORM ||
        'agent',
    })

    session.record(event, details, level)
  }

  console.error = (...args: unknown[]) => {
    record('agent.error', args, 'error')

    originalError.apply(console, args)
  }

  console.warn = (...args: unknown[]) => {
    record('agent.warning', args, 'warn')

    originalWarn.apply(console, args)
  }

  /** 只监听监控事件，不阻止未捕获异常退出。
   * @param error 未捕获异常。
   * @param origin 原始异常来源。
   */
  function fatal(error: Error, origin: string) {
    logs.critical({ error, origin, pid: process.pid })
  }

  process.on('uncaughtExceptionMonitor', fatal)

  /** 恢复原有控制台与监听，供测试和正常模块释放使用。 */
  return () => {
    console.error = originalError

    console.warn = originalWarn

    process.off('uncaughtExceptionMonitor', fatal)
  }
}
