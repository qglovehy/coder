/** 读取有明确大小上限的图片响应，超限时取消剩余数据。
 * @param response API 或图片 CDN 的响应。
 * @param limit 允许读取的字节数。
 */
export async function readImageBytes(response: Response, limit: number) {
  const reader = response.body?.getReader()

  if (!reader) {
    throw new Error('图片服务返回了空响应')
  }
  const chunks: Uint8Array[] = []
  let size = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()

      if (done) {
        return Buffer.concat(chunks, size)
      }

      size += value.length

      if (size > limit) {
        throw new Error('图片服务返回的数据超过大小限制')
      }

      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
