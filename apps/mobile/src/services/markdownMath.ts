import type MarkdownIt from 'markdown-it'
// #ifdef H5
import { shallowRef } from 'vue'
// #endif
// #ifndef H5
import { formulaSvg as nativeFormulaSvg } from './mathSvg'
// #endif

let renderFormula: (source: string, display: boolean) => string

// #ifdef H5
const loadedRenderer = shallowRef<typeof renderFormula>()
let loadingRenderer = false

// 只有检测到完整公式时才加载引擎。加载期间和失败后都保留公式原文。
renderFormula = (source, display) => {
  if (loadedRenderer.value) {
    return loadedRenderer.value(source, display)
  }

  if (!loadingRenderer) {
    loadingRenderer = true

    void import('./mathSvg').then(
      ({ formulaSvg }) => {
        loadedRenderer.value = formulaSvg
      },
      () => {},
    )
  }

  return ''
}

// #endif
// #ifndef H5
renderFormula = nativeFormulaSvg
// #endif

const inlineDelimiters = [
  ['\\(', '\\)'],
  ['\\[', '\\]'],
  ['$', '$'],
] as const
const displayDelimiters = [
  ['\\[', '\\]'],
  ['$$', '$$'],
] as const

/** 查找没有被反斜杠转义的结束分隔符。
 * @param source 当前可解析的 Markdown 段落或行。
 * @param marker 公式结束分隔符。
 * @param from 公式正文开始位置。
 */
function closingMarker(source: string, marker: string, from: number) {
  let end = source.indexOf(marker, from)

  while (end >= 0) {
    let previous = end

    while (source[previous - 1] === '\\') {
      previous--
    }

    if ((end - previous) % 2 === 0) {
      return end
    }

    end = source.indexOf(marker, end + marker.length)
  }

  return -1
}

/** 安装公式语法并沿用 Markdown 的代码、链接及富文本清理流程。
 * @param markdown 会话正文使用的 Markdown 解析器。
 */
export function installMarkdownMath(markdown: MarkdownIt) {
  markdown.inline.ruler.before(
    'escape',
    'message_math_inline',
    (state, silent) => {
      const delimiters = inlineDelimiters.find(([open]) =>
        state.src.startsWith(open, state.pos),
      )

      if (!delimiters) {
        return false
      }
      const [open, close] = delimiters
      const start = state.pos + open.length
      const end = closingMarker(state.src, close, start)
      const source = state.src.slice(start, end)
      const remaining = state.src.slice(start, state.posMax)

      if (
        !silent &&
        state.env?.streaming &&
        (end < 0 || end >= state.posMax) &&
        !remaining.includes('\n') &&
        (open !== '$' ||
          (new RegExp('^[^\\s$]').test(remaining) &&
            new RegExp('[=^_{}+*/<>\\\\]').test(remaining)))
      ) {
        state.push('message_math_pending_inline', '', 0)

        state.pos = state.posMax

        return true
      }

      if (
        end <= start ||
        end + close.length > state.posMax ||
        source.includes('\n') ||
        (open === '$' &&
          (new RegExp('^[\\s$]|\\s$').test(source) ||
            new RegExp('[\\d$]').test(state.src[end + 1] || '')))
      ) {
        if (open !== '$' && (end < 0 || end >= state.posMax)) {
          if (!silent) {
            state.push('text', '', 0).content = open
          }

          state.pos = start

          return true
        }

        return false
      }

      if (!silent) {
        const token = state.push('message_math_inline', '', 0)

        token.content = source

        token.markup = state.src.slice(state.pos, end + close.length)
      }

      state.pos = end + close.length

      return true
    },
  )

  markdown.block.ruler.before(
    'fence',
    'message_math_block',
    (state, start, last, silent) => {
      if (state.sCount[start] - state.blkIndent >= 4) {
        return false
      }
      const first = state.src.slice(
        state.bMarks[start] + state.tShift[start],
        state.eMarks[start],
      )
      const delimiters = displayDelimiters.find(([open]) =>
        first.startsWith(open),
      )

      if (!delimiters) {
        return false
      }
      const [open, close] = delimiters
      const lines = [first.slice(open.length)]

      for (let line = start; line < last; line++) {
        if (line > start) {
          if (!state.isEmpty(line) && state.sCount[line] < state.blkIndent) {
            return false
          }

          lines.push(
            state.src.slice(
              state.bMarks[line] + state.tShift[line],
              state.eMarks[line],
            ),
          )
        }
        const part = lines[lines.length - 1]
        const end = closingMarker(part, close, 0)

        if (end < 0) {
          continue
        }

        if (part.slice(end + close.length).trim()) {
          return false
        }

        if (silent) {
          return true
        }

        lines[lines.length - 1] = part.slice(0, end)

        state.line = line + 1
        const token = state.push('message_math_block', '', 0)

        token.block = true

        token.map = [start, line + 1]

        token.content = lines.join('\n').trim()

        token.markup = open + lines.join('\n') + close

        return true
      }

      if (!state.env?.streaming) {
        return false
      }

      if (!silent) {
        state.line = last

        state.push('message_math_pending_block', '', 0).block = true
      }

      return true
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )

  markdown.renderer.rules.message_math_pending_inline = () =>
    '<span class="message-render-pending" role="status">正在生成公式…</span>'

  markdown.renderer.rules.message_math_pending_block = () =>
    '<div class="message-render-pending" role="status">正在生成公式…</div>'

  for (const kind of ['message_math_inline', 'message_math_block']) {
    markdown.renderer.rules[kind] = (tokens, index, _options, environment) => {
      const { content, markup } = tokens[index]
      const display = kind === 'message_math_block'
      const svg = content && renderFormula(content, display)

      if (!svg) {
        return (
          '<span class="message-math-source">' +
          markdown.utils.escapeHtml(markup) +
          '</span>'
        )
      }
      const color = environment?.mathColor
      const safeSvg =
        typeof color === 'string' &&
        new RegExp('^#[\\da-f]{3,8}$', 'i').test(color)
          ? svg.replace(new RegExp('currentColor', 'g'), color)
          : svg
      const tag = display ? 'div' : 'span'
      const className = display ? 'message-math-block' : 'message-math-inline'
      const style = display ? ' style="overflow-x:auto;margin:10px 0"' : ''

      return (
        '<' +
        tag +
        ' class="' +
        className +
        '"' +
        style +
        ' role="math" aria-label="' +
        markdown.utils.escapeHtml(content) +
        '">' +
        safeSvg +
        '</' +
        tag +
        '>'
      )
    }
  }
}
