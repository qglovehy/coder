export interface SkillReference {
  name: string
  path: string
  start: number
  end: number
}

/** 解析显式技能文件引用，保留原文位置并兼容 Windows 路径中的空格和括号。
 * @param text 用户输入或会话历史中的原始文字。
 */
export function skillReferences(text: string): SkillReference[] {
  const references: SkillReference[] = []
  const pattern = new RegExp('\\[\\$([^\\]\\r\\n]+)\\]\\(', 'g')

  for (const match of text.matchAll(pattern)) {
    const start = match.index! + match[0].length
    const angled = text[start] === '<'
    let end = start
    let depth = 1

    for (
      ;
      end < text.length && !new RegExp('[\\r\\n]').test(text[end]);
      end++
    ) {
      if (angled) {
        if (text[end] === '>' && text[end + 1] === ')') {
          end++

          depth = 0

          break
        }
      } else if (text[end] === '(') {
        depth++
      } else if (text[end] === ')' && --depth === 0) {
        break
      }
    }

    const path = angled
      ? text.slice(start + 1, end - 1)
      : text.slice(start, end)

    if (
      depth === 0 &&
      new RegExp('^(?:[a-z]:[/\\\\]|\\/|\\\\\\\\)', 'i').test(path) &&
      new RegExp('[/\\\\]SKILL\\.md$', 'i').test(path)
    ) {
      references.push({
        name: match[1],
        path,
        start: match.index!,
        end: end + 1,
      })
    }
  }

  return references
}
