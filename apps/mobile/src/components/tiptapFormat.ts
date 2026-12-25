import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { DOMParser, DOMSerializer, type Node } from '@tiptap/pm/model'
import DOMPurify from 'dompurify'
import { attachmentLimits } from '@coder/protocol/attachments'
import {
  richTextFormatLimit,
  richTextImageCountLimit,
  richTextImagePromptLimit,
} from '@coder/protocol/richText'
import {
  richTextImage,
  type RichTextFormatPreview,
  type RichTextGeneratedImage,
  type RichTextImage,
  type RichTextImageJob,
} from './richTextEditor'
import { transformFormatImage, type ImageTransform } from './tiptapFormatImages'

const blocks = 'p,h2,h3,ul,ol,blockquote,pre,hr,table'

/** Serialize the live document, replacing image addresses with numbered placeholders.
 * @param editor Current Tiptap editor.
 * @param sources Document-owned image previews available for editing.
 */
export function richTextFormatSource(
  editor: Editor,
  sources?: Readonly<Record<string, RichTextImage>>,
) {
  const inert = document.implementation.createHTMLDocument()
  const body = inert.body

  DOMSerializer.fromSchema(editor.schema).serializeFragment(
    editor.state.doc.content,
    { document: inert },
    body,
  )

  let selected = -1
  let position = 0

  if (sources && editor.state.selection.toJSON().type === 'node') {
    editor.state.doc.descendants((node, offset) => {
      if (
        node.type.name === 'image' &&
        offset === editor.state.selection.from
      ) {
        selected = position
      }

      if (node.type.name === 'image') {
        position++
      }
    })
  }

  body.querySelectorAll('img').forEach((image, index) => {
    const placeholder = inert.createElement('img')

    placeholder.setAttribute('data-note-image', String(index + 1))

    if (richTextImage(sources, image.getAttribute('src') || '')?.src) {
      placeholder.setAttribute('data-note-editable', '1')
    }

    if (selected === index) {
      placeholder.setAttribute('data-note-selected', '1')
    }

    image.replaceWith(placeholder)
  })

  return body.innerHTML
}

interface ImageSlot {
  placeholder: HTMLImageElement
  original?: Node
  keep: boolean
  job?: RichTextImageJob
  transform?: ImageTransform
}

interface FormatPlan {
  source: Node
  content: DocumentFragment
  slots: ImageSlot[]
  maxLength?: number
  jobs: RichTextImageJob[]
  changedImages: boolean
}

/** Validate a model response before performing any image operations.
 * @param editor Current Tiptap editor.
 * @param source The exact document submitted to the formatter.
 * @param html HTML fragment returned by the model.
 * @param maxLength Optional limit for the caller's stored body.
 * @param sources Document-owned images, supplied only when image editing is enabled.
 */
export function planRichTextFormat(
  editor: Editor,
  source: Node | undefined,
  html: string,
  maxLength?: number,
  sources?: Readonly<Record<string, RichTextImage>>,
): FormatPlan | string {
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
    ADD_URI_SAFE_ATTR: ['data-note-generate', 'data-note-split'],
    ALLOWED_ATTR: [
      'href',
      'start',
      'class',
      'data-note-image',
      'data-note-generate',
      'data-note-count',
      'data-note-replace',
      'data-note-sharpen',
      'data-note-split',
      'data-note-image-error',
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
    (!content.querySelector(blocks) && !content.querySelector('img')) ||
    (source.textContent.trim() && !content.textContent?.trim())
  ) {
    return 'AI 未返回完整的富文本正文，请重试'
  }

  const images: Node[] = []
  const placeholders = Array.from(content.querySelectorAll('img'))
  const used = new Set<number>()
  const slots: ImageSlot[] = []
  const jobs: RichTextImageJob[] = []
  let imageCount = 0
  let changedImages = false

  source.descendants((node) => {
    if (node.type.name === 'image') {
      images.push(node)
    }
  })

  for (const placeholder of placeholders) {
    const id = placeholder.getAttribute('data-note-image')
    const index = Number(id) - 1
    const original = images[index]
    const prompt = placeholder.getAttribute('data-note-generate')
    const count = placeholder.getAttribute('data-note-count')
    const replace = placeholder.getAttribute('data-note-replace')
    const sharpen = placeholder.getAttribute('data-note-sharpen')
    const split = placeholder.getAttribute('data-note-split')

    if (
      id !== null &&
      (!original || String(index + 1) !== id || used.has(index))
    ) {
      return 'AI 未完整保留正文图片，请重试'
    }

    if (id !== null) {
      used.add(index)
    }

    if (placeholder.hasAttribute('data-note-image-error')) {
      return '请用图片编号或选中图片明确修改目标，并确认原图已加载'
    }
    const hasOperation = [prompt, count, replace, sharpen, split].some(
      (value) => value !== null,
    )
    const sourceId = original?.attrs.src as string | undefined
    const src = sourceId && richTextImage(sources, sourceId)?.src
    const slot: ImageSlot = { placeholder, original, keep: Boolean(original) }

    if ((hasOperation && !sources) || (hasOperation && original && !src)) {
      return '当前图片尚未加载或不支持编辑，请先把图片添加到正文'
    }

    if (prompt !== null) {
      const requested = Number(count)

      if (
        !prompt.trim() ||
        prompt.length > richTextImagePromptLimit ||
        !Number.isInteger(requested) ||
        requested < 1 ||
        requested > richTextImageCountLimit ||
        sharpen !== null ||
        split !== null ||
        (replace !== null && (replace !== '1' || !original))
      ) {
        return 'AI 返回的生图要求无效，请重试'
      }

      slot.job = {
        index: slots.length,
        source: sourceId,
        prompt,
        count: requested,
      }

      slot.keep = Boolean(original) && replace !== '1'

      jobs.push(slot.job)
    } else if (hasOperation) {
      const parts =
        split === null
          ? null
          : new RegExp('^(rows|columns):([2-8])$').exec(split)

      if (
        !src ||
        count !== null ||
        replace !== null ||
        (sharpen !== null && sharpen !== '1') ||
        (split !== null && !parts)
      ) {
        return 'AI 返回的图片裁切或锐化要求无效，请重试'
      }

      slot.transform = {
        src,
        sharpen: sharpen === '1',
        direction: parts?.[1] === 'columns' ? 'columns' : 'rows',
        count: parts ? Number(parts[2]) : 1,
      }

      slot.keep = false
    } else if (!original) {
      return 'AI 未完整保留正文图片，请重试'
    }

    imageCount +=
      Number(slot.keep) + (slot.job?.count ?? slot.transform?.count ?? 0)

    changedImages ||= Boolean(slot.job || slot.transform)

    slots.push(slot)
  }

  if (used.size !== images.length) {
    return 'AI 未完整保留正文图片，请重试'
  }

  if (changedImages && imageCount > richTextImageCountLimit) {
    return '每份正文最多保存 8 张图片，请减少生成或裁切的张数'
  }

  return { source, content, slots, maxLength, jobs, changedImages }
}

/** 将已校验的正文和本地生成结果装入一个可预览的文档。
 * @param editor 当前编辑器。
 * @param plan 已核对的正文和操作。
 * @param generated 外部图片服务返回的图片，按占位符顺序编号。
 */
export async function buildRichTextPreview(
  editor: Editor,
  plan: FormatPlan,
  generated: Record<number, RichTextGeneratedImage[]>,
) {
  const images: RichTextFormatPreview['images'] = {}
  const nonce = Date.now() + '-' + Math.random().toString(36).slice(2)
  const replacements: Node[][] = []
  let total = 0

  for (const [index, slot] of plan.slots.entries()) {
    const files = slot.transform
      ? await transformFormatImage(slot.transform)
      : slot.job
        ? generated[index]
        : []

    if (
      !files ||
      files.length !== (slot.transform?.count ?? slot.job?.count ?? 0)
    ) {
      throw new Error('图片处理结果张数不完整，请重试')
    }
    const nodes: Node[] = []

    for (const file of files) {
      total += file.size

      if (total > attachmentLimits.totalBytes) {
        throw new Error('处理后的图片总大小超过 50 MB')
      }
      const src = file.savedId
        ? './' + file.savedId
        : 'note-draft:format-' + nonce + '-' + (Object.keys(images).length + 1)

      images[src] = file

      nodes.push(editor.schema.nodes.image.create({ src, alt: '截图' }))
    }

    replacements.push(nodes)
  }

  const doc = renderRichTextPlan(editor, plan, replacements)
  const markdown = editor.markdown?.serialize(doc.toJSON()) ?? ''

  return { doc, preview: { markdown, images } }
}

/** 恢复原图或插入生成图片，并验证编辑器确实保留了全部内容。
 * @param editor 当前编辑器。
 * @param plan 已核对的正文和操作。
 * @param replacements 各位置的新图片节点。
 */
export function renderRichTextPlan(
  editor: Editor,
  plan: FormatPlan,
  replacements: Node[][] = [],
) {
  if (!editor.isEditable || plan.source !== editor.state.doc) {
    throw new Error('正文已更改，请重新进行 AI 格式化')
  }
  const serializer = DOMSerializer.fromSchema(editor.schema)
  let expectedImages = 0

  for (const [index, slot] of plan.slots.entries()) {
    const { ownerDocument } = slot.placeholder
    const nodes = [
      ...(slot.keep && slot.original ? [slot.original] : []),
      ...(replacements[index] ?? []),
    ]
    const fragment = ownerDocument.createDocumentFragment()

    for (const [position, node] of nodes.entries()) {
      if (position > 0) {
        fragment.append(ownerDocument.createElement('br'))
      }

      fragment.append(
        serializer.serializeNode(node, { document: ownerDocument }),
      )
    }

    expectedImages += nodes.length

    slot.placeholder.replaceWith(fragment)
  }

  const updated = DOMParser.fromSchema(editor.schema).parse(plan.content)
  let imageCount = 0

  updated.descendants((node) => {
    if (node.type.name === 'image') {
      imageCount++
    }
  })

  if (
    imageCount !== expectedImages ||
    (!updated.textContent.trim() &&
      (!imageCount || plan.source.textContent.trim()))
  ) {
    throw new Error('AI 未返回完整的富文本正文，请重试')
  }

  const saved = editor.markdown?.serialize(updated.toJSON())

  if (
    plan.maxLength !== undefined &&
    plan.maxLength > 0 &&
    (saved?.trim().length ?? 0) > plan.maxLength
  ) {
    throw new Error(`排版后正文超过 ${plan.maxLength} 字符，请缩短正文后重试`)
  }

  return updated
}

/** 在一个可撤销的事务中应用确认后的完整正文。
 * @param editor 当前编辑器。
 * @param updated 已验证的格式化文档。
 * @param emitUpdate 是否直接发出正文更新事件。
 */
export function commitRichTextFormat(
  editor: Editor,
  updated: Node,
  emitUpdate = true,
) {
  editor
    .chain()
    .setContent(updated, { emitUpdate })
    .command(({ tr }) => {
      closeHistory(tr)

      return true
    })
    .run()
}
