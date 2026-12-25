import { attachmentLimits } from '@coder/protocol/attachments'
import { directApiFetch } from './directFetch'

/** 读取有明确大小上限的响应，超限时取消剩余数据。
 * @param response API 或图片 CDN 的响应。
 * @param limit 允许读取的字节数。
 */
async function readBytes(response: Response, limit: number) {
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

/** 通过 API 生成一组图片，取回可持久化的图片字节。
 * @param connection 用户保存的服务地址、模型和密钥。
 * @param prompt 用户确认发送的画面描述。
 * @param count 本次生成张数。
 * @param request 隔离测试使用的 HTTP 客户端。
 * @param reference 可选参考图，使用图片编辑接口时上传。
 */
export async function generateApiImages(
  connection: { apiKey: string; baseUrl: string; model: string },
  prompt: string,
  count: number,
  request = directApiFetch,
  reference?: { bytes: Buffer; mime: string },
) {
  const signal = AbortSignal.timeout(30 * 60_000)
  const settings = { model: connection.model, prompt, n: count }
  const form = reference ? new FormData() : undefined

  if (form && reference) {
    for (const [key, value] of Object.entries(settings)) {
      form.set(key, String(value))
    }

    form.set(
      'image',
      new Blob([new Uint8Array(reference.bytes)], { type: reference.mime }),
      'reference.' + reference.mime.slice('image/'.length),
    )
  }
  let response: Response

  try {
    response = await request(
      connection.baseUrl.replace(new RegExp('\\/$'), '') +
        '/images/' +
        (form ? 'edits' : 'generations'),
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: 'Bearer ' + connection.apiKey,
          ...(!form && { 'Content-Type': 'application/json' }),
        },
        body: form ?? JSON.stringify(settings),
      },
    )
  } catch {
    throw new Error('无法连接 API 生图服务，或请求已超时')
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)

    throw new Error('API 生图失败（HTTP ' + response.status + '）')
  }
  const raw = await readBytes(
    response,
    Math.ceil((attachmentLimits.totalBytes * 4) / 3) + 1024 ** 2,
  )
  let result: { data?: { url?: string; b64_json?: string }[] }

  try {
    result = JSON.parse(raw.toString('utf8'))
  } catch {
    throw new Error('图片服务返回了无法读取的响应')
  }

  if (
    !Array.isArray(result?.data) ||
    !result.data.length ||
    result.data.length > count
  ) {
    throw new Error('图片服务返回的图片数量无效')
  }
  const images = []
  let remaining = attachmentLimits.totalBytes

  for (const item of result.data) {
    const limit = Math.min(remaining, attachmentLimits.fileBytes)
    let bytes: Buffer

    if (
      typeof item?.b64_json === 'string' &&
      item.b64_json.length &&
      item.b64_json.length <= Math.ceil(limit / 3) * 4
    ) {
      bytes = Buffer.from(item.b64_json, 'base64')
    } else {
      const url = typeof item?.url === 'string' ? URL.parse(item.url) : null

      if (
        !url ||
        url.origin !== new URL(connection.baseUrl).origin ||
        url.username ||
        url.password
      ) {
        throw new Error('图片服务返回了无法验证的图片地址')
      }
      const download = await request(url, { redirect: 'error', signal }).catch(
        () => {
          throw new Error('生成图片下载失败或超时')
        },
      )

      if (!download.ok) {
        await download.body?.cancel().catch(() => undefined)

        throw new Error('生成图片下载失败（HTTP ' + download.status + '）')
      }

      bytes = await readBytes(download, limit)
    }

    if (!bytes.length || bytes.length > limit) {
      throw new Error('生成图片为空或超过附件大小限制')
    }

    remaining -= bytes.length

    images.push(bytes)
  }

  return images
}
