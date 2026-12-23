import { Extension } from '@tiptap/core'
import { findDocumentEmphasis } from '../services/documentEmphasis'

export const NoteMarkdownCompatibility = Extension.create({
  name: 'noteMarkdownCompatibility',
  markdownTokenizer: {
    name: 'adjacentEmphasis',
    level: 'inline',
    /** Locate a possible emphasis delimiter without invoking a second lexer.
     * @param source The remaining inline source.
     */
    start(source) {
      return findDocumentEmphasis(source)?.index ?? -1
    },
    /** Read emphasis ending in punctuation or spaces before adjacent prose.
     * @param source The remaining Markdown inline source.
     * @param _tokens Previously parsed inline tokens.
     * @param lexer Inline lexer for the marked text.
     */
    tokenize(source, _tokens, lexer) {
      const match = findDocumentEmphasis(source, true)

      if (!match) {
        return
      }
      const { raw, width, content, space } = match
      const children = lexer.inlineTokens(content)
      const marked = {
        type: width === 1 ? 'em' : 'strong',
        tokens: width === 3 ? [{ type: 'em', tokens: children }] : children,
      }

      return {
        raw,
        ...marked,
        ...(space && {
          type: 'adjacentEmphasis',
          tokens: [marked, { type: 'text', text: space }],
        }),
      }
    },
  },
})
