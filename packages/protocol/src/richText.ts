export const richTextFormatLimit = 64_000
export const richTextFormatRequirementsLimit = 300
export const richTextModelsAction = 'editor.models'
export const richTextFormatAction = 'editor.format'
export const richTextImageEditAction = 'editor.imageEdit'
export const richTextImageCountLimit = 8
export const richTextImagePromptLimit = 1000

export interface RichTextImageTarget {
  kind: 'note' | 'source'
  id: string
}

/** 校验生图任务所绑定的笔记或资料标识。
 * @param target 来自请求的目标。
 */
export function isRichTextImageTarget(
  target: unknown,
): target is RichTextImageTarget {
  if (!target || typeof target !== 'object') {
    return false
  }

  const { kind, id } = target as Partial<RichTextImageTarget>

  return (
    (kind === 'note' || kind === 'source') &&
    typeof id === 'string' && id.length > 0 && id.length <= 200
  )
}

export interface RichTextImageTaskResult {
  kind: 'richText.images'
  images: Record<number, import('./personalKnowledge').KnowledgeNoteImage[]>
}
