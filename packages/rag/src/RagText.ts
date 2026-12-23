import type { RagDocument } from './RagSource.js'

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

/** Produce consistent word boundaries for indexing and ranking mixed Chinese text.
 * @param text Text to normalize and tokenize.
 */
export function ragWords(text: string) {
  return [...segmenter.segment(text.normalize('NFKC').toLowerCase())]
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment)
}

/** Identify duplicate text consistently within and across search queries.
 * @param material Matching title and passage.
 */
export function ragPassageKey(material: RagDocument) {
  const { title, text } = material

  return JSON.stringify([
    title.trim(),
    text.replace(new RegExp('\\r\\n', 'g'), '\n').trim(),
  ])
}
