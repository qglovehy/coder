import type { RagDocument } from './RagSource.js'

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const singleHan = new RegExp('^\\p{Script=Han}$', 'u')
const stopWords = new Set(
  '请 帮 我 你 他 她 它 它们 这 这个 这些 那 那个 那些 上面 上述 前面 了 吗 呢 的 和 与 有 后 介绍 说明 总结 一下 如何 怎么 什么 哪些 分析 是否 能 能够 可以 会 给 把 对 从 向 时 里 都 都有 还 要 想 谁 哪 为什么 怎样 应该 项目 功能 the a an it they them this that those what how why when where can do does did is are'.split(
    ' ',
  ),
)

/** Produce consistent word boundaries for indexing and ranking mixed Chinese text.
 * @param text Text to normalize and tokenize.
 */
export function ragWords(text: string) {
  return [...segmenter.segment(text.normalize('NFKC').toLowerCase())]
    .filter(({ isWordLike }) => isWordLike)
    .map(({ segment }) => segment)
}

/** Keep adjacent unrecognized Han characters together as query terms, for example a product name.
 * @param text Original query, title or passage.
 */
export function ragQueryTerms(text: string) {
  const terms: string[] = []
  let endOfHan = -1

  for (const { segment, index, isWordLike } of segmenter.segment(
    text.normalize('NFKC').toLowerCase(),
  )) {
    if (!isWordLike || stopWords.has(segment)) {
      endOfHan = -1
      continue
    }

    if (index === endOfHan && singleHan.test(segment)) {
      terms[terms.length - 1] += segment
    } else {
      terms.push(segment)
    }

    endOfHan = singleHan.test(segment) ? index + segment.length : -1
  }

  return new Set(terms)
}

/** Normalize the line endings and surrounding whitespace of a passage body.
 * @param text Original passage body.
 */
export function ragPassageTextKey(text: string) {
  return text.replace(new RegExp('\\r\\n', 'g'), '\n').trim()
}

/** Identify duplicate text consistently within and across search queries.
 * @param material Matching title and passage.
 */
export function ragPassageKey(material: RagDocument) {
  const { title, text } = material

  return JSON.stringify([title.trim(), ragPassageTextKey(text)])
}
