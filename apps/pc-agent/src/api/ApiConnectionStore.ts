import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import { modelCliType, matchesModelType } from './discovery'
import { apiUsageEndpoint } from './usageEndpoint'
import {
  isApiProvider,
  isApiCliType,
  localModelProtocols,
  type ApiConnection,
  type ApiConnectionsSnapshot,
} from '@coder/protocol/apiConnections'

export interface StoredApiConnection extends Omit<
  ApiConnection,
  'keyConfigured'
> {
  apiKey: string
}

/** 保存多条接入配置，返回网页的数据始终不含 Key。 */
export class ApiConnectionStore {
  private revision = 0
  private connections: StoredApiConnection[] = []

  /** 从电脑私有目录读取配置，损坏记录明确报错。
   * @param file 私有配置文件的绝对路径，测试可替换。
   */
  constructor(
    readonly file = join(privateConfigDirectory(), 'api-connections.json'),
  ) {
    if (existsSync(file)) {
      let saved

      try {
        saved = JSON.parse(readFileSync(file, 'utf8'))
      } catch {
        throw new Error('API 接入配置文件损坏，请检查电脑私有配置')
      }

      if (
        !saved ||
        saved.schema !== 1 ||
        !Number.isSafeInteger(saved.revision) ||
        saved.revision < 0 ||
        !Array.isArray(saved.connections) ||
        saved.connections.length > 100
      ) {
        throw new Error('API 接入配置文件损坏，请检查电脑私有配置')
      }

      this.connections = saved.connections.map((value: unknown) =>
        this.validate(value),
      )

      if (
        new Set(this.connections.map((value) => value.id)).size !==
        this.connections.length
      ) {
        throw new Error('API 接入配置标识重复')
      }

      this.revision = saved.revision
    }
  }

  /** 返回不含密钥的配置列表和并发版本号。 */
  list(): ApiConnectionsSnapshot {
    return {
      revision: this.revision,
      connections: this.connections.map(
        ({
          id,
          name,
          type,
          baseUrl,
          model,
          usageUrl,
          kind,
          localProtocol,
          contextWindow,
          apiKey,
        }) => ({
          id,
          name,
          type,
          baseUrl,
          model,
          ...(usageUrl ? { usageUrl } : {}),
          ...(kind ? { kind, localProtocol, contextWindow } : {}),
          keyConfigured: Boolean(apiKey),
        }),
      ),
    }
  }

  /** 读取工作进程启动所需的单条完整配置。
   * @param id 已校验的接入标识。
   */
  get(id: unknown) {
    const value = this.connections.find((item) => item.id === id)

    if (!value) {
      throw new Error('接入不存在或已删除，请刷新列表')
    }

    return { ...value }
  }

  /** 校验字符串、地址及类型，不将用户提交的内容写入错误消息。
   * @param input 未验证的接入配置。
   * @param previous 修改时保留的密钥。
   */
  private validate(
    input: unknown,
    previous?: StoredApiConnection,
  ): StoredApiConnection {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('接入配置格式无效')
    }
    const value = input as Record<string, unknown>
    const text = (key: string, maximum: number) => {
      const field = value[key]

      if (
        typeof field !== 'string' ||
        !field.trim() ||
        field.length > maximum ||
        new RegExp('\\p{Cc}', 'u').test(field)
      ) {
        throw new Error('请填写有效的名称、服务地址、模型和 API Key')
      }

      return field.trim()
    }
    const type = value.type
    const local = value.kind === 'local'
    const contextWindow = value.contextWindow ?? previous?.contextWindow

    if (
      contextWindow !== undefined &&
      (!local ||
        !Number.isSafeInteger(contextWindow) ||
        Number(contextWindow) < 4096 ||
        Number(contextWindow) > 2097152)
    ) {
      throw new Error('本地上下文窗口须为 4096 至 2097152 的整数')
    }

    if (value.kind !== undefined && !local) {
      throw new Error('接入类别无效')
    }

    if (previous && previous.kind !== value.kind) {
      throw new Error('已有接入不能更改类别，请新建接入')
    }

    if (!isApiCliType(type) || !isApiProvider(value.id)) {
      throw new Error('接入类型或标识无效')
    }

    const localProtocol = local
      ? localModelProtocols[type].find(
          (protocol) => protocol === value.localProtocol,
        )
      : undefined

    if (local && !localProtocol) {
      throw new Error('所选 CLI 不支持此接口协议，请重新选择')
    }

    if (previous && type !== previous.type) {
      throw new Error('已有接入不能更改 CLI 类型，请新建接入以保留原会话')
    }
    let url: URL

    try {
      url = new URL(text('baseUrl', 2048))
    } catch {
      throw new Error('服务地址无效，请填写完整的 HTTPS 地址')
    }

    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (!local &&
        url.protocol === 'http:' &&
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    ) {
      throw new Error(
        local
          ? '服务地址须为 HTTP 或 HTTPS，不能包含账号、密钥或查询参数'
          : '远程服务必须使用 HTTPS，地址不能包含账号、密钥或查询参数',
      )
    }

    if (
      local &&
      type === 'gemini' &&
      url.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    ) {
      throw new Error(
        'Gemini CLI 只允许本机地址使用 HTTP，其他地址请使用 HTTPS',
      )
    }

    const apiKey =
      local && value.clearApiKey === true && !value.apiKey
        ? ''
        : (value.apiKey === '' || value.apiKey === undefined) && previous
          ? previous.apiKey
          : local && (value.apiKey === '' || value.apiKey === undefined)
            ? ''
            : text('apiKey', 8192)

    if (new RegExp('\\s').test(apiKey)) {
      throw new Error('API Key 不能包含空白字符')
    }
    const model = text('model', 200)
    const modelType = modelCliType(model)

    if (!local && modelType && !matchesModelType(type, modelType)) {
      throw new Error('模型名称与所选模型类型不一致，请检查更多设置')
    }
    const usageUrl = value.usageUrl

    if (!local) {
      apiUsageEndpoint(url.href, usageUrl)
    }

    return {
      id: value.id,
      type,
      name: text('name', 80),
      baseUrl: url.href.replace(new RegExp('\\/$'), ''),
      model,
      apiKey,
      ...(local
        ? {
            kind: 'local' as const,
            localProtocol,
            ...(contextWindow !== undefined
              ? { contextWindow: contextWindow as number }
              : {}),
          }
        : {}),
      ...(!local && typeof usageUrl === 'string' && usageUrl.trim()
        ? { usageUrl: usageUrl.trim() }
        : {}),
    }
  }

  /** 原子提交配置；写入失败时不推进内存状态。
   * @param connections 新配置列表。
   */
  private commit(connections: StoredApiConnection[]) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const temporary = this.file + '.' + randomUUID() + '.next'

    try {
      writeFileSync(
        temporary,
        JSON.stringify(
          { schema: 1, revision: this.revision + 1, connections },
          null,
          2,
        ) + '\n',
        { mode: 0o600, flag: 'wx' },
      )

      renameSync(temporary, this.file)
    } finally {
      rmSync(temporary, { force: true })
    }

    this.connections = connections

    this.revision++

    return this.list()
  }

  /** 新增或修改接入，空白 Key 保留已有值，拒绝过期编辑。
   * @param input 已认证页面提交的字段及版本号。
   */
  save(input: unknown) {
    const value =
      input && typeof input === 'object'
        ? (input as Record<string, unknown>)
        : {}

    if (value.revision !== this.revision) {
      throw new Error('接入配置已被修改，请重新读取后再保存')
    }
    const previous = value.id === undefined ? undefined : this.get(value.id)

    if (!previous && this.connections.length >= 100) {
      throw new Error('最多保存 100 条接入配置')
    }
    const next = this.validate(
      {
        ...value,
        id: previous?.id || 'api-' + randomUUID().replaceAll('-', ''),
      },
      previous,
    )

    return {
      ...this.commit([
        ...this.connections.filter((item) => item.id !== next.id),
        next,
      ]),
      id: next.id,
    }
  }

  /** 仅移除配置；会话目录保留，避免删除用户历史。
   * @param id 已有接入标识。
   * @param revision 页面读取时的版本号。
   */
  remove(id: unknown, revision: unknown) {
    this.get(id)

    if (revision !== this.revision) {
      throw new Error('接入配置已被修改，请重新读取后再删除')
    }

    return this.commit(this.connections.filter((item) => item.id !== id))
  }
}
