/** 将上游 SSE 数据逐条解码，支持跨网络块和 CRLF，拒绝无限响应。
 * @param response 上游的 Chat Completions 流。
 */
export async function* chatChunks(
  response: Response,
): AsyncGenerator<Record<string, unknown>> {
  const reader = response.body?.getReader()

  if (!reader) {
    throw new Error('模型返回空响应')
  }
  const decoder = new TextDecoder()
  let pending = ''
  let total = 0

  try {
    while (true) {
      const { value, done } = await reader.read()

      pending += decoder.decode(value, { stream: !done })

      total += value?.byteLength || 0

      if (total > 32 * 1024 * 1024) {
        throw new Error('模型响应超过大小限制')
      }
      let split: RegExpExecArray | null

      while ((split = new RegExp('\\r?\\n\\r?\\n').exec(pending))) {
        const frame = pending.slice(0, split.index)

        pending = pending.slice(split.index + split[0].length)
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')

        if (data === '[DONE]') {
          return
        }

        if (data) {
          yield JSON.parse(data)
        }
      }

      if (done) {
        break
      }
    }
  } finally {
    await reader.cancel().catch(() => {})

    reader.releaseLock()
  }
}
