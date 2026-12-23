import {
  FeatureError,
  isRecord,
  snapshotDefinition,
  validateArgs,
  type FeatureArgs,
  type FeatureDefinition,
  type FeatureValue,
  type Parameters,
} from './schema'

export {
  FeatureError,
  type FeatureArgs,
  type FeatureDefinition,
  type FeatureErrorCode,
  type FeatureValue,
  type Parameters,
} from './schema'

export interface FeatureCall {
  readonly id: string
  readonly args: Readonly<Record<string, FeatureValue>>
}

export interface FeatureHost {
  /** 当前连接、用户和工作区的本地版本标识。失效时返回 null。 */
  scope: () => string | null
  /** 根据当前用户权限、客户端能力和操作目标判断能否使用。目录查询时不传参数。 */
  allowed: (feature: FeatureDefinition, args?: FeatureCall['args']) => boolean
  /** 由宿主展示实际目标和影响，模型不能提供确认结果。 */
  confirm: (feature: FeatureDefinition, call: FeatureCall) => Promise<boolean>
}

type Result =
  FeatureValue | null | readonly Result[] | { readonly [key: string]: Result }
type Handler = (args: FeatureCall['args']) => Result | Promise<Result>
interface Entry {
  definition: FeatureDefinition
  run: Handler
}

/** 每个工作区各自创建一个实例，无全局注册和自动执行。
 * @param host 当前客户端提供的上下文、权限检查与用户确认。
 */
export function createFeatureCatalog(host: FeatureHost) {
  const entries = new Map<string, Entry>()

  /** 注册一个业务入口，返回只移除本次绑定的清理函数。
   * @param definition 可公开给小R的说明与参数。
   * @param run 调用当前业务函数，失败时抛出错误。
   */
  function register<const P extends Parameters>(
    definition: FeatureDefinition<P>,
    run: (args: FeatureArgs<P>) => Result | Promise<Result>,
  ) {
    const data = snapshotDefinition(definition)

    if (entries.has(data.id)) {
      throw new FeatureError('duplicate', '功能已注册 ' + data.id)
    }

    if (typeof run !== 'function') {
      throw new FeatureError('invalid_definition', '缺少执行入口')
    }
    const entry: Entry = { definition: data, run: run as Handler }

    entries.set(data.id, entry)

    return () => {
      if (entries.get(data.id) === entry) {
        entries.delete(data.id)
      }
    }
  }

  /** 小R按用途、场景或名称检索，不导出内部处理函数。
   * @param query 关键词，空字符串列出全部可用功能。
   */
  function list(query = '') {
    if (!host.scope()) {
      return []
    }
    const keyword = query.trim().toLowerCase()

    return Array.from(entries.values(), (entry) => entry.definition).filter(
      (item) =>
        host.allowed(item) === true &&
        [item.id, item.title, item.purpose, item.scenario].some((text) =>
          text.toLowerCase().includes(keyword),
        ),
    )
  }

  /** 将模型的 JSON 请求转换为只能由宿主执行一次的操作。
   * @param input 仅允许 id 和 args 两个字段。
   */
  function prepare(input: unknown) {
    if (
      !isRecord(input) ||
      Object.keys(input).length !== 2 ||
      !Object.prototype.hasOwnProperty.call(input, 'id') ||
      !Object.prototype.hasOwnProperty.call(input, 'args') ||
      typeof input.id !== 'string'
    ) {
      throw new FeatureError('invalid_call', '需要功能标识和参数')
    }
    const entry = entries.get(input.id)
    const scope = host.scope()

    if (!scope || !entry || host.allowed(entry.definition) !== true) {
      throw new FeatureError('unavailable', '当前不可使用该功能')
    }
    const { definition, run } = entry
    const call = Object.freeze({
      id: definition.id,
      args: validateArgs(definition.parameters, input.args),
    })
    const check = () => {
      if (host.scope() !== scope || entries.get(call.id) !== entry) {
        throw new FeatureError('stale', '操作环境已改变，请重新发起')
      }

      if (host.allowed(definition, call.args) !== true) {
        throw new FeatureError('unavailable', '无权执行或目标不可用')
      }
    }

    check()
    let used = false
    const execute = async () => {
      if (used) {
        throw new FeatureError('consumed', '该操作已处理')
      }

      used = true

      check()

      if (definition.effect !== 'read') {
        if ((await host.confirm(definition, call)) !== true) {
          throw new FeatureError('cancelled', '操作未确认')
        }

        check()
      }

      return run(call.args)
    }

    return Object.freeze({ definition, call, execute })
  }

  return { register, list, prepare }
}
