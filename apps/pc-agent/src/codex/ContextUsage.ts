import { open } from 'node:fs/promises'
import type { RemoteContextUsage } from '@coder/protocol/remote'

/** 校验真实上下文计数；缺失窗口不能伪造为固定模型容量。
 * @param usedTokens 最近一次请求实际使用的上下文 token 数。
 * @param contextWindow 服务提供的模型上下文窗口。
 */
export function contextUsage(
  usedTokens: unknown,
  contextWindow: unknown,
): RemoteContextUsage | null {
  if (
    typeof usedTokens !== 'number' ||
    !Number.isFinite(usedTokens) ||
    usedTokens < 0
  ) {
    return null
  }

  return {
    usedTokens,
    contextWindow:
      typeof contextWindow === 'number' &&
      Number.isFinite(contextWindow) &&
      contextWindow > 0
        ? contextWindow
        : null,
    updatedAt: Date.now(),
  }
}

/** 从 app-server 返回的历史日志尾部读取最近计数和同一轮的模型，最多读取 2MB。
 * @param path app-server 提供的会话日志路径，不接受手机指定路径。
 */
export async function readStoredContext(
  path?: string | null,
): Promise<(RemoteContextUsage & { model?: string }) | null> {
  if (!path) {
    return null
  }
  let file: Awaited<ReturnType<typeof open>> | undefined

  try {
    file = await open(path, 'r')
    const stat = await file.stat()
    const length = Math.min(stat.size, 2 * 1024 * 1024)
    const buffer = Buffer.alloc(length)

    await file.read(buffer, 0, length, stat.size - length)
    const lines = buffer.toString('utf8').split('\n')
    let usage: RemoteContextUsage | null = null

    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index]

      if (
        usage
          ? !line.includes('turn_context') &&
            !line.includes('task_started') &&
            !line.includes('turn_started')
          : !line.includes('token_count')
      ) {
        continue
      }

      try {
        const event = JSON.parse(line)

        if (usage) {
          if (event.type === 'turn_context') {
            const model = event.payload?.model

            return typeof model === 'string' && model
              ? { ...usage, model }
              : usage
          }

          if (
            event.type === 'event_msg' &&
            ['task_started', 'turn_started'].includes(event.payload?.type)
          ) {
            break
          }

          continue
        }

        const info =
          event.type === 'event_msg' && event.payload?.type === 'token_count'
            ? event.payload.info
            : null
        const result = contextUsage(
          info?.last_token_usage?.total_tokens,
          info?.model_context_window,
        )

        if (result) {
          usage = {
            ...result,
            updatedAt: Date.parse(event.timestamp) || result.updatedAt,
          }

          if (!usage.contextWindow) {
            break
          }
        }
      } catch {
        // 并发写入可能留下未完成的最后一行，继续查找上一条完整计数。
      }
    }

    return usage
  } catch {
    // 非文件存储、日志轮转或旧版本缺少统计时保留未知状态。
  } finally {
    await file?.close()
  }

  return null
}
