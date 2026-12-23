import type {
  RemoteInputQuestion,
  RemoteInputRequest,
} from '@coder/protocol/remote'

/** 验证 CLI 的结构化问题，不从普通 Markdown 猜测可选项。
 * @param id 原始 RPC 标识的字符串形式。
 * @param payload 原始提问参数。
 */
export function inputRequest(
  id: string,
  payload: {
    threadId: string
    turnId: string
    itemId?: string
    questions?: unknown
  },
): RemoteInputRequest {
  if (
    !payload.threadId ||
    !payload.turnId ||
    !payload.itemId ||
    !Array.isArray(payload.questions) ||
    !payload.questions.length ||
    payload.questions.length > 10
  ) {
    throw new Error('提问格式无效')
  }

  const ids = new Set<string>()
  const questions = payload.questions.map(
    (value: unknown): RemoteInputQuestion => {
      const question = value as RemoteInputQuestion

      if (
        !question ||
        typeof question.id !== 'string' ||
        !question.id ||
        ids.has(question.id) ||
        typeof question.question !== 'string' ||
        typeof question.header !== 'string'
      ) {
        throw new Error('问题标识或内容无效')
      }

      ids.add(question.id)

      if (
        question.options != null &&
        (!Array.isArray(question.options) ||
          question.options.length > 30 ||
          question.options.some(
            (option) =>
              !option ||
              typeof option.label !== 'string' ||
              !option.label ||
              typeof option.description !== 'string',
          ))
      ) {
        throw new Error('问题选项无效')
      }

      return {
        id: question.id,
        header: question.header,
        question: question.question,
        options: question.options,
        isOther: question.isOther === true,
        isSecret: question.isSecret === true,
        ...(question.multiSelect === true ? { multiSelect: true } : {}),
      }
    },
  )

  return {
    id,
    threadId: payload.threadId,
    turnId: payload.turnId,
    itemId: payload.itemId,
    questions,
  }
}

/** 只回答请求中真实存在的问题，允许规定的选项或自由输入。
 * @param request 仍在等待回答的原始请求。
 * @param input 手机提交的答案映射。
 */
export function inputAnswers(request: RemoteInputRequest, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('请选择或填写答案')
  }

  const source = input as Record<string, { answers?: unknown }>
  const result: Record<string, { answers: string[] }> = Object.create(null)

  if (Object.keys(source).length !== request.questions.length) {
    throw new Error('请完成所有问题')
  }

  for (const question of request.questions) {
    const answers = Object.prototype.hasOwnProperty.call(source, question.id)
      ? source[question.id]?.answers
      : undefined

    if (
      !Array.isArray(answers) ||
      answers.length > (question.multiSelect ? 30 : 1) ||
      new Set(answers).size !== answers.length ||
      answers.some(
        (answer) =>
          typeof answer !== 'string' || !answer.trim() || answer.length > 10000,
      )
    ) {
      throw new Error('请完成所有问题')
    }

    result[question.id] = { answers: [...answers] }
  }

  return result
}
