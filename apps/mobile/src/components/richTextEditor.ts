export interface RichTextImage {
  src: string
  label: string
}

export interface RichTextGeneratedImage {
  name: string
  mime: string
  data: string
  size: number
  savedId?: string
}

export interface RichTextImageJob {
  source?: string
  index: number
  prompt: string
  count: number
}

export interface RichTextFormatPreview {
  markdown: string
  images: Record<string, RichTextGeneratedImage>
}

export interface RichTextImageStorage {
  target?: () =>
    import('@coder/protocol/richText').RichTextImageTarget | undefined
  lookup: (source: string) =>
    | (Omit<RichTextGeneratedImage, 'data'> & {
        read: () => Promise<string>
      })
    | undefined
  stage: (preview: RichTextFormatPreview) => () => void
}

const widthTitle = new RegExp('(?:^| )\\[width=(\\d{1,4})\\]$')

/** Validate the width stored in an editor image node.
 * @param value Image width in pixels.
 */
export function richTextImageWidth(value: unknown) {
  const width = Number(value)

  return Number.isInteger(width) && width >= 32 && width <= 4096 ? width : null
}

/** Read the editor's width metadata without including it in the displayed title.
 * @param title Markdown image title.
 */
export function richTextImageTitle(title: string) {
  const size = widthTitle.exec(title)

  return {
    title: size ? title.slice(0, size.index) : title,
    width: richTextImageWidth(size?.[1]),
  }
}

/** Resolve a reference only against this document's registered images.
 * @param images The document-owned images.
 * @param id Markdown image reference.
 */
export function richTextImage(
  images: Readonly<Record<string, RichTextImage>> | undefined,
  id: string,
) {
  return images && Object.prototype.hasOwnProperty.call(images, id)
    ? images[id]
    : undefined
}

export type RichTextAction =
  | 'paragraph'
  | 'heading2'
  | 'heading3'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'textColor'
  | 'backgroundColor'
  | 'bulletList'
  | 'orderedList'
  | 'blockquote'
  | 'code'
  | 'codeBlock'
  | 'horizontalRule'
  | 'link'
  | 'unlink'
  | 'image'
  | 'deleteSelection'
  | 'table'
  | 'addRow'
  | 'addColumn'
  | 'deleteRow'
  | 'deleteColumn'
  | 'deleteTable'
  | 'undo'
  | 'redo'

export interface RichTextCommand {
  action:
    | RichTextAction
    | 'formatSource'
    | 'applyFormat'
    | 'previewFormat'
    | 'confirmFormat'
    | 'discardFormat'
  value?: string | string[] | Record<number, RichTextGeneratedImage[]>
  sequence: number
}

export type RichTextFormatEvent =
  | { source: string; imageEditing?: boolean }
  | { jobs: RichTextImageJob[] }
  | { preview: RichTextFormatPreview }
  | { error: string }

export interface RichTextState {
  active: RichTextAction[]
  link: string
  table: boolean
  image: boolean
  undo: boolean
  redo: boolean
  hasText: boolean
  textColor?: string
  backgroundColor?: string
}

export interface RichTextOptions {
  initialMarkdown: string
  label: string
  placeholder: string
  readonly: boolean
  disabled: boolean
  images: Record<string, RichTextImage>
  imagePaste: boolean
  formatImages?: boolean
  maxlength?: number
  saveShortcut?: boolean
  saveDisabled?: boolean
}
