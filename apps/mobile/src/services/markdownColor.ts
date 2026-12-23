import type MarkdownIt from 'markdown-it'
import type Token from 'markdown-it/lib/token.mjs'

const colorAttributes = {
  span: 'data-text-color',
  mark: 'data-background-color',
} as const
const openingTag = new RegExp(
  '<(span|mark)[ \\t]+(data-text-color|data-background-color)[ \\t]*=[ \\t]*(["\'])(#[0-9a-f]{6})\\3[ \\t]*>',
  'iy',
)
const plainTag = new RegExp(
  '<(\\/?)(u|s|del|strong|b|em|i|span|mark)[ \\t]*>|<br[ \\t]*\\/?>',
  'iy',
)

/** 只识别工具栏使用的行内标签，禁止透传任意属性。
 * @param markdown 预览使用的 Markdown 解析器。
 */
export function installMarkdownColor(markdown: MarkdownIt) {
  markdown.inline.ruler.before(
    'html_inline',
    'saved_format',
    (state, silent) => {
      if (state.src[state.pos] !== '<') {
        return false
      }

      openingTag.lastIndex = plainTag.lastIndex = state.pos
      const opening = openingTag.exec(state.src)
      const match = opening || plainTag.exec(state.src)
      const tag = (opening?.[1] ?? match?.[2] ?? 'br').toLowerCase()
      const closing = !opening && match?.[1] === '/'

      if (
        !match ||
        state.pos + match[0].length > state.posMax ||
        (!closing &&
          (tag === 'span' || tag === 'mark') &&
          opening?.[2].toLowerCase() !== colorAttributes[tag])
      ) {
        return false
      }

      if (!silent) {
        const token = state.push(
          tag === 'br' ? 'hardbreak' : 'saved_format',
          tag,
          0,
        )

        token.content = match[0]

        token.info = closing ? '' : opening?.[4].toLowerCase() || tag
      }

      state.pos += match[0].length

      return true
    },
  )

  // 等 Markdown 的粗体、链接等配对完毕，再匹配同一层级的格式标签。
  markdown.inline.ruler2.after('fragments_join', 'saved_format', (state) => {
    const openings: Token[] = []

    for (const token of state.tokens) {
      if (token.nesting < 0) {
        while (
          openings.length &&
          openings[openings.length - 1].level > token.level
        ) {
          openings.pop()
        }
      }

      if (token.type !== 'saved_format') {
        continue
      }

      token.type = 'text'

      if (token.info) {
        openings.push(token)

        continue
      }

      const opening = openings[openings.length - 1]

      if (opening?.tag === token.tag && opening.level === token.level) {
        const tag = opening.tag

        openings.pop()

        opening.type = token.type = 'html_inline'

        opening.content =
          tag === 'span' || tag === 'mark'
            ? `<${tag} ${colorAttributes[tag]}="${opening.info}">`
            : `<${tag}>`

        token.content = `</${tag}>`
      }
    }

    return true
  })
}

/** 为已清理的颜色标签生成样式，样式值只接受六位十六进制颜色。
 * @param html 已通过清理的 Markdown 渲染结果。
 */
export function styleMarkdownColors(html: string) {
  return html.replace(
    new RegExp(
      '<(span data-text-color|mark data-background-color)="(#[0-9a-f]{6})">',
      'g',
    ),
    (_match, tag: string, color: string) => {
      const style = tag.startsWith('span')
        ? `color:${color}`
        : `background-color:${color};color:inherit`

      return `<${tag}="${color}" style="${style}">`
    },
  )
}
