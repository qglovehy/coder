import { skillReferences } from '@coder/protocol/skillReferences'

/** 提取输入框正文及技能标签，保留提交所需的原始引用。
 * @param draft 草稿或历史消息中的完整文本。
 */
export function splitComposerDraft(draft: string) {
  const references = skillReferences(draft)
  let prefix = ''
  let text = ''
  let offset = 0

  for (const reference of references) {
    text += draft.slice(offset, reference.start)

    prefix += draft.slice(reference.start, reference.end) + ' '

    // 菜单插入引用时追加一个空格，将这个分隔符和引用一起隐藏。
    offset = reference.end + (draft[reference.end] === ' ' ? 1 : 0)
  }

  return { references, prefix, text: text + draft.slice(offset) }
}
