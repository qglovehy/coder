import MarkdownIt from 'markdown-it'
import {
  conversationAnswer,
  conversationMixedFence,
  mixedAnswerVersion,
  type MixedAnswer,
  type MixedAnswerBlock,
} from '@coder/mixed-answer/source'

const markdown = new MarkdownIt()
const listMarker = new RegExp('^ {0,3}(?:[-+*]|\\d{1,9}[.)])(?= |$)')
const leadingSpaces = new RegExp('^ +')
const lineBreak = new RegExp('\\r\\n|\\n|\\r')

/** Remove the outer marker and indentation while keeping each item's Markdown.
 * @param lines Complete lines belonging to a list item.
 */
function listItem(lines: string[]) {
  const first = lines[0] ?? ''
  const marker = listMarker.exec(first)?.[0]

  if (!marker) {
    return
  }
  const rest = first.slice(marker.length)
  const spaces = leadingSpaces.exec(rest)?.[0].length ?? 0
  const padding = spaces > 4 ? 1 : spaces
  const indent = marker.length + (padding || 1)
  const leadingTab = new RegExp('^ {0,' + indent + '}\\t')

  if (
    leadingTab.test(rest) ||
    lines.slice(1).some((line) => leadingTab.test(line))
  ) {
    return
  }
  const continuation = new RegExp('^ {1,' + indent + '}')

  return [
    rest.slice(padding),
    ...lines.slice(1).map((line) => line.replace(continuation, '')),
  ].join('\n')
}

/** Build the reading view from prose, Markdown lists and explicit mixed blocks.
 * @param source Document Markdown, including any literal code examples.
 * @param imageIds Image references belonging to this document.
 */
export function richTextPresentation(
  source: string,
  imageIds: readonly string[] = [],
): MixedAnswer {
  const environment: {
    references?: Record<string, { title: string; href: string }>
  } = {}
  const tokens = markdown
    .parse(source, environment)
    .filter(
      ({ level, type }) =>
        level === 0 || (level === 1 && type === 'list_item_open'),
    )
  const lines = source.split(lineBreak)
  const definitions = Object.entries(environment.references ?? {}).map(
    ([label, { title, href }]) => {
      const escapedTitle = title.replace(new RegExp('["\\\\]', 'g'), '\\$&')

      return '[' + label + ']: <' + href + '> "' + escapedTitle + '"'
    },
  )
  const references = definitions.length ? '\n\n' + definitions.join('\n') : ''
  const assets = imageIds.map((id) => ({ id, kind: 'image' }))
  const blocks: MixedAnswerBlock[] = []
  const answer = {
    version: mixedAnswerVersion,
    lead: null,
    sections: [{ heading: null, blocks }],
  }

  /** Add a range of ordinary Markdown without changing its contents.
   * @param text Source between successfully decoded mixed blocks.
   */
  function addMarkdown(text: string) {
    if (text.trim()) {
      blocks.push({ type: 'markdown', text: text + references, citations: [] })
    }
  }

  let start = 0

  for (const [index, token] of tokens.entries()) {
    if (!token.map || token.level !== 0) {
      continue
    }
    const [from, to] = token.map
    const ordered = token.type === 'ordered_list_open'

    if (ordered || token.type === 'bullet_list_open') {
      const items = []

      for (
        let position = index + 1;
        tokens[position]?.type === 'list_item_open';
        position++
      ) {
        const range = tokens[position].map

        if (range) {
          items.push(listItem(lines.slice(range[0], range[1])))
        }
      }

      if (!items.length || !items.every((item) => item !== undefined)) {
        continue
      }

      addMarkdown(lines.slice(start, from).join('\n'))

      const content = items.map((item) => item + references)

      blocks.push(
        ordered
          ? {
              type: 'steps',
              items: content,
              start: Number(token.attrGet('start') ?? 1),
              citations: [],
            }
          : { type: 'list', items: content, citations: [] },
      )

      start = to
    } else if (
      token.type === 'fence' &&
      token.info.trim() === conversationMixedFence &&
      to - from >= 3 &&
      lines[to - 1].trim().startsWith(token.markup)
    ) {
      const presentation = conversationAnswer(
        '```' + conversationMixedFence + '\n' + token.content + '```',
        assets,
      ).presentation

      if (presentation) {
        addMarkdown(lines.slice(start, from).join('\n'))

        blocks.push(
          ...presentation.sections.flatMap((section) => section.blocks),
        )

        start = to
      }
    }
  }

  if (start) {
    addMarkdown(lines.slice(start).join('\n'))
  } else if (source.trim()) {
    blocks.push({ type: 'markdown', text: source, citations: [] })
  }

  return answer
}
