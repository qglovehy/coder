import type { RagDocument } from './RagSource.js'
import { ragWords } from './RagText.js'

type Evidence = Omit<RagDocument, 'text'> & {
  excerpt: string
  score: number
}
const stopWords = new Set(
  '帮我 帮忙 总结 介绍 全面 了解 全部 查找 哪些 什么 怎么 如何 有没有 一下 资料 内容 记录 一份 所有 最近 情况 请问'.split(
    ' ',
  ),
)
const overviewPattern = new RegExp(
  '全面|整体|总览|概况|梳理.*(?:公司|经历|人生)|了解.*(?:公司|团队|我)|overview',
  'i',
)
const maxEvidence = 16
const excerptSize = 2400

/** Find searchable words in Chinese and mixed-language questions.
 * @param query 待分词的用户问题。
 */
function terms(query: string) {
  return [
    ...new Set(
      ragWords(query).filter((word) => word.length > 1 && !stopWords.has(word)),
    ),
  ].slice(0, 24)
}

/** Score excerpts by terms from the current question.
 * @param question 当前问题。
 */
function scorer(question: string) {
  const words = terms(question)

  return (value: string) => {
    const text = value.normalize('NFKC').toLowerCase()
    let score = 0

    for (const term of words) {
      if (text.includes(term)) {
        score += 4 * Math.min(term.length, 6)
      }
    }

    return score
  }
}

/** Return the passage most relevant to the request, with overlap at paragraph boundaries.
 * @param text 资料正文或 Markdown。
 * @param score 评估片段与问题相关度的函数。
 */
function excerpt(text: string, score: (value: string) => number) {
  let best = ''
  let bestScore = -1

  for (let offset = 0; offset < text.length; offset += 1800) {
    const passage = text.slice(offset, offset + excerptSize).trim()
    const passageScore = score(passage)

    if (passageScore > bestScore) {
      best = passage

      bestScore = passageScore
    }

    if (offset + excerptSize >= text.length) {
      break
    }
  }

  return { text: best, score: Math.max(0, bestScore) }
}

/** Prefer strong evidence for specific questions and cover distinct categories for broad ones.
 * @param candidates 已按内容评分的资料。
 * @param overview 是否为跨类别的总览问题。
 */
function selectEvidence(candidates: Evidence[], overview: boolean) {
  const ranked = candidates.sort(
    (left, right) =>
      right.score - left.score || right.date.localeCompare(left.date),
  )
  const matched = ranked.filter(({ score }) => score > 0)

  if (!overview) {
    return matched.slice(0, maxEvidence)
  }

  const firstByCategory = new Map<string, Evidence>()

  for (const item of ranked) {
    if (!firstByCategory.has(item.category)) {
      firstByCategory.set(item.category, item)
    }
  }

  return [
    ...new Set([
      ...matched.slice(0, 4),
      ...firstByCategory.values(),
      ...ranked,
    ]),
  ].slice(0, maxEvidence)
}

/** Rank bounded excerpts while traversing local material.
 * @param question Current question.
 * @param score Scores text using the current question.
 * @param materials Server-filtered sources.
 * @param deadline Optional time limit for the ordinary chat path.
 */
async function rankEvidence(
  question: string,
  score: (text: string) => number,
  materials: AsyncIterable<RagDocument>,
  deadline = Infinity,
) {
  const overview = overviewPattern.test(question)
  let candidates: Evidence[] = []

  for await (const { text, ...item } of materials) {
    const passage = excerpt(text, score)

    candidates.push({
      ...item,
      excerpt: passage.text,
      score:
        score(item.title) * 3 +
        score([item.date, item.category, ...(item.tags ?? [])].join(' ')) +
        passage.score,
    })

    if (candidates.length >= maxEvidence * 4) {
      candidates = selectEvidence(candidates, overview)
    }

    if (performance.now() >= deadline) {
      break
    }
  }

  return selectEvidence(candidates, overview)
}

/** Select excerpts for sources used without an embedding service.
 * @param question User's original message.
 * @param materials Sources already constrained by the conversation's scope.
 * @param deadline Maximum local retrieval time measured with the monotonic clock.
 */
export async function searchRagText(
  question: string,
  materials: AsyncIterable<RagDocument>,
  deadline: number,
) {
  const text = question.slice(0, 3000)
  const score = scorer(text)
  const selected = await rankEvidence(text, score, materials, deadline)

  return selected
    .filter(({ excerpt }) => excerpt)
    .slice(0, 4)
    .map(({ title, date, excerpt }) => ({
      title,
      date,
      excerpt:
        excerpt.length <= 1200 ||
        score(excerpt.slice(0, 1200)) >= score(excerpt.slice(-1200))
          ? excerpt.slice(0, 1200)
          : excerpt.slice(-1200),
    }))
}
