import { inputRequest, inputAnswers } from '../services/UserInput'
import { acpObject, type AcpFrame } from './AcpProcess'

/** Convert ACP forms to the existing question cards and preserve schema values privately.
 * @param id Public question request identifier.
 * @param params ACP elicitation request.
 * @param threadId Owned remote conversation.
 * @param turnId Running remote turn.
 */
export function acpQuestion(
  id: string,
  params: AcpFrame,
  threadId: string,
  turnId: string,
) {
  if (params.mode !== 'form') {
    throw new Error('当前只支持会话内表单提问')
  }

  const properties = Object.entries(
    acpObject(acpObject(params.requestedSchema).properties),
  )
  const fields = properties.map(([key, value]) => {
    const schema = acpObject(value)
    const source = schema.type === 'array' ? acpObject(schema.items) : schema
    const choices =
      schema.type === 'boolean'
        ? [
            { label: '是', value: true, description: '' },
            { label: '否', value: false, description: '' },
          ]
        : (Array.isArray(source.oneOf)
            ? source.oneOf
            : Array.isArray(source.anyOf)
              ? source.anyOf
              : Array.isArray(source.enum)
                ? source.enum.map((value) => ({ const: value }))
                : []
          )
            .map(acpObject)
            .map((option) => ({
              label: String(option.title || option.const || ''),
              value: option.const,
              description: String(option.description || ''),
            }))
            .filter((option) => option.label)

    if (
      !['string', 'array', 'boolean', 'number', 'integer'].includes(
        String(schema.type),
      ) ||
      (schema.type === 'array' && !choices.length)
    ) {
      throw new Error('当前提问字段格式尚不支持')
    }

    return { key, schema, choices }
  })
  const request = inputRequest(id, {
    threadId,
    turnId,
    itemId: String(params.toolCallId || id),
    questions: fields.map(({ key, schema, choices }) => ({
      id: key,
      header: String(schema.title || key),
      question: [
        String(schema.title || params.message || key),
        String(schema.description || ''),
      ]
        .filter(Boolean)
        .join('\n'),
      multiSelect: schema.type === 'array',
      options: choices.map(({ label, description }) => ({
        label,
        description,
      })),
      isOther: !choices.length,
    })),
  })

  return {
    request,
    answer: (input: unknown): AcpFrame => {
      const answers = inputAnswers(request, input)

      if (
        request.questions.every(
          (question) => !answers[question.id].answers.length,
        )
      ) {
        return { action: 'decline' }
      }

      const content: AcpFrame = {}

      for (const { key, schema, choices } of fields) {
        const submitted = answers[key].answers

        if (!submitted.length) {
          throw new Error('请完成所有问题或跳过整组问题')
        }

        if (choices.length) {
          const values = submitted.map((label) => {
            const selected = choices.find((option) => option.label === label)

            if (!selected) {
              throw new Error('请选择 CLI 提供的有效选项')
            }

            return selected.value
          })

          if (
            schema.type === 'array' &&
            (values.length < Number(schema.minItems || 0) ||
              values.length > Number(schema.maxItems || 30))
          ) {
            throw new Error('所选项数量不符合提问要求')
          }

          content[key] = schema.type === 'array' ? values : values[0]
        } else if (schema.type === 'number' || schema.type === 'integer') {
          const value = Number(submitted[0])

          if (
            !Number.isFinite(value) ||
            (schema.type === 'integer' && !Number.isInteger(value)) ||
            (typeof schema.minimum === 'number' && value < schema.minimum) ||
            (typeof schema.maximum === 'number' && value > schema.maximum)
          ) {
            throw new Error('请输入符合要求的数字')
          }

          content[key] = value
        } else {
          content[key] = submitted[0]
        }
      }

      return { action: 'accept', content }
    },
  }
}
