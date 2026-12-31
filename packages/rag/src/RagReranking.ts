import type { RagCandidate } from './RagRepository.js'
import { ragPassageKey, ragQueryTerms, ragWords } from './RagText.js'
import type { RagDocument } from './RagSource.js'

export const ragCandidateLimit = 24
const semanticOnlyDistance = 0.13
const strongSemanticDistance = 0.15
const relatedSemanticDistance = 0.18
const searchTermDistance = 0.21
const minimumContextGain = 0.03
const conversationLabel = new RegExp(
  '^(?:#{1,6}\\s*)?(?:提问|回答|问题|答复|question|answer)\\s*[:：]?$',
  'iu',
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
  searchWords: Set<string>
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
      ragQueryTerms(topic).size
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
 * @param compare Optional source preference for similarly relevant fragments.
 */
export function rerankPassages<Kind extends string>(
  question: string,
  original: RagCandidate<Kind>[],
  supplemental: { topic: string; matches: RagCandidate<Kind>[] } | undefined,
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

  const requested = ragQueryTerms(question.slice(0, 1200))
  const exact = identifiers(question.slice(0, 1200))
  const contextTerms = ragQueryTerms(supplemental?.topic ?? '')
  const topic = new Set(contextTerms)

  for (const word of requested) {
    topic.delete(word)
  }
  const indexedTerms = [...new Set([...requested, ...topic])].map(
    (term) => [term, ' ' + ragWords(term).join(' ') + ' '] as const,
  )

  const ranked: RankedPassage<Kind>[] = [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, ragCandidateLimit)
    .filter(({ passage }) => !conversationLabel.test(passage.text.trim()))
    .map((candidate) => {
      const { passage, score } = candidate
      const text = passage.title + '\n' + passage.text
      const bodyWords = ragQueryTerms(passage.text)
      const words = new Set([...ragQueryTerms(passage.title), ...bodyWords])
      const indexed = ' ' + passage.indexedWords + ' '
      const searchTerms = ' ' + (passage.searchTerms ?? '') + ' '
      const searchWords = new Set<string>()

      for (const [term, phrase] of indexedTerms) {
        if (indexed.includes(phrase)) {
          words.add(term)
        }

        if (searchTerms.includes(phrase)) {
          searchWords.add(term)
        }
      }
      const distance = contextTerms.size
        ? (candidate.contextDistance ?? Infinity)
        : (candidate.primaryDistance ?? Infinity)

      return {
        ...candidate,
        words,
        bodyWords,
        searchWords,
        score:
          score +
          (shared(requested, words) + shared(requested, bodyWords)) /
            Math.max(1, requested.size) +
          12 * Math.max(0, relatedSemanticDistance - distance) +
          (2 * shared(exact, identifiers(text))) / Math.max(1, exact.size),
      }
    })
    .sort((a, b) => b.score - a.score)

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

  while (ranked.length) {
    const scores = ranked.map(coverageScore)
    const highest = Math.max(...scores)
    let best = scores.indexOf(highest)

    if (compare) {
      for (const [index, score] of scores.entries()) {
        if (
          score >= highest - 0.15 &&
          compare(ranked[index].passage, ranked[best].passage) < 0
        ) {
          best = index
        }
      }
    }

    const [candidate] = ranked.splice(best, 1)

    selected.push(candidate)

    for (const word of candidate.words) {
      uncovered.delete(word)
    }
  }

  const contextual = contextTerms.size > 0
  const subject = contextual ? contextTerms : requested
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

  const strong: RankedPassage<Kind>[] = []
  const searchTermMatches: RankedPassage<Kind>[] = []
  const related: RankedPassage<Kind>[] = []

  for (const candidate of selected) {
    const {
      passage,
      primaryDistance,
      contextDistance,
      words,
      bodyWords,
      searchWords,
    } = candidate

    if (identifierPhrases.length) {
      const indexed = ' ' + passage.indexedWords + ' '

      if (
        identifierPhrases.some((phrase) => indexed.includes(' ' + phrase + ' '))
      ) {
        strong.push(candidate)
      }

      continue
    }

    const matches = shared(subject, words)
    const primary = primaryDistance ?? Infinity
    const distance = contextual ? (contextDistance ?? Infinity) : primary
    // With no topic words in a follow-up result, expanding the query must make it more relevant.
    const contextGain =
      contextual && matches === 0 ? primary - distance : Infinity

    const strongDistance =
      contextual || shared(subject, bodyWords) > 0
        ? strongSemanticDistance
        : semanticOnlyDistance

    if (
      (matches > 0 && matches >= minimumTermMatches) ||
      (subject.size > 0 && distance <= strongDistance && contextGain > 0)
    ) {
      strong.push(candidate)
    } else if (
      !contextual &&
      shared(subject, searchWords) > 0 &&
      distance <= searchTermDistance
    ) {
      searchTermMatches.push(candidate)
    } else if (
      distance <= relatedSemanticDistance &&
      contextGain >= minimumContextGain
    ) {
      related.push(candidate)
    }
  }

  // Looser semantic matches can supplement a passage that already supports the query.
  const supplementalMatches = strong.length
    ? related.filter(
        ({ bodyWords }) =>
          contextual ||
          strong.some(
            (match) => similarity(bodyWords, match.bodyWords) >= 0.35,
          ),
      )
    : []

  return [...strong, ...searchTermMatches, ...supplementalMatches].map(
    ({ passage }) => passage,
  )
}
