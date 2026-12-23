import {
  mixedAnswerReferences,
  mixedAnswerVersion,
  validateMixedAnswer,
  type MixedAnswer,
  type MixedAnswerBlock,
} from './mixedAnswer.js'
import { mixedAnswerMarkdown } from './mixedAnswerMarkdown.js'
export interface MixedAttachment {
  id: string
  kind: string
  sourceId?: string
  unavailableReason?: string
  name?: string
  mime?: string
  size?: number
}

export const conversationMixedFence = 'coder-mixed-v1'
const mixedStart = new RegExp('^ {0,3}```coder-mixed-v1[ \\t]*$', 'i')
const inlineMixedStart = new RegExp(
  '^( {0,3}[^ \\t>`~][^`]*)```coder-mixed-v1[ \\t]*$',
  'i',
)
const fenceLine = new RegExp('^ {0,3}(`{3,}|~{3,})(.*)$')
const standaloneObject = new RegExp('^ {0,3}\\{.*\\}[ \\t]*$')

type Segment =
  | { kind: 'text' | 'block'; text: string }
  | { kind: 'recovered'; blocks: MixedAnswerBlock[] }

/** Read presentation fences and recover validated blocks from some malformed fences.
 * @param source Native assistant message.
 * @param options Enable recovery of complete blocks or buffer a partial opening during streaming.
 */
function segments(
  source: string,
  options: {
    decode?: (text: string) => MixedAnswerBlock[]
    allowUnmarkedJson?: boolean
    allowStandaloneObject?: boolean
    streaming?: boolean
  } = {},
) {
  const { decode, allowUnmarkedJson, allowStandaloneObject, streaming } =
    options
  const lines = source.split(new RegExp('\\r?\\n'))
  const result: Segment[] = []
  let code = ''
  let candidate: { index: number; prefix?: string } | undefined
  let start = -1
  let offset = 0
  let lastContent = lines.length - 1

  if (streaming) {
    while (lastContent >= 0 && !lines[lastContent].trim()) {
      lastContent--
    }
  }

  for (const [index, line] of lines.entries()) {
    const fence = fenceLine.exec(line)

    if (!fence) {
      if (!code && !candidate && start === -1 && decode) {
        const prefix = inlineMixedStart.exec(line)?.[1]

        if (prefix && !prefix.endsWith('\\')) {
          candidate = { index, prefix }
        }

        if (allowStandaloneObject && standaloneObject.test(line)) {
          const blocks = decode(line)

          if (blocks.length) {
            result.push({
              kind: 'text',
              text: lines.slice(offset, index).join('\n'),
            })

            result.push({ kind: 'recovered', blocks })

            offset = index + 1
          }
        }
      }

      continue
    }
    const [, delimiter, info] = fence

    if (candidate?.prefix && (delimiter[0] !== '`' || info.trim())) {
      candidate = undefined
    }

    if (
      candidate &&
      decode &&
      (candidate.prefix ||
        (delimiter[0] === code[0] &&
          delimiter.length >= code.length &&
          !info.trim()))
    ) {
      const blocks = decode(lines.slice(candidate.index + 1, index).join('\n'))

      if (blocks.length) {
        const prose = lines.slice(offset, candidate.index)

        if (candidate.prefix) {
          prose.push(candidate.prefix)
        }

        result.push({ kind: 'text', text: prose.join('\n') })

        result.push({ kind: 'recovered', blocks })

        offset = index + 1

        code = ''

        candidate = undefined

        continue
      }

      candidate = undefined
    }

    if (code) {
      if (
        delimiter[0] === code[0] &&
        delimiter.length >= code.length &&
        !info.trim()
      ) {
        code = ''
      }

      continue
    }

    if (start !== -1) {
      if (delimiter[0] === '`' && !info.trim()) {
        result.push({
          kind: 'block',
          text: lines.slice(start + 1, index).join('\n'),
        })

        offset = index + 1

        start = -1
      }

      continue
    }

    // A partial mixed fence looks like a Markdown code block until its label arrives.
    if (
      mixedStart.test(line) ||
      (streaming &&
        index === lastContent &&
        delimiter === '```' &&
        conversationMixedFence.startsWith(info.trimEnd().toLowerCase()))
    ) {
      result.push({ kind: 'text', text: lines.slice(offset, index).join('\n') })

      start = index
    } else {
      code = delimiter

      if (
        allowUnmarkedJson &&
        delimiter === '```' &&
        new RegExp('^(?:json)?$', 'i').test(info.trim())
      ) {
        candidate = { index }
      }
    }
  }

  if (start === -1 && offset > 0) {
    result.push({ kind: 'text', text: lines.slice(offset).join('\n') })
  }

  return result
}

/** Keep streaming output readable while a structured block is arriving.
 * @param source Native assistant message so far.
 * @param streaming Allow a trailing incomplete opening fence to be buffered.
 */
export function conversationStreamingMarkdown(
  source: string,
  streaming = true,
) {
  if (!source.includes(streaming ? '```' : conversationMixedFence)) {
    return source
  }
  const parts = segments(source, { streaming })

  return parts.length
    ? parts
        .flatMap((part) => (part.kind === 'text' ? [part.text] : []))
        .join('\n\n')
    : source
}

/** Resolve a model-authored block into data or the text alternative of an unavailable image.
 * @param text JSON inside one CodeR fence.
 * @param assets Image identifiers owned by this turn.
 * @param citations Source markers found in the textual portions of the reply.
 */
function decodeBlock(
  text: string,
  assets: ReadonlyMap<string, string>,
  citations: ReadonlySet<number>,
): MixedAnswerBlock[] {
  if (text.length > 24_000) {
    return []
  }
  let value: unknown

  try {
    value = JSON.parse(text)
  } catch {
    return []
  }

  if (!value || typeof value !== 'object' || !('type' in value)) {
    return []
  }
  let block: Record<string, unknown> = { citations: [], ...value }

  if (block.type === 'notice' && block.tone === undefined) {
    block.tone = 'info'
  }

  if (block.type === 'image' && typeof block.assetId === 'string') {
    const assetId = assets.get(block.assetId)

    if (assetId) {
      block.assetId = assetId
    } else if (
      typeof block.alt === 'string' &&
      typeof block.caption === 'string'
    ) {
      block = {
        type: 'markdown',
        text: [block.alt, block.caption].join(' · '),
        citations: block.citations,
      }
    }
  }

  const imageField = block.type === 'carousel' ? 'slides' : 'images'
  const images = block[imageField]

  if (
    (block.type === 'carousel' || block.type === 'imageGrid') &&
    Array.isArray(images)
  ) {
    block[imageField] = images.map((image: unknown) => {
      if (
        image &&
        typeof image === 'object' &&
        'assetId' in image &&
        typeof image.assetId === 'string'
      ) {
        return { ...image, assetId: assets.get(image.assetId) ?? image.assetId }
      }

      return image
    })
  }

  return (
    validateMixedAnswer(
      {
        version: mixedAnswerVersion,
        lead: null,
        sections: [{ heading: null, blocks: [block] }],
      },
      citations,
      new Set(assets.values()),
    )?.sections[0]?.blocks ?? []
  )
}

/** Decode the final output of the original turn, with no further model calls.
 * @param source Final assistant message.
 * @param files Original images already registered to this turn.
 * @param allowUnmarkedJson Recover valid blocks whose local model omitted the fence label.
 * @param allowStandaloneObject Recover complete JSON components in finished project receipts.
 */
export function conversationAnswer(
  source: string,
  files: readonly MixedAttachment[] = [],
  allowUnmarkedJson = false,
  allowStandaloneObject = false,
) {
  if (
    !source.includes(conversationMixedFence) &&
    !(allowUnmarkedJson && source.includes('```')) &&
    !(allowStandaloneObject && source.includes('{'))
  ) {
    return { text: source }
  }
  const citations = new Set(mixedAnswerReferences(source, () => true).numbers)
  const assets = new Map<string, string>()

  for (const file of files) {
    if (file.kind === 'image' && !file.unavailableReason) {
      assets.set(file.id, file.id)

      if (file.sourceId) {
        assets.set(file.sourceId, file.id)
      }
    }
  }
  const parts = segments(source, {
    decode: (json) => decodeBlock(json, assets, citations),
    allowUnmarkedJson,
    allowStandaloneObject,
  })

  if (!parts.length) {
    return { text: source }
  }

  const sections = []
  let blocks: MixedAnswerBlock[] = []
  let hasBlock = false

  for (const part of parts) {
    if (part.kind !== 'text') {
      const decoded =
        part.kind === 'recovered'
          ? part.blocks
          : decodeBlock(part.text, assets, citations)

      hasBlock ||= decoded.length > 0

      blocks.push(...decoded)
    } else if (part.text.trim()) {
      blocks.push({ type: 'markdown', text: part.text.trim(), citations: [] })
    }

    if (blocks.length >= 20) {
      sections.push({ heading: null, blocks })

      blocks = []
    }
  }

  if (blocks.length) {
    sections.push({ heading: null, blocks })
  }
  const presentation: MixedAnswer = {
    version: mixedAnswerVersion,
    lead: null,
    sections,
  }
  const text =
    mixedAnswerMarkdown(presentation) || '答复的排版数据不完整，请重新提问。'

  return {
    text,
    ...(hasBlock &&
      sections.length <= 16 &&
      sections.every((section) =>
        section.blocks.every(
          (block) => block.type !== 'markdown' || block.text.length <= 10_000,
        ),
      ) && { presentation }),
  }
}

/** Recover validated components from a completed project task receipt.
 * @param source Saved receipt or final execution reply.
 * @param presentation Components already decoded by the execution session.
 */
export function conversationTaskReceipt(
  source: string,
  presentation?: MixedAnswer,
) {
  if (!presentation) {
    return conversationAnswer(source, [], true, true)
  }

  let recovered = false
  const sections = presentation.sections.map((section) => ({
    ...section,
    blocks: section.blocks.flatMap((block) => {
      if (block.type === 'markdown') {
        const extra = conversationAnswer(
          block.text,
          [],
          true,
          true,
        ).presentation

        if (extra) {
          recovered = true

          return extra.sections.flatMap(({ blocks }) => blocks)
        }
      }

      return [block]
    }),
  }))

  if (!recovered) {
    return { text: source, presentation }
  }

  const answer = { ...presentation, sections }

  return { text: mixedAnswerMarkdown(answer), presentation: answer }
}
