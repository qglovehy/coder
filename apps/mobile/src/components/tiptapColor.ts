import { Mark } from '@tiptap/core'

/** Normalize the hex colors supported by the toolbar and stored rich text.
 * @param value Color supplied by the toolbar, HTML, or saved content.
 */
export function hexColor(value: unknown) {
  return typeof value === 'string' &&
    new RegExp('^#[0-9a-f]{6}$', 'i').test(value)
    ? value.toLowerCase()
    : undefined
}

/** Create a color mark with a safe inline representation for existing documents.
 * @param name Mark name used by toolbar commands.
 * @param tag HTML tag used in stored text.
 * @param attribute Color attribute recognized by the editor.
 * @param property CSS property applied when displaying the mark.
 */
function colorMark(
  name: string,
  tag: string,
  attribute: string,
  property: string,
) {
  const opening = new RegExp(`^<${tag} ${attribute}="(#[0-9a-f]{6})">`, 'i')
  const closing = '</' + tag + '>'

  return Mark.create({
    name,
    addAttributes: () => ({ color: { default: null, rendered: false } }),
    parseHTML: () => [
      {
        tag: `${tag}[${attribute}]`,
        getAttrs: (element) => {
          const color = hexColor(element.getAttribute(attribute))

          return color ? { color } : false
        },
      },
    ],
    renderHTML: ({ mark }) => {
      const color = hexColor(mark.attrs.color)

      return color
        ? [tag, { [attribute]: color, style: `${property}: ${color}` }, 0]
        : ['span', 0]
    },
    renderMarkdown: (node, helpers) => {
      const color = hexColor(node.attrs?.color)
      const children = helpers.renderChildren(node)

      return color
        ? `<${tag} ${attribute}="${color}">${children}${closing}`
        : children
    },
    markdownTokenizer: {
      name,
      level: 'inline',
      start: `<${tag} ${attribute}=`,
      tokenize: (src, _tokens, lexer) => {
        const match = opening.exec(src)
        const end = match ? src.indexOf(closing, match[0].length) : -1

        if (!match || end < 0) {
          return undefined
        }
        const text = src.slice(match[0].length, end)

        return {
          type: name,
          raw: src.slice(0, end + closing.length),
          color: hexColor(match[1]),
          tokens: lexer.inlineTokens(text),
        }
      },
    },
    parseMarkdown: (token, helpers) =>
      helpers.applyMark(name, helpers.parseInline(token.tokens ?? []), {
        color: token.color,
      }),
  })
}

export const TextColor = colorMark(
  'textColor',
  'span',
  'data-text-color',
  'color',
)
export const BackgroundColor = colorMark(
  'backgroundColor',
  'mark',
  'data-background-color',
  'background-color',
)
