import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { DOMParser, DOMSerializer, type Node } from '@tiptap/pm/model'
import DOMPurify from 'dompurify'
import { richTextFormatLimit } from '@coder/protocol/richText'

const blocks = 'p,h2,h3,ul,ol,blockquote,pre,hr,table'

/** Serialize the live document, replacing image addresses with numbered placeholders.
 * @param editor Current Tiptap editor.
 */
export function richTextFormatSource(editor: Editor) {
  const inert = document.implementation.createHTMLDocument()
  const body = inert.body

  DOMSerializer.fromSchema(editor.schema).serializeFragment(
    editor.state.doc.content,
    { document: inert },
    body,
  )

  body.querySelectorAll('img').forEach((image, index) => {
    const placeholder = inert.createElement('img')

    placeholder.setAttribute('data-note-image', String(index + 1))

    image.replaceWith(placeholder)
  })

  return body.innerHTML
}

/** Validate a model response and replace the document in one undoable transaction.
 * @param editor Current Tiptap editor.
 * @param source The exact document submitted to the formatter.
 * @param html HTML fragment returned by the model.
 * @param maxLength Optional limit for the caller's stored body.
 */
export function applyRichTextFormat(
  editor: Editor,
  source: Node | undefined,
  html: string,
  maxLength?: number,
) {
  if (!editor.isEditable || source !== editor.state.doc) {
    return '正文已更改，请重新进行 AI 格式化'
  }

  if (!html || html.length > richTextFormatLimit) {
    return 'AI 排版结果无效，请重试'
  }

  const content = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      ...blocks.split(','),
      'li',
      'strong',
      'b',
      'em',
      'i',
      'u',
      's',
      'del',
      'code',
      'a',
      'br',
      'thead',
      'tbody',
      'tr',
      'th',
      'td',
      'span',
      'mark',
      'img',
      'div',
    ],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_ATTR: [
      'href',
      'start',
      'class',
      'data-note-image',
      'data-text-color',
      'data-background-color',
      'data-type',
      'data-checked',
      'align',
    ],
  })

  if (!content) {
    return 'AI 未返回完整的富文本正文，请重试'
  }

  const outsideBody = Array.from(content.childNodes).some(
    (node) => node.nodeType === 3 && !!node.textContent?.trim(),
  )

  if (
    outsideBody ||
    !content.querySelector(blocks) ||
    !content.textContent?.trim()
  ) {
    return 'AI 未返回完整的富文本正文，请重试'
  }

  const images: Node[] = []
  const placeholders = Array.from(content.querySelectorAll('img'))
  const serializer = DOMSerializer.fromSchema(editor.schema)
  const used = new Set<number>()

  source.descendants((node) => {
    if (node.type.name === 'image') {
      images.push(node)
    }
  })

  for (const placeholder of placeholders) {
    const index = Number(placeholder.getAttribute('data-note-image')) - 1
    const image = images[index]

    if (!image || used.has(index)) {
      return 'AI 未完整保留正文图片，请重试'
    }

    used.add(index)

    placeholder.replaceWith(
      serializer.serializeNode(image, {
        document: placeholder.ownerDocument,
      }),
    )
  }

  if (used.size !== images.length) {
    return 'AI 未完整保留正文图片，请重试'
  }

  const updated = DOMParser.fromSchema(editor.schema).parse(content)
  let imageCount = 0

  updated.descendants((node) => {
    if (node.type.name === 'image') {
      imageCount++
    }
  })

  if (imageCount !== images.length || !updated.textContent.trim()) {
    return 'AI 未返回完整的富文本正文，请重试'
  }

  const saved = editor.markdown?.serialize(updated.toJSON())

  if (
    maxLength !== undefined &&
    maxLength > 0 &&
    (saved?.trim().length ?? 0) > maxLength
  ) {
    return `排版后正文超过 ${maxLength} 字符，请缩短正文后重试`
  }

  editor
    .chain()
    .setContent(updated)
    .command(({ tr }) => {
      closeHistory(tr)

      return true
    })
    .run()

  return ''
}
