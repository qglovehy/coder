export interface RichTextImage {
  src: string
  label: string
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
  action: RichTextAction | 'formatSource' | 'applyFormat'
  value?: string | string[]
  sequence: number
}

export type RichTextFormatEvent = { source: string } | { error: string }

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
  maxlength?: number
  saveShortcut?: boolean
  saveDisabled?: boolean
}
