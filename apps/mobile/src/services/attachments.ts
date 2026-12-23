import { attachmentLimits } from '@coder/protocol/attachments'
import type { RemoteAttachment } from '../types/protocol'
import { transport } from './transport'

/** 上传 Base64 数据，每块保持在中转消息上限内。
 * @param projectId 已选择项目。
 * @param file 附件元数据。
 * @param base64 附件编码。
 * @param cancelled 用户是否已移除该附件。
 * @param progress 百分比变化回调。
 */
export async function uploadAttachment(
  projectId: string,
  file: { name: string; size: number; mime: string },
  base64: string,
  cancelled: () => boolean,
  progress: (value: number) => void,
): Promise<RemoteAttachment> {
  const blockBytes = Math.floor(attachmentLimits.chunkBytes / 3) * 3
  const blockLength = (blockBytes / 3) * 4
  const { id } = await transport.request<{ id: string }>('attachment.begin', {
    projectId,
    name: file.name,
    size: file.size,
    mime: file.mime,
  })

  try {
    let offset = 0

    for (let start = 0; start < base64.length; start += blockLength) {
      if (cancelled()) {
        throw new Error('附件上传已取消')
      }
      const reply = await transport.request<{ offset: number }>(
        'attachment.chunk',
        {
          projectId,
          id,
          offset,
          data: base64.slice(start, start + blockLength),
        },
      )

      offset = reply.offset

      progress(Math.min(99, Math.round((offset / file.size) * 100)))
    }

    if (cancelled()) {
      throw new Error('附件上传已取消')
    }
    const result = await transport.request<RemoteAttachment>(
      'attachment.finish',
      { projectId, id },
    )

    progress(100)

    return result
  } catch (error) {
    void transport
      .request('attachment.cancel', { projectId, id })
      .catch(() => {})

    throw error
  }
}

/** 按块读取历史图片为 Data URL，用于附件缩略图和大图预览。
 * @param projectId 附件所属项目。
 * @param file 服务器返回的附件元数据。
 */
export async function readAttachmentImage(
  projectId: string,
  file: RemoteAttachment,
): Promise<string> {
  if (file.unavailableReason) {
    throw new Error(file.unavailableReason)
  }

  if (
    file.kind !== 'image' ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.size > attachmentLimits.fileBytes ||
    !new RegExp('^image\\/(png|jpeg|webp|gif)$').test(file.mime)
  ) {
    throw new Error('此附件不是可预览图片')
  }
  const data = await readAttachmentBase64(projectId, file)

  return `data:${file.mime};base64,${data}`
}

/** 按块读取原文件，校验字节偏移及 Base64 完整性。
 * @param projectId 文件所属项目。
 * @param file 电脑返回的附件元数据。
 */
export async function readAttachmentBase64(
  projectId: string,
  file: RemoteAttachment,
): Promise<string> {
  return readResourceBase64(file, (offset) =>
    transport.request('attachment.read', { projectId, id: file.id, offset }),
  )
}

/** Assemble verified file chunks from a scoped resource reader.
 * @param file Resource metadata with the expected byte length.
 * @param read Read the next chunk through the resource's owning service.
 */
export async function readResourceBase64(
  file: Pick<RemoteAttachment, 'size' | 'unavailableReason'>,
  read: (offset: number) => Promise<{ data: string; offset: number }>,
): Promise<string> {
  if (file.unavailableReason) {
    throw new Error(file.unavailableReason)
  }

  if (
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.size > attachmentLimits.fileBytes
  ) {
    throw new Error('文件为空或超过 20 MB')
  }
  let offset = 0
  const parts: string[] = []

  while (offset < file.size) {
    const result = await read(offset)

    if (
      !Number.isSafeInteger(result.offset) ||
      result.offset <= offset ||
      result.offset > file.size ||
      typeof result.data !== 'string' ||
      !result.data ||
      !new RegExp('^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$').test(
        result.data,
      ) ||
      result.data.length > Math.ceil(attachmentLimits.chunkBytes / 3) * 4
    ) {
      throw new Error('图片读取未完成')
    }
    const padding = result.data.endsWith('==')
      ? 2
      : result.data.endsWith('=')
        ? 1
        : 0

    if (
      (result.data.length / 4) * 3 - padding !== result.offset - offset ||
      (result.offset < file.size && padding > 0)
    ) {
      throw new Error('文件内容与字节数不匹配')
    }

    // 电脑以三字节对齐分块，只有最后一块包含 Base64 填充。
    parts.push(result.data)

    offset = result.offset
  }

  return parts.join('')
}
