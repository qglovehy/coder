import MarkdownIt from 'markdown-it'
import {
  mixedAnswerReferences,
  type MixedAnswer,
  type MixedAnswerBlock,
  type MixedResourceItem,
} from '@coder/protocol/mixedAnswer'
import { mixedBlockMarkdown } from '@coder/protocol/mixedAnswerMarkdown'
import { httpResource } from './resourceTarget'

const markdown = new MarkdownIt()
const sourceNumber = new RegExp('^\\[(\\d{1,4})\\][ \\t]+')
const citationLine = new RegExp('^(?:\\[\\d{1,4}\\][ \\t]*)+$')

/** Read a numbered web link occupying a complete source-list line.
 * @param line Markdown line from a top-level paragraph.
 */
function sourceItem(line: string): MixedResourceItem | undefined {
  const number = sourceNumber.exec(line)

  if (!number) {
    return
  }
  const links = markdown.parseInline(line.slice(number[0].length), {})[0]
    .children
  const opening = links?.[0]
  const url = opening?.attrGet('href')
  const closing = links?.findIndex(({ type }) => type === 'link_close')

  if (
    !url ||
    !links ||
    opening?.type !== 'link_open' ||
    closing !== links.length - 1
  ) {
    return
  }

  try {
    httpResource(url)
  } catch {
    return
  }
  const label = links
    .slice(1, -1)
    .map(({ content }) => content)
    .join('')
    .trim()

  if (label) {
    return { title: `[${number[1]}] ${label}`, url }
  }
}

/** Split standalone source paragraphs out of Markdown while leaving code and lists intact.
 * @param block Original Markdown block from the completed answer.
 */
function sourceBlocks(block: Extract<MixedAnswerBlock, { type: 'markdown' }>) {
  const environment: { references?: unknown } = {}
  const tokens = markdown.parse(block.text, environment)

  if (environment.references) {
    return [block]
  }
  const lines = block.text.split(new RegExp('\\r\\n|\\n|\\r'))
  const result: MixedAnswerBlock[] = []
  let start = 0

  for (const token of tokens) {
    if (token.type !== 'inline' || token.level !== 1 || !token.map) {
      continue
    }
    const [from, to] = token.map
    const paragraph = lines.slice(from, to).map((line) => line.trim())
    const citations = paragraph.filter((line) => citationLine.test(line))
    const links = paragraph
      .filter((line) => !citationLine.test(line))
      .map(sourceItem)

    if (!paragraph.length || links.some((link) => !link)) {
      continue
    }
    const before = lines.slice(start, from).join('\n')

    if (before.trim()) {
      result.push({ ...block, text: before, citations: [] })
    }

    if (citations.length) {
      const numbers = new Set(
        Array.from(
          citations.join(' ').matchAll(new RegExp('\\[(\\d{1,4})\\]', 'g')),
          ([, number]) => Number(number),
        ),
      )

      result.push({ type: 'citation', citations: [...numbers] })
    }

    if (links.length) {
      const items = links.filter((link) => link !== undefined)
      const previous = result[result.length - 1]

      if (previous?.type === 'resources') {
        previous.items.push(...items)
      } else {
        result.push({ type: 'resources', items, citations: [] })
      }
    }

    start = to
  }

  if (!start) {
    return [block]
  }
  const after = lines.slice(start).join('\n')

  if (after.trim()) {
    result.push({ ...block, text: after, citations: [] })
  }

  const inline = new Set(mixedAnswerReferences(block.text, () => true).numbers)
  const remaining = block.citations.filter((number) => !inline.has(number))

  if (remaining.length) {
    result.push({ type: 'citation', citations: remaining })
  }

  return result
}

/** Display old Markdown source lists through the same component as model-authored resources.
 * @param answer Validated mixed answer shown to the user.
 */
export function mixedAnswerForDisplay(answer: MixedAnswer) {
  const sections = answer.sections.map((section) => ({
    ...section,
    blocks: section.blocks.flatMap((block) =>
      block.type === 'markdown' ? sourceBlocks(block) : [block],
    ),
  }))
  const displayedCitations = new Set<number>()

  for (const { blocks } of sections) {
    for (const block of blocks) {
      if (block.type === 'resources') {
        for (const { title, url } of block.items) {
          const match = url && sourceNumber.exec(title)

          if (match) {
            displayedCitations.add(Number(match[1]))
          }
        }
      }
    }
  }

  for (const section of sections) {
    section.blocks = section.blocks.flatMap((block) => {
      if (!block.citations.length) {
        return [block]
      }

      if (block.type === 'citation') {
        const citations = block.citations.filter((number) => {
          if (displayedCitations.has(number)) {
            return false
          }

          displayedCitations.add(number)

          return true
        })

        return citations.length ? [{ ...block, citations }] : []
      }
      const inline = new Set(
        mixedAnswerReferences(mixedBlockMarkdown(block), () => true).numbers,
      )

      return [
        {
          ...block,
          citations: block.citations.filter((number) => !inline.has(number)),
        },
      ]
    })
  }

  return { ...answer, sections }
}
