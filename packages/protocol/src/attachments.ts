import type { RemoteAttachment } from './remote'

export const attachmentLimits = {
  count: 8,
  fileBytes: 20 * 1024 * 1024,
  totalBytes: 50 * 1024 * 1024,
  chunkBytes: 64 * 1024,
}
export const attachmentMarker = '\n<coder_attachments>\n'
// Retain the upload scope used by previous versions of the note editor.
export const knowledgeNoteAttachmentScope = 'knowledge-question'
export const assistantAttachmentScope = 'assistant'

/** 从历史用户消息分离附件元数据和正文。
 * @param text Codex 保存的原始用户文本。
 */
export function splitAttachmentText(text: string): {
  text: string
  attachments: RemoteAttachment[]
} {
  const index = text.lastIndexOf(attachmentMarker)

  if (index < 0 || !text.endsWith('\n</coder_attachments>')) {
    return { text, attachments: [] }
  }

  try {
    const data: unknown = JSON.parse(
      text.slice(
        index + attachmentMarker.length,
        -'\n</coder_attachments>'.length,
      ),
    )

    if (!Array.isArray(data) || data.length > attachmentLimits.count) {
      return { text, attachments: [] }
    }
    const attachments = data
      .filter((item): item is RemoteAttachment =>
        Boolean(
          item &&
          new RegExp('^[a-f0-9-]{36}$').test(item.id) &&
          typeof item.name === 'string' &&
          typeof item.mime === 'string' &&
          Number.isFinite(item.size) &&
          ['image', 'file'].includes(item.kind),
        ),
      )
      .map(({ id, name, size, mime, kind }) => ({ id, name, size, mime, kind }))

    return { text: text.slice(0, index), attachments }
  } catch {
    return { text, attachments: [] }
  }
}
