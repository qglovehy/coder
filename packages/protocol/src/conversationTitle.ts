import type { RemoteConversation } from './remote'
import { splitCodexDesktopMessage } from './codexDesktopMessage'
import { skillReferences } from './skillReferences'

/** 从名称、预览或首条用户消息生成标题，排除附件元数据。
 * @param conversation 会话名称、预览和已转换的消息内容。
 * @param fallback 没有可读标题时展示的默认名称。
 */
export function conversationTitle(
  conversation:
    | (Partial<Pick<RemoteConversation, 'name' | 'turns'>> & {
        preview?: string
      })
    | null
    | undefined,
  fallback = '新会话',
): string {
  /** 清理附件和技能路径，将多行标题合为一行。
   * @param value 原始名称或消息文本。
   */
  function readableText(value: string | undefined): string {
    const source = value || ''
    const content = splitCodexDesktopMessage(source)

    if (
      !content.files.length &&
      source.startsWith('# Files mentioned by the user:')
    ) {
      return ''
    }

    let text = content.text
      .replace(
        new RegExp(
          '<coder_attachments\\b[\\s\\S]*?(?:<\\/coder_attachments>|$)',
          'g',
        ),
        '',
      )
      .replace(new RegExp('<\\/coder_attachments>', 'g'), '')

    for (const reference of skillReferences(text).reverse()) {
      text =
        text.slice(0, reference.start) +
        '$' +
        reference.name +
        text.slice(reference.end)
    }

    // 旧会话预览可能在技能路径中间截断。
    return text
      .replace(
        new RegExp(
          '\\[\\$([\\w.:-]+)\\]\\(<?(?:[a-z]:[/\\\\]|\\/|\\\\\\\\)[^\\r\\n)]*$',
          'i',
        ),
        '$$$1',
      )
      .replace(new RegExp('\\s+', 'g'), ' ')
      .trim()
  }

  for (const candidate of [conversation?.name, conversation?.preview]) {
    const title = readableText(candidate)

    if (title) {
      return title
    }
  }

  for (const turn of conversation?.turns || []) {
    const input = turn.items.find((item) => item.type === 'userMessage')

    if (input) {
      return (
        readableText(input.text).slice(0, 40) ||
        readableText(input.attachments?.[0]?.name).slice(0, 40) ||
        fallback
      )
    }
  }

  return fallback
}
