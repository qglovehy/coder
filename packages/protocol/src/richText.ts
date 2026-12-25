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

export interface RichTextImageTaskResult {
  kind: 'richText.images'
  images: Record<number, import('./personalKnowledge').KnowledgeNoteImage[]>
}
