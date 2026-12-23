import { acpObject, type AcpFrame } from '../acp/AcpProcess'
import { inputAnswers, inputRequest } from '../services/UserInput'

/** 将 Grok 原生提问接到现有问题卡片，答案按官方协议以问题文本为键。
 * @param id 手机可见的请求标识。
 * @param params Grok 反向请求参数。
 * @param threadId 当前代理会话。
 * @param turnId 当前执行轮次。
 */
export function grokQuestion(
  id: string,
  params: AcpFrame,
  threadId: string,
  turnId: string,
) {
  const source = Array.isArray(params.questions)
    ? params.questions.map(acpObject)
    : []

  if (
    new Set(source.map((question) => question.question)).size !== source.length
  ) {
    throw new Error('Grok 返回了重复的问题')
  }
  const request = inputRequest(id, {
    threadId,
    turnId,
    itemId: String(params.toolCallId || id),
    questions: source.map((question, index) => ({
      id: String(index),
      header: '问题',
      question: question.question,
      multiSelect:
        question.multiSelect === true || question.multi_select === true,
      isOther: true,
      options: Array.isArray(question.options)
        ? question.options.map(acpObject).map((option) => ({
            label: option.label,
            description: [option.description, option.preview]
              .filter((value) => typeof value === 'string' && value)
              .join('\n\n'),
          }))
        : [],
    })),
  })

  return {
    request,
    cancel: () => ({ outcome: 'cancelled' }),
    answer: (value: unknown): AcpFrame => {
      const validated = inputAnswers(request, value)
      const answers: Record<string, string[]> = Object.create(null)
      const annotations: Record<string, { notes?: string; preview?: string }> =
        Object.create(null)

      for (const question of request.questions) {
        const values = validated[question.id].answers

        if (!values.length) {
          continue
        }
        const rawOptions = source[Number(question.id)].options
        const options = Array.isArray(rawOptions)
          ? rawOptions.map(acpObject)
          : []
        const selected = values.filter((answer) =>
          options.some((option) => option.label === answer),
        )
        const notes = values
          .filter((answer) => !selected.includes(answer))
          .join('\n')
        const preview =
          selected.length === 1
            ? options.find((option) => option.label === selected[0])?.preview
            : undefined

        answers[question.question] = selected.length ? selected : ['Other']

        if (notes || typeof preview === 'string') {
          annotations[question.question] = {
            ...(notes ? { notes } : {}),
            ...(typeof preview === 'string' ? { preview } : {}),
          }
        }
      }

      return Object.keys(answers).length
        ? { outcome: 'accepted', answers, annotations }
        : { outcome: 'cancelled' }
    },
  }
}
