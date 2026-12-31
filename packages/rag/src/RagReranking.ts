import type { RagCandidate } from './RagRepository.js'
import { ragPassageKey, ragWords } from './RagText.js'
import type { RagDocument } from './RagSource.js'

export const ragCandidateLimit = 24
const shortlistLimit = 12
const strongSemanticDistance = 0.15
const stopWords = new Set(
  '请 帮 我 你 他 她 它 它们 这 这个 这些 那 那个 那些 上面 上述 前面 了 吗 呢 的 和 与 有 后 介绍 说明 总结 一下 如何 怎么 什么 哪些 the a an it they them this that those what how why when where can do does did is are'.split(
    ' ',
  ),
)
const chineseFollowUp = new RegExp(
  '^(?:那(?:么)?[，,\\s]*)?(?:它们?|这(?:个|些|两种|一步|种|项|条|里|份|段|套|部分|样做)|那(?:个|些|两种|项|条|一步)|上述|上一(?:轮|条|个|步)|上面|前面(?:提到|说的)|(?:失败|成功|执行|完成|出错)(?:后|了)|(?:接下来|然后|还有)(?:呢|怎么|如何|要|该)|继续(?:呢|说|展开|讲|解释|举例|补充))',
  'u',
)
const englishFollowUp = new RegExp(
  '^(?:(?:and|then)\\s+)?(?:what|how|why|when|where|can|does?|did|is|will|would)\\b.{0,32}\\b(?:it|they|that|those|this|them)\\b',
  'iu',
)
const recoveryFollowUp = new RegExp(
  '^那(?:么)?[，,\\s]*(?:怎么|如何)(?:恢复|处理|修复|继续)[？?。！!]?$',
  'u',
)

type FollowUp = { query: string; topic: string }
type FusedPassage<Kind extends string> = {
  passage: RagCandidate<Kind>
  score: number
  primaryDistance?: number
  contextDistance?: number
}
type RankedPassage<Kind extends string> = FusedPassage<Kind> & {
  words: Set<string>
  bodyWords: Set<string>
}

/** Recognize questions whose subject can come from the preceding turn.
 * @param question Trimmed question or prior user message.
 */
function isFollowUp(question: string) {
  return (
    chineseFollowUp.test(question) ||
    englishFollowUp.test(question) ||
    recoveryFollowUp.test(question)
  )
}

/** Build a supplemental query using the most recent explicit user topic.
 * @param question Current user message.
 * @param history Recent user messages, ordered oldest first.
 */
export function ragFollowUp(
  question: string,
  history: readonly string[],
): FollowUp | undefined {
  if (!isFollowUp(question.trim())) {
    return
  }

  for (const previous of history.slice(-2).reverse()) {
    const topic = previous.trim().slice(0, 240)

    if (
      topic &&
      !topic.startsWith('/') &&
      !isFollowUp(topic) &&
      terms(topic).size
    ) {
      return { query: question.trim().slice(0, 959) + '\n' + topic, topic }
    }
  }
}

/** Bound recent user messages carried through internal turn and queue payloads.
 * @param value Candidate history in chronological order.
 */
export function readRagHistory(value: unknown) {
  if (!Array.isArray(value)) {
    return []
  }

  return value
    .slice(-2)
    .filter((message): message is string => typeof message === 'string')
    .map((message) => message.trim().slice(0, 240))
    .filter(Boolean)
}

/** Use the index tokenizer and remove words common to many requests.
 * @param text Query or candidate passage.
 */
function terms(text: string) {
  return new Set(ragWords(text).filter((word) => !stopWords.has(word)))
}

/** Find identifiers such as paths, filenames, HTTP status labels and E5.
 * @param text Query or candidate passage.
 */
function identifiers(text: string) {
  return new Set(
    text
      .normalize('NFKC')
      .toLowerCase()
      .match(
        new RegExp(
          '[a-z\\d_]+(?:[./:\\\\-][a-z\\d_.-]+)+|[a-z][a-z\\d_]*\\d[a-z\\d_]*',
          'g',
        ),
      ),
  )
}

/** Count requested terms found in a candidate.
 * @param requested Query terms or identifiers.
 * @param available Terms or identifiers in a passage.
 */
function shared(requested: Set<string>, available: Set<string>) {
  let count = 0

  for (const word of requested) {
    if (available.has(word)) {
      count++
    }
  }

  return count
}

/** Measure overlap between two candidate bodies.
 * @param left Terms from the first body.
 * @param right Terms from the second body.
 */
function similarity(left: Set<string>, right: Set<string>) {
  const overlap = shared(left, right)

  return overlap / Math.max(1, left.size + right.size - overlap)
}

/** Rank for relevance and coverage, then keep only passages with supporting evidence.
 * @param question Current user message.
 * @param original Hybrid candidates for the current message.
 * @param supplemental Hybrid candidates and topic for a context-dependent question.
 * @param limit Maximum number of fragments that can become citations.
 * @param compare Optional source preference for similarly relevant fragments.
 */
export function rerankPassages<Kind extends string>(
  question: string,
  original: RagCandidate<Kind>[],
  supplemental: { topic: string; matches: RagCandidate<Kind>[] } | undefined,
  limit: number,
  compare?: (left: RagDocument<Kind>, right: RagDocument<Kind>) => number,
) {
  const fused = new Map<string, FusedPassage<Kind>>()

  for (const [queryIndex, matches] of [
    original,
    supplemental?.matches ?? [],
  ].entries()) {
    const distanceKey = queryIndex === 0 ? 'primaryDistance' : 'contextDistance'

    matches.forEach((passage, rank) => {
      const key = ragPassageKey(passage)
      const existing = fused.get(key)
      const score = 60 / (60 + rank)

      if (existing) {
        existing.score =
          Math.max(existing.score, score) +
          0.25 * Math.min(existing.score, score)

        existing[distanceKey] = passage.distance
      } else {
        fused.set(key, { passage, score, [distanceKey]: passage.distance })
      }
    })
  }

  const requested = terms(question.slice(0, 1200))
  const exact = identifiers(question.slice(0, 1200))
  const contextTerms = terms(supplemental?.topic ?? '')
  const topic = new Set(contextTerms)

  for (const word of requested) {
    topic.delete(word)
  }

  const ranked: RankedPassage<Kind>[] = [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, ragCandidateLimit)
    .map((candidate) => {
      const { passage, score } = candidate
      const text = passage.title + '\n' + passage.text
      const words = terms(text)

      return {
        ...candidate,
        words,
        bodyWords: terms(passage.text),
        score:
          score +
          (2 * shared(requested, words)) / Math.max(1, requested.size) +
          (2 * shared(exact, identifiers(text))) / Math.max(1, exact.size),
      }
    })
    .sort((a, b) => b.score - a.score)

  // Reserve room for context matches that use different wording from the current question.
  const contextMatches = topic.size
    ? [...ranked]
        .sort((a, b) => shared(topic, b.words) - shared(topic, a.words))
        .filter(({ words }) => shared(topic, words) > 0)
        .slice(0, 4)
    : []
  const shortlist = [...new Set([...contextMatches, ...ranked])].slice(
    0,
    shortlistLimit,
  )

  const selected: RankedPassage<Kind>[] = []
  const uncovered = new Set([...requested, ...topic])

  /** Prefer topical evidence and new terms, with a penalty for repeated bodies.
   * @param candidate Passage still available for selection.
   */
  function coverageScore(candidate: RankedPassage<Kind>) {
    const overlap = Math.max(
      0,
      ...selected.map(({ bodyWords }) =>
        similarity(candidate.bodyWords, bodyWords),
      ),
    )

    return (
      candidate.score +
      (4 * shared(topic, candidate.words)) / Math.max(1, topic.size) +
      (0.5 * shared(uncovered, candidate.words)) /
        Math.max(1, requested.size + topic.size) -
      (overlap >= 0.75 ? overlap : 0)
    )
  }

  while (shortlist.length) {
    const scores = shortlist.map(coverageScore)
    const highest = Math.max(...scores)
    let best = scores.indexOf(highest)

    if (compare) {
      for (const [index, score] of scores.entries()) {
        if (
          score >= highest - 0.15 &&
          compare(shortlist[index].passage, shortlist[best].passage) < 0
        ) {
          best = index
        }
      }
    }

    const [candidate] = shortlist.splice(best, 1)

    selected.push(candidate)

    for (const word of candidate.words) {
      uncovered.delete(word)
    }
  }

  const subject = contextTerms.size ? contextTerms : requested
  const identifierTerms = exact.size
    ? exact
    : identifiers(supplemental?.topic ?? '')
  const identifierPhrases = [...identifierTerms].map((id) =>
    ragWords(id).join(' '),
  )
  const minimumTermMatches = Math.min(
    subject.size,
    Math.max(2, Math.ceil(subject.size / 2)),
  )

  return selected
    .filter(({ passage, primaryDistance, contextDistance }) => {
      const indexed = ' ' + passage.indexedWords + ' '

      if (identifierPhrases.length) {
        return identifierPhrases.some((phrase) =>
          indexed.includes(' ' + phrase + ' '),
        )
      }

      const matches = shared(subject, new Set(passage.indexedWords.split(' ')))

      if (matches > 0 && matches >= minimumTermMatches) {
        return true
      }

      if (!contextTerms.size) {
        return (primaryDistance ?? Infinity) <= strongSemanticDistance
      }

      // A contextual synonym should match the expanded query better than the bare follow-up.
      return (
        contextDistance !== undefined &&
        contextDistance <= strongSemanticDistance &&
        (matches > 0 || contextDistance < (primaryDistance ?? Infinity))
      )
    })
    .slice(0, Math.max(0, Math.ceil(limit)))
    .map(({ passage }) => passage)
}
