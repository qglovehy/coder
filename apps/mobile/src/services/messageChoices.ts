import MarkdownIt from 'markdown-it'
import type { RemoteInputQuestion, RemoteItem } from '../types/protocol'

export interface MessageChoice {
  question: string
  options: string[]
  before: string
  after: string
}

const markdown = new MarkdownIt({ html: false })
const labelTypes = new Set([
  'text',
  'strong_open',
  'strong_close',
  'em_open',
  'em_close',
  's_open',
  's_close',
])

const replyInstruction = new RegExp(
  '(?:^|[\\n。！？.!?，,；;])\\s*(?:请(?:选|挑选|确认|回答|回复)|(?:please\\s+)?(?:choose|select|pick)\\s+|please\\s+(?:confirm|reply|answer)\\b)',
  'i',
)
const chineseChoiceQuestion = new RegExp(
  '(?:是否|要不要|还是|哪(?:一|个|些|项|种|款|边|里|套|段|步)|希望|倾向)[^\\n。！？.!?]*[？?]',
)
const englishChoiceQuestion = new RegExp(
  '(?:^|[\\n。！？.!?])\\s*(?:which|(?:(?:what|where|when|how)\\s+)?(?:should|shall)\\s+(?:i|we)|(?:do|would)\\s+you\\s+(?:want|prefer|like))\\b[^\\n.!?]*\\?',
  'i',
)

/** 判断问题是否在邀请用户选择、确认或回复，忽略引用中的例句。
 * @param text 段落中的普通文本，保留换行。
 */
function isChoicePrompt(text: string): boolean {
  const prompt = text.replace(
    new RegExp('“[^”]*”|「[^」]*」|『[^』]*』|"[^"\\n]*"', 'g'),
    ' ',
  )

  return (
    replyInstruction.test(prompt) ||
    chineseChoiceQuestion.test(prompt) ||
    englishChoiceQuestion.test(prompt)
  )
}

/** 按 Markdown 结构提取明确邀请用户作答的简短选项，保留前后说明。
 * @param text 助手已完成的 Markdown 正文。
 */
export function parseMessageChoice(text: string): MessageChoice | null {
  return parseChoice(text, false)
}

/** 只对异步工具生成的完整问答段落放宽问句措辞。
 * @param text 单段 Markdown。
 * @param asyncPrompt 旧代理转发的异步工具消息。
 */
function parseChoice(text: string, asyncPrompt: boolean): MessageChoice | null {
  const lines = text.replace(new RegExp('\\r\\n?', 'g'), '\n').split('\n')
  const tokens = markdown.parse(lines.join('\n'), {})

  for (let index = tokens.length - 1; index >= 3; index--) {
    const list = tokens[index]

    if (
      list.level !== 0 ||
      !['bullet_list_open', 'ordered_list_open'].includes(list.type)
    ) {
      continue
    }
    const question = tokens[index - 2]
    const paragraph = tokens[index - 3]

    if (
      paragraph.type !== 'paragraph_open' ||
      question.type !== 'inline' ||
      !paragraph.map ||
      !list.map ||
      !question.children
    ) {
      continue
    }
    const prompt = question.children
      .filter((child) =>
        ['text', 'softbreak', 'hardbreak'].includes(child.type),
      )
      .map((child) => (child.type === 'text' ? child.content : '\n'))
      .join('')

    if (
      !isChoicePrompt(prompt) &&
      !(asyncPrompt && new RegExp('[？?]').test(prompt))
    ) {
      continue
    }
    const options: string[] = []
    let cursor = index + 1

    while (tokens[cursor]?.type === 'list_item_open') {
      const content = tokens[cursor + 2]

      if (
        tokens[cursor + 1]?.type !== 'paragraph_open' ||
        content?.type !== 'inline' ||
        tokens[cursor + 3]?.type !== 'paragraph_close' ||
        tokens[cursor + 4]?.type !== 'list_item_close' ||
        !content.children?.length ||
        content.children.some((child) => !labelTypes.has(child.type))
      ) {
        return null
      }
      const label = content.children
        .map((child) => child.content)
        .join('')
        .trim()

      if (
        !label ||
        label.length > 120 ||
        new RegExp('[<>`]').test(label) ||
        options.includes(label)
      ) {
        return null
      }

      options.push(label)

      cursor += 5
    }

    if (
      options.length < 2 ||
      options.length > 6 ||
      tokens[cursor]?.type !== list.type.replace('_open', '_close')
    ) {
      return null
    }

    return {
      question: question.content
        .replace(new RegExp('\\*\\*|__', 'g'), '')
        .trim(),
      options,
      before: lines.slice(0, paragraph.map[0]).join('\n').trim(),
      after: lines.slice(list.map[1]).join('\n').trim(),
    }
  }

  return null
}

/** 旧代理仅保留工具调用标识和正文，每题之间以空行分隔。
 * @param item 原始助手消息。
 */
function legacyQuestions(item: RemoteItem): RemoteItem['asyncQuestions'] {
  if (!item.id.startsWith('call_')) {
    return
  }

  const questions = []

  for (const block of item.text.trim().split(new RegExp('\\r?\\n\\r?\\n'))) {
    const choice = parseChoice(block, true)

    if (!choice || choice.before || choice.after) {
      return
    }

    questions.push({ title: choice.question, options: choice.options })
  }

  return questions
}

/** 将助手随消息提出的问题转成同一张答题卡，保留普通 Markdown 的前后说明。
 * @param item 已结束输出的助手消息。
 */
export function messageQuestionGroup(item: RemoteItem) {
  const questions = item.asyncQuestions || legacyQuestions(item)
  const choice = questions?.length ? null : parseMessageChoice(item.text)
  const entries = choice
    ? [{ title: choice.question, options: choice.options }]
    : questions

  if (!entries?.length) {
    return null
  }

  return {
    before: choice?.before || '',
    after: choice?.after || '',
    questions: entries.map(
      ({ title, options }, index): RemoteInputQuestion => ({
        id: 'choice_' + index,
        header: '问题',
        question: title,
        isOther: true,
        options: options?.map((label) => ({ label, description: '' })),
      }),
    ),
  }
}

/** 提供提问选项的简洁读取接口。
 * @param text 助手已完成的 Markdown 正文。
 */
export function messageChoices(text: string): string[] {
  return parseMessageChoice(text)?.options || []
}
