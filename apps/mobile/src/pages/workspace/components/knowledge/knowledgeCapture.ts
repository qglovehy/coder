import type { PickedAttachment } from '@/services/attachmentPicker'
import MarkdownIt from 'markdown-it'
import {
  knowledgeSourceCategory,
  knowledgeSourceCategoryLabel,
  knowledgeSourceTypes,
  knowledgePersonaSourceTypes,
  type KnowledgeSourceType,
} from '@coder/protocol/personalKnowledge'

export interface KnowledgeCapture {
  title: string
  type: KnowledgeSourceType
  date: string
  daily: boolean
  text: string
  format?: 'markdown'
  selfSpeaker?: string
  url?: string
  file?: PickedAttachment
  uploadOriginals?: () => Promise<{ id: string }[]>
  removeOriginalAttachmentIds?: string[]
  images?: {
    keepImages: string[]
    knownImages?: string[]
    upload: () => Promise<{ id: string }[]>
  }
}

const growthTypes = new Set(['experience', 'video', 'film'])
const personaTypes = new Set(Object.keys(knowledgePersonaSourceTypes))
const markdown = new MarkdownIt({ html: true })

/** 返回本地日历日期，供新资料、心得和自评表单复用。
 * @param now 当前本地时间。
 */
export function knowledgeCaptureDate(now = new Date()) {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10)
}

/** Offer categories understood by the connected agent.
 * @param growth Whether the agent supports growth records.
 * @param persona Whether the agent supports decision guide categories.
 */
export function sourceTypeOptions(growth = false, persona = false) {
  return (Object.keys(knowledgeSourceTypes) as KnowledgeSourceType[])
    .filter(
      (value) =>
        knowledgeSourceCategory(value) === value &&
        (persona || !personaTypes.has(value)) &&
        (growth || !growthTypes.has(value)),
    )
    .map((value) => ({ value, label: knowledgeSourceCategoryLabel(value) }))
}

/** Parse a pasted bookmark locally, including a title in shared text.
 * @param value Link or share text entered by the user.
 */
export function parseBookmark(value: string) {
  const shared = value.trim()
  const match = shared.match(
    new RegExp('^(?:【([^】]+)】[^\\n]*?\\s*)?(https?:\\/\\/[^\\s]+)$', 'i'),
  )
  const link = match?.[2] || shared

  return { link, title: match?.[1] }
}

/** Split pasted material into a source link and the user's accompanying notes.
 * @param value Material entered into the single import field.
 */
export function splitCaptureContent(value: string) {
  const text = value.trim()
  const shared = parseBookmark(text)

  if (new RegExp('^https?:\\/\\/[^\\s]+$', 'i').test(shared.link)) {
    return { ...shared, text: '' }
  }
  const lines = text.split(new RegExp('\\r?\\n'))
  const index = lines.findIndex((line) =>
    new RegExp('^https?:\\/\\/[^\\s]+$', 'i').test(line.trim()),
  )

  if (index < 0) {
    return { link: '', title: undefined, text }
  }
  const [link] = lines.splice(index, 1)

  return { ...parseBookmark(link), text: lines.join('\n').trim() }
}

/** Recognize raw URLs and links whose visible text is the same URL.
 * @param line One line from a top-level Markdown paragraph.
 */
function captureLinkText(line: string) {
  const parts = markdown.parseInline(line.trim(), {})[0].children ?? []
  const [open, label, close] = parts.slice(-3)

  if (
    open?.type === 'link_open' &&
    label?.type === 'text' &&
    close?.type === 'link_close' &&
    markdown.normalizeLink(label.content) === open.attrGet('href') &&
    parts.slice(0, -3).every(({ type }) => type === 'text')
  ) {
    return parts.map(({ content }) => content).join('')
  }

  return line.trim()
}

/** Separate a pasted source URL while keeping the remaining Markdown intact.
 * @param value Markdown serialized by the shared editor.
 */
export function splitRichCaptureContent(value: string) {
  const text = value.trim()
  const lines = text.split(new RegExp('\\r?\\n'))
  const candidates = markdown
    .parse(text, {})
    .flatMap(({ type, level, map }) => {
      if (type !== 'paragraph_open' || level !== 0 || !map) {
        return []
      }
      const [start, end] = map

      return lines.slice(start, end).map((line, offset) => ({
        index: start + offset,
        value: captureLinkText(line),
      }))
    })
  const share = parseBookmark(candidates.map(({ value }) => value).join('\n'))

  if (
    candidates.length === lines.filter((line) => line.trim()).length &&
    new RegExp('^https?:\\/\\/[^\\s]+$', 'i').test(share.link)
  ) {
    return { ...share, text: '' }
  }
  const link = candidates.find(({ value }) =>
    new RegExp('^https?:\\/\\/[^\\s]+$', 'i').test(value),
  )

  if (!link) {
    return { link: '', title: undefined, text }
  }

  lines.splice(link.index, 1)

  return { ...parseBookmark(link.value), text: lines.join('\n').trim() }
}

/** Get the first visible line for a suggested title.
 * @param text Saved or draft Markdown.
 */
export function richCaptureTitle(text: string) {
  const line = markdown
    .parse(text, {})
    .find(
      ({ type }) =>
        type === 'inline' || type === 'fence' || type === 'code_block',
    )
  const visible = line?.children
    ?.filter(({ type }) => type !== 'html_inline')
    .map(({ type, content }) => (type.endsWith('break') ? '\n' : content))
    .join('')

  return (visible || line?.content || text)
    .split(new RegExp('\\r?\\n'), 1)[0]
    .trim()
}

/** Identify a separate first line used as the title of an imported work.
 * @param text Draft body, after a possible source URL has been removed.
 */
export function richCaptureMediaTitleLine(text: string) {
  const firstLine = text.split(new RegExp('\\r?\\n'), 1)[0]
  const inline = markdown.parseInline(firstLine, {})[0].children

  return markdown.parse(text, {})[0]?.type === 'paragraph_open' &&
    inline?.every(({ type }) => type === 'text')
    ? firstLine
    : ''
}
