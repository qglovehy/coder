export type FeatureValue = string | number | boolean
type Parameter = {
  description: string
  optional?: boolean
} & (
  | {
      type: 'string'
      enum?: readonly string[]
      maxLength?: number
      allowEmpty?: boolean
    }
  | { type: 'number'; minimum?: number; maximum?: number }
  | { type: 'boolean' }
)
export type Parameters = Record<string, Parameter>

type Value<P extends Parameter> = P extends {
  type: 'string'
  enum: readonly (infer E)[]
}
  ? E
  : P extends { type: 'string' }
    ? string
    : P extends { type: 'number' }
      ? number
      : boolean

export type FeatureArgs<P extends Parameters> = {
  readonly [K in keyof P as P[K] extends { optional: true } ? never : K]: Value<
    P[K]
  >
} & {
  readonly [
    K in keyof P as P[K] extends { optional: true } ? K : never
  ]?: Value<P[K]>
}

export interface FeatureDefinition<P extends Parameters = Parameters> {
  id: string
  title: string
  purpose: string
  scenario: string
  effect: 'read' | 'change' | 'destructive'
  parameters: P
  example: FeatureArgs<P>
}

export type FeatureErrorCode =
  | 'invalid_definition'
  | 'duplicate'
  | 'invalid_call'
  | 'unavailable'
  | 'stale'
  | 'consumed'
  | 'cancelled'
export class FeatureError extends Error {
  readonly code: FeatureErrorCode
  /** 用稳定的错误码区分参数、权限和执行状态。
   * @param code 失败类别。
   * @param message 给调用方的原因，不含参数值。
   */
  constructor(code: FeatureErrorCode, message: string) {
    super(message)

    this.name = 'FeatureError'

    this.code = code
  }
}

/** 仅接受普通 JSON 对象。
 * @param value 待检查的调用或参数。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  )
}

const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim()

/** 使目录示例和真实调用使用完全相同的参数规则。
 * @param fields 注册时声明的参数。
 * @param input 待校验的 JSON 参数。
 */
export function validateArgs(fields: Parameters, input: unknown) {
  if (
    !isRecord(input) ||
    Object.keys(input).some(
      (key) => !Object.prototype.hasOwnProperty.call(fields, key),
    )
  ) {
    throw new FeatureError('invalid_call', '参数格式无效或含未声明字段')
  }
  const args: Record<string, FeatureValue> = {}

  for (const [key, field] of Object.entries(fields)) {
    if (field.optional && !Object.prototype.hasOwnProperty.call(input, key)) {
      continue
    }
    const value = input[key]

    if (
      !Object.prototype.hasOwnProperty.call(input, key) ||
      !(
        (field.type === 'boolean' && typeof value === 'boolean') ||
        (field.type === 'string' &&
          typeof value === 'string' &&
          (field.allowEmpty || !!value.trim()) &&
          value.length <= (field.maxLength ?? Infinity) &&
          (!field.enum || field.enum.includes(value))) ||
        (field.type === 'number' &&
          typeof value === 'number' &&
          Number.isFinite(value) &&
          value >= (field.minimum ?? -Infinity) &&
          value <= (field.maximum ?? Infinity))
      )
    ) {
      throw new FeatureError('invalid_call', '请检查参数 ' + key)
    }

    args[key] = value
  }

  return Object.freeze(args)
}

/** 注册时检查说明、参数约束及示例，仅复制公开字段。
 * @param source 业务模块提供的功能描述。
 */
export function snapshotDefinition(
  source: FeatureDefinition,
): FeatureDefinition {
  const { id, title, purpose, scenario, effect, parameters, example } = source
  const invalid = () =>
    new FeatureError('invalid_definition', '功能说明、参数或示例无效')

  if (
    ![id, title, purpose, scenario].every(nonempty) ||
    !new RegExp('^[a-z][\\w-]*(\\.[a-z][\\w-]*)+$').test(id) ||
    !['read', 'change', 'destructive'].includes(effect) ||
    !isRecord(parameters)
  ) {
    throw invalid()
  }
  const fields: Parameters = {}

  for (const [key, field] of Object.entries(parameters)) {
    if (
      !new RegExp('^[a-zA-Z]\\w*$').test(key) ||
      Object.prototype.hasOwnProperty.call(Object.prototype, key) ||
      !field ||
      !nonempty(field.description) ||
      (field.optional !== undefined && typeof field.optional !== 'boolean')
    ) {
      throw invalid()
    }
    const { type, description, optional } = field

    if (type === 'string') {
      const { maxLength, enum: choices, allowEmpty } = field

      if (
        (allowEmpty !== undefined && typeof allowEmpty !== 'boolean') ||
        (maxLength !== undefined &&
          (!Number.isSafeInteger(maxLength) || maxLength < 1)) ||
        (choices !== undefined &&
          (!Array.isArray(choices) ||
            !choices.length ||
            choices.some(
              (x) => !nonempty(x) || x.length > (maxLength ?? Infinity),
            )))
      ) {
        throw invalid()
      }

      fields[key] = {
        type,
        description,
        optional,
        maxLength,
        ...(allowEmpty && { allowEmpty }),
        enum: choices && Object.freeze([...choices]),
      }
    } else if (type === 'number') {
      const { minimum, maximum } = field

      if (
        (minimum !== undefined && !Number.isFinite(minimum)) ||
        (maximum !== undefined && !Number.isFinite(maximum)) ||
        (minimum ?? -Infinity) > (maximum ?? Infinity)
      ) {
        throw invalid()
      }

      fields[key] = { type, description, optional, minimum, maximum }
    } else if (type === 'boolean') {
      fields[key] = { type, description, optional }
    } else {
      throw invalid()
    }

    Object.freeze(fields[key])
  }

  try {
    return Object.freeze({
      id,
      title,
      purpose,
      scenario,
      effect,
      parameters: Object.freeze(fields),
      example: validateArgs(fields, example),
    })
  } catch {
    throw invalid()
  }
}
