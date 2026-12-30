import { attachmentLimits } from '@coder/protocol/attachments'
import type { StoredApiConnection } from './ApiConnectionStore'
import { directApiFetch } from './directFetch'
import { readImageBytes } from './imageResponse'

type ReferenceImage = { bytes: Buffer; mime: string }
type ImageProtocol = 'gemini' | 'responses' | 'chat'
type ImageReply = {
  candidates?: {
    content?: {
      parts?: {
        inlineData?: { data?: unknown }
        inline_data?: { data?: unknown }
      }[]
    }
  }[]
  output?: { type?: string; result?: unknown }[]
  choices?: { message?: { images?: { image_url?: { url?: unknown } }[] } }[]
}

/** 读取模型直接返回的图片数据。
 * @param reply 当前模型返回的响应。
 * @param protocol 本次使用的模型协议。
 */
function imageData(reply: ImageReply | null, protocol: ImageProtocol) {
  if (protocol === 'gemini') {
    const parts = Array.isArray(reply?.candidates)
      ? reply.candidates[0]?.content?.parts
      : undefined

    return Array.isArray(parts)
      ? parts
          .map((part) => part?.inlineData?.data ?? part?.inline_data?.data)
          .find((data) => typeof data === 'string')
      : undefined
  }

  if (protocol === 'responses') {
    return Array.isArray(reply?.output)
      ? reply.output.find((item) => item?.type === 'image_generation_call')
          ?.result
      : undefined
  }
  const images = Array.isArray(reply?.choices)
    ? reply.choices[0]?.message?.images
    : undefined
  const url = Array.isArray(images) ? images[0]?.image_url?.url : undefined

  if (typeof url !== 'string') {
    return undefined
  }
  const prefix = new RegExp('^data:image/(?:png|jpeg|webp);base64,', 'i').exec(
    url,
  )?.[0]

  return prefix ? url.slice(prefix.length) : undefined
}

/** 使用格式化时所选的接入生成图片，每次请求一张并检查总大小。
 * @param connection 已保存的接入和本次选中的模型。
 * @param prompt 本次图片生成要求。
 * @param count 需要生成的张数。
 * @param reference 从编辑器上传的可选参考图。
 * @param signal 编辑器连接关闭时终止请求。
 */
export async function generateMultimodalImages(
  connection: StoredApiConnection,
  prompt: string,
  count: number,
  reference?: ReferenceImage,
  signal?: AbortSignal,
) {
  const { baseUrl, type, model, apiKey, kind, localProtocol } = connection

  if (type === 'claude' || (kind === 'local' && localProtocol === 'messages')) {
    throw new Error(
      '当前模型接入不支持生图，请在 AI 格式化中选择支持生图的 API 模型',
    )
  }
  const endpoint = new URL(baseUrl)
  const gemini = type === 'gemini'
  const responses =
    kind === 'local'
      ? localProtocol === 'responses'
      : type === 'codex' || endpoint.hostname === 'api.x.ai'
  const protocol: ImageProtocol = gemini
    ? 'gemini'
    : responses
      ? 'responses'
      : 'chat'
  const referenceData = reference?.bytes.toString('base64')
  const referenceUrl =
    reference && `data:${reference.mime};base64,${referenceData}`

  if (
    endpoint.pathname === '/' &&
    ['api.openai.com', 'api.x.ai'].includes(endpoint.hostname)
  ) {
    endpoint.pathname = '/v1'
  }
  const path = endpoint.pathname.replace(new RegExp('/$'), '')

  endpoint.pathname =
    path +
    (gemini
      ? (new RegExp('/v1(?:beta)?$').test(path) ? '' : '/v1beta') +
        '/models/' +
        encodeURIComponent(model) +
        ':generateContent'
      : responses
        ? '/responses'
        : '/chat/completions')

  const body = JSON.stringify(
    gemini
      ? {
          contents: [
            {
              role: 'user',
              parts: [
                { text: prompt },
                ...(reference
                  ? [
                      {
                        inlineData: {
                          mimeType: reference.mime,
                          data: referenceData,
                        },
                      },
                    ]
                  : []),
              ],
            },
          ],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        }
      : responses
        ? {
            model,
            input: referenceUrl
              ? [
                  {
                    role: 'user',
                    content: [
                      { type: 'input_text', text: prompt },
                      { type: 'input_image', image_url: referenceUrl },
                    ],
                  },
                ]
              : prompt,
            tools: [{ type: 'image_generation' }],
            tool_choice: { type: 'image_generation' },
            store: false,
          }
        : {
            model,
            modalities: ['text', 'image'],
            messages: [
              {
                role: 'user',
                content: referenceUrl
                  ? [
                      { type: 'text', text: prompt },
                      { type: 'image_url', image_url: { url: referenceUrl } },
                    ]
                  : prompt,
              },
            ],
          },
  )
  const timeout = AbortSignal.timeout(30 * 60_000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  const images: Buffer[] = []
  let remaining = attachmentLimits.totalBytes

  for (let index = 0; index < count; index++) {
    requestSignal.throwIfAborted()
    const limit = Math.min(remaining, attachmentLimits.fileBytes)

    if (!limit) {
      throw new Error('生成图片总大小超过附件限制')
    }
    const response = await directApiFetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: requestSignal,
      headers: {
        'Content-Type': 'application/json',
        ...(gemini && endpoint.hostname === 'generativelanguage.googleapis.com'
          ? { 'x-goog-api-key': apiKey }
          : apiKey
            ? { Authorization: 'Bearer ' + apiKey }
            : {}),
      },
      body,
    }).catch(() => {
      signal?.throwIfAborted()

      throw new Error('无法连接所选模型的生图服务，或请求已超时')
    })

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)

      throw new Error(
        `所选模型生图失败（HTTP ${response.status}），请检查模型是否支持生图`,
      )
    }
    const encodedLimit = Math.ceil(limit / 3) * 4
    const raw = await readImageBytes(response, encodedLimit + 1024 ** 2)
    let reply: ImageReply | null

    try {
      reply = JSON.parse(raw.toString('utf8'))
    } catch {
      throw new Error('所选模型返回了无法读取的图片响应')
    }
    const encoded = imageData(reply, protocol)

    if (typeof encoded !== 'string' || !encoded.length) {
      throw new Error('所选模型没有返回图片，请确认模型支持生图')
    }

    if (
      encoded.length > encodedLimit ||
      !new RegExp('^[A-Za-z0-9+/]+={0,2}$').test(encoded)
    ) {
      throw new Error('所选模型返回的图片格式无效或超过大小限制')
    }
    const bytes = Buffer.from(encoded, 'base64')

    if (!bytes.length || bytes.length > limit) {
      throw new Error('生成图片为空或超出附件大小限制')
    }

    remaining -= bytes.length

    images.push(bytes)
  }

  return images
}
