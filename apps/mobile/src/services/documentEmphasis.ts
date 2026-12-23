const emphasis =
  new RegExp('(\\*{1,3}|_{1,3})(?![*_\\s])((?:\\\\[^\\r\\n]|(?!\\1)[^\\\\\\r\\n])+?)\\1(?![*_])', 'gu')
const emphasisAtStart = new RegExp('^' + emphasis.source, 'u')
// 中文紧贴 ** 时，颜色标签、链接和引号的起始标点会阻止标准解析器识别粗体。
const strongPrefix = new RegExp('^(?:<(?:span|mark)\\s|[“‘「『【《（[(])', 'i')
const { cjk, endsWithPunctuation, startsWithWord } = createEmphasisPatterns()

/** 部分 App 引擎会在启动脚本解析阶段拒绝 Unicode 属性字面量，改用构造器探测。 */
function createEmphasisPatterns() {
  try {
    return {
      cjk: new RegExp(
        '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]',
        'u',
      ),
      endsWithPunctuation: new RegExp('[\\p{P}\\p{S}]$', 'u'),
      startsWithWord: new RegExp('^[\\p{L}\\p{N}]', 'u'),
    }
  } catch {
    const cjk = new RegExp('[\\u1100-\\u11ff\\u3041-\\u3096\\u30a1-\\u30fa\\u3400-\\u9fff\\uac00-\\ud7a3\\uf900-\\ufaff]', 'u')

    return {
      cjk,
      endsWithPunctuation:
        new RegExp('[!-/:-@[-\\x60{-~\\u2010-\\u2027\\u2030-\\u205e\\u3001-\\u3003\\u3008-\\u301f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65]$', 'u'),
      startsWithWord: new RegExp('^[a-zA-Z0-9０-９Ａ-Ｚａ-ｚ]|^' + cjk.source, 'u'),
    }
  }
}

/** Recognize CJK emphasis around punctuation, saved colors and links.
 * @param source Unparsed inline Markdown.
 * @param atStart Whether the parser is already positioned at the opening marker.
 */
export function findDocumentEmphasis(source: string, atStart = false) {
  const matches = atStart
    ? [emphasisAtStart.exec(source)]
    : source.matchAll(emphasis)

  for (const match of matches) {
    if (!match) {
      continue
    }
    const index = match.index ?? 0
    const previous = source[index - 1]
    const next = source[index + match[0].length] || ''
    const content = match[2].trimEnd()

    if (
      previous !== '*' &&
      previous !== '_' &&
      previous !== '\\' &&
      cjk.test(content + next) &&
      (content.length < match[2].length ||
        (match[1] === '**' && strongPrefix.test(content)) ||
        (endsWithPunctuation.test(content) && startsWithWord.test(next)))
    ) {
      return {
        index,
        raw: match[0],
        width: match[1].length,
        content,
        space: match[2].slice(content.length),
      }
    }
  }
}
