import { createHash } from 'node:crypto'
import type { RagChunkPlan, RagDocument } from './RagSource.js'

const passageSize = 480
const overlap = 48
export const ragChunkingVersion = 4
const separators = [
  new RegExp('\\n', 'u'),
  new RegExp('[。！？.!?；;]', 'u'),
  new RegExp('\\s', 'u'),
]
const tableSeparator = new RegExp(
  '^\\s*\\|?\\s*:?-{3,}:?\\s*(?:\\|\\s*:?-{3,}:?\\s*)+\\|?\\s*$',
  'u',
)

/** Bound each passage and prefer breaking long paragraphs at sentence ends.
 * @param text Contiguous text within one section.
 * @param size Maximum number of Unicode characters.
 */
function boundRagPassage(text: string, size = passageSize) {
  const chars = Array.from(text)
  const chunks: string[] = []

  for (let start = 0; start < chars.length;) {
    let end = Math.min(start + size, chars.length)

    if (end < chars.length) {
      end = passageEnd(chars, start, end)
    }

    chunks.push(chars.slice(start, end).join('').trim())

    start =
      end === chars.length
        ? end
        : end - Math.min(overlap, Math.floor(size / 10))
  }

  return chunks.filter(Boolean)
}

/** Apply the first available separator in priority order near the chunk limit.
 * @param chars Unicode characters in the current paragraph.
 * @param start First character in the current chunk.
 * @param end Maximum end position.
 */
function passageEnd(chars: string[], start: number, end: number) {
  const minimum = start + (end - start) * 0.75

  for (const separator of separators) {
    for (let point = end; point >= minimum; point--) {
      if (separator.test(chars[point - 1])) {
        return point
      }
    }
  }

  return end
}

/** Break original text at headings and paragraphs, preserving image descriptions in order.
 * @param markdown Original note or source content.
 */
export function splitRagText(markdown: string) {
  const passages: string[] = []
  const lines = markdown
    .split(new RegExp('\\r?\\n'))
    .map((line) =>
      line.replace(new RegExp('!\\[([^\\]]*)\\]\\([^)]*\\)', 'g'), '[图片 $1]'),
    )
  let heading = ''
  let paragraph = ''

  /** Finish the current Markdown paragraph before a structural boundary. */
  function flush() {
    if (paragraph.trim()) {
      passages.push(...boundRagPassage(heading + paragraph.trim()))

      paragraph = ''
    }
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const title = new RegExp('^#{1,6}\\s+(.+)').exec(line)?.[1]

    if (line.includes('|') && tableSeparator.test(lines[index + 1] ?? '')) {
      flush()

      const header = line.trim() + '\n' + lines[++index].trim()
      const rows: string[] = []

      while (lines[index + 1]?.includes('|') && lines[index + 1].trim()) {
        rows.push(lines[++index].trim())
      }

      passages.push(...tablePassages(heading, header, rows))
      continue
    }

    if (!line.trim() || title) {
      flush()

      if (title) {
        heading = title.slice(0, 160) + '\n'
      }
    } else {
      paragraph += (paragraph ? '\n' : '') + line
    }
  }

  flush()

  return passages
}

/** Keep the table schema with every group of complete data rows.
 * @param heading Current section title.
 * @param header Original column labels and separator.
 * @param rows Data rows in document order.
 */
function tablePassages(heading: string, header: string, rows: string[]) {
  const [labels, separator] = header.split('\n')
  const prefix =
    Array.from(heading + labels)
      .slice(0, passageSize - 160)
      .join('') +
    '\n' +
    Array.from(separator).slice(0, 39).join('')
  const rowSize = passageSize - Array.from(prefix).length - 1
  const chunks: string[] = []
  let chunk = prefix

  for (const row of rows) {
    for (const part of boundRagPassage(row, rowSize)) {
      if (
        chunk !== prefix &&
        Array.from(chunk + '\n' + part).length > passageSize
      ) {
        chunks.push(chunk)

        chunk = prefix
      }

      chunk += '\n' + part
    }
  }

  chunks.push(chunk)

  return chunks
}

/** Apply suggested group boundaries while keeping tables intact.
 * @param blocks Structural passages from the original.
 * @param cuts Model-suggested end positions.
 */
export function groupRagPassages(blocks: string[], cuts: number[]) {
  return [...cuts, blocks.length].flatMap((end, index) => {
    const result: string[] = []
    let text: string[] = []

    for (const block of blocks.slice(cuts[index - 1] ?? 0, end)) {
      if (block.split('\n').some((line) => tableSeparator.test(line))) {
        result.push(...boundRagPassage(text.join('\n\n')), block)

        text = []
      } else {
        text.push(block)
      }
    }

    return [...result, ...boundRagPassage(text.join('\n\n'))]
  })
}

/** Check that boundaries refer to distinct interior block positions.
 * @param cuts Candidate positions supplied by a source.
 * @param blocks Number of structural blocks in the original.
 */
export function validRagCuts(cuts: unknown, blocks: number): cuts is number[] {
  return (
    Array.isArray(cuts) &&
    cuts.every(
      (value, index) =>
        Number.isInteger(value) &&
        value > (cuts[index - 1] ?? 0) &&
        value < blocks,
    )
  )
}

/** Bind optional grouping hints to the current chunker and exact original text.
 * @param text Original text analyzed to produce the cuts.
 * @param cuts Validated interior block positions.
 */
export function ragChunkPlan(text: string, cuts: number[]): RagChunkPlan {
  return {
    version: ragChunkingVersion,
    hash: createHash('sha256').update(text).digest('hex'),
    cuts,
  }
}

/** Select stored boundaries only when their version and content match.
 * @param document Original and optional stored grouping hints.
 */
export function ragDocumentCuts(document: RagDocument) {
  const plan = document.chunkPlan

  if (
    plan?.version === ragChunkingVersion &&
    plan.hash === createHash('sha256').update(document.text).digest('hex')
  ) {
    return plan.cuts
  }
}

/** Produce the same passages for indexing and original validation.
 * @param document Source metadata and original text.
 * @param cuts Optional content-checked grouping boundaries.
 */
export function ragDocumentPassages(
  document: RagDocument,
  cuts = ragDocumentCuts(document),
) {
  const blocks = splitRagText(document.text)
  const passages = validRagCuts(cuts, blocks.length)
    ? groupRagPassages(blocks, cuts)
    : blocks

  return passages.length || !document.title ? passages : [document.title]
}
