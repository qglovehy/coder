import { createServer } from 'node:net'
import { miniMaxEfforts } from './modelEfforts'
import { fileURLToPath } from 'node:url'
import { privateConfigDirectory } from '../../../../config/local.mjs'
import {
  apiCliTypes,
  isApiProvider,
  isDownloadableCli,
  isImageModel,
  type ApiProvider,
} from '@coder/protocol/apiConnections'
import { CliUpdates } from '../services/CliUpdates'
import { ManagedCliService } from '../services/ManagedCliService'
import { ApiConnectionStore } from './ApiConnectionStore'
import {
  discoverApiConnection,
  modelCliType,
  matchesModelType,
} from './discovery'
import { directApiEnvironment } from './environment'
import { RemoteCliConnection } from '../websocket/RemoteCliConnection'
import { readApiUsage } from './usage'
import type { RemoteUsage } from '@coder/protocol/remote'
import { generateApiImages } from './imageGeneration'
import { generateMultimodalImages } from './multimodalImages'
import { readLocalModelCatalog, readLocalModels } from './localModels'

/** 按需启动各 Key 的独立 CLI，不在网页填写本机端口。 */
export class ApiConnections {
  readonly store: ApiConnectionStore
  private cliUpdates: CliUpdates
  private services = new Map<
    ApiProvider,
    { service: ManagedCliService; url: string }
  >()
  private pending = new Map<ApiProvider, Promise<string>>()
  private closed = false
  private changing = false
  private changingId?: ApiProvider
  private requests = new Map<ApiProvider, number>()
  private usageRequests = new Map<ApiProvider, Promise<RemoteUsage>>()

  /** 复用电脑入口的认证口令，服务与密钥保留在私有目录。
   * @param environment 主代理已有的可执行程序与配置环境。
   * @param token 手机与内部服务共用的连接口令。
   * @param parentPort 原代理公开端口。
   * @param store 可替换的私有存储，供测试使用。
   */
  constructor(
    private environment: NodeJS.ProcessEnv,
    private token: string,
    private parentPort: number,
    store = new ApiConnectionStore(),
  ) {
    this.store = store

    this.cliUpdates = new CliUpdates(privateConfigDirectory(environment))
  }

  /** 返回当前可用接入标识。 */
  providers() {
    return this.store
      .list()
      .connections.filter(({ model }) => !isImageModel(model))
      .map(({ id }) => id)
  }

  /** 调用专用图片接入，密钥始终留在电脑端。
   * @param prompt 图像描述。
   * @param count 请求张数。
   * @param reference 可选参考图，只在请求图片编辑时提供。
   */
  generateImages(
    prompt: string,
    count: number,
    reference?: { bytes: Buffer; mime: string },
  ) {
    const connection = this.store
      .list()
      .connections.find(({ model }) => isImageModel(model))

    if (!connection) {
      throw new Error('请先在 API 接入中填写图片服务地址、模型和 API Key')
    }

    return this.run(connection.id, () =>
      generateApiImages(
        this.store.get(connection.id),
        prompt,
        count,
        undefined,
        reference,
      ),
    )
  }

  /** 用 AI 格式化选中的 API 接入生成正文图片。
   * @param modelId 模型目录中固定到具体模型的标识。
   * @param prompt 图片描述。
   * @param count 请求张数。
   * @param reference 可选参考图。
   * @param signal 编辑器断开连接时取消请求。
   */
  async generateEditorImages(
    modelId: string,
    prompt: string,
    count: number,
    reference: { bytes: Buffer; mime: string } | undefined,
    signal: AbortSignal,
  ) {
    const separator = modelId.indexOf(':')
    const id = modelId.slice(0, separator)
    const model = modelId.slice(separator + 1)

    if (separator < 0 || !isApiProvider(id) || !model) {
      throw new Error('请在 AI 格式化中选择支持生图的 API 模型')
    }

    return this.run(id, () => {
      const connection = this.store.get(id)

      if (isImageModel(connection.model) || isImageModel(model)) {
        throw new Error('请在 AI 格式化中选择支持生图的多模态模型')
      }

      return generateMultimodalImages(
        { ...connection, model },
        prompt,
        count,
        reference,
        signal,
      )
    })
  }

  /** 判断接入的独立服务是否已启动，状态探测不能触发按需启动。
   * @param id 自定义接入标识。
   */
  isStarted(id: ApiProvider) {
    return this.services.has(id) || this.pending.has(id)
  }

  /** 返回本地模型额度或合并该 Key 的并发额度请求，无需启动 CLI。
   * @param id 已认证页面当前选择的接入标识。
   */
  usage(id: ApiProvider): Promise<RemoteUsage> {
    const connection = this.store.get(id)

    if (connection.kind === 'local') {
      return Promise.resolve({
        buckets: [],
        fetchedAt: Date.now(),
        localModel: true,
        apiUsage: {
          unit: 'quota',
          total: null,
          used: null,
          remaining: null,
          unlimited: true,
          expiresAt: null,
        },
      })
    }
    let pending = this.usageRequests.get(id)

    if (!pending) {
      pending = readApiUsage(connection).finally(() =>
        this.usageRequests.delete(id),
      )

      this.usageRequests.set(id, pending)
    }

    return pending
  }

  /** 隐藏 CLI 或服务商错误中意外包含的当前密钥。
   * @param id 本次请求的接入标识。
   * @param message 原始错误消息。
   */
  redact(id: ApiProvider, message: string) {
    const key = this.store.get(id).apiKey

    return key ? message.replaceAll(key, '[密钥已隐藏]') : message
  }

  /** 仅探测用户填写的服务，读取模型列表而不发起推理。
   * @param input 本次地址和可选密钥，编辑时可使用已有密钥。
   */
  localModels(input: Record<string, unknown>) {
    const previous = input.id ? this.store.get(input.id) : undefined

    if (previous && previous.kind !== 'local') {
      throw new Error('请选择本地模型接入')
    }

    return readLocalModels({
      ...input,
      localProtocol: input.localProtocol ?? previous?.localProtocol,
      apiKey:
        input.apiKey ||
        (input.clearApiKey === true ? '' : previous?.apiKey || ''),
    })
  }

  /** 读取接入服务实际发布的模型，用于所有模型选择器。
   * @param id 已配置的接入标识。
   */
  async models(id: ApiProvider) {
    const connection = this.store.get(id)

    if (connection.kind === 'local') {
      return (await readLocalModelCatalog(connection)).filter(
        (model) => !isImageModel(model.id),
      )
    }

    const { models } = await readLocalModels({ ...connection })

    return models
      .filter((model) => {
        const type = modelCliType(model)

        return (
          !isImageModel(model) &&
          (!type || matchesModelType(connection.type, type))
        )
      })
      .map((model) => ({
        id: model,
        name: model,
        isDefault: model === connection.model,
        efforts: [],
        defaultEffort: '',
        ...(connection.type !== 'gemini' && miniMaxEfforts(model)),
      }))
  }

  /** 将正在转发的请求与配置修改互斥，避免切换途中终止会话。
   * @param id 本次使用的接入标识。
   * @param action 原有 CLI 请求处理器。
   */
  async run<T>(id: ApiProvider, action: () => Promise<T>) {
    if (this.closed || (this.changing && this.changingId === id)) {
      throw new Error('接入正在修改或关闭，请稍后重试')
    }

    this.requests.set(id, (this.requests.get(id) || 0) + 1)

    try {
      return await action()
    } finally {
      const count = (this.requests.get(id) || 1) - 1

      if (count) {
        this.requests.set(id, count)
      } else {
        this.requests.delete(id)
      }
    }
  }

  /** 获取独立子服务地址，合并同一接入的并发启动。
   * @param id 用户选择的接入标识。
   */
  async ensure(id: ApiProvider) {
    if (this.closed || (this.changing && this.changingId === id)) {
      throw new Error('接入正在修改或关闭，请稍后重试')
    }
    const connection = this.store.get(id)

    if (isImageModel(connection.model)) {
      throw new Error('请在会话中使用 /生图 调用图片接入')
    }

    if (
      isDownloadableCli(connection.type) &&
      !this.cliUpdates.hasProgram(connection.type, this.environment)
    ) {
      throw new Error('请先在设置的 CLI 工具中下载对应程序')
    }

    const current = this.services.get(id)

    if (current) {
      const reason = current.service.unavailable()

      if (reason) {
        throw new Error(
          '该接入的 CLI 不可用，请检查电脑端已安装的 CLI 后重新保存配置',
        )
      }

      return current.url
    }
    let pending = this.pending.get(id)

    if (!pending) {
      pending = (async () => {
        const port = await new Promise<number>((resolve, reject) => {
          const server = createServer()

          server.once('error', reject)

          server.listen(0, '127.0.0.1', () => {
            const address = server.address()

            server.close((error) => {
              if (error || !address || typeof address === 'string') {
                reject(error || new Error('无法分配独立接入端口'))
              } else {
                resolve(address.port)
              }
            })
          })
        })

        if (this.closed) {
          throw new Error('代理已关闭')
        }
        const service = new ManagedCliService(
          id,
          fileURLToPath(new URL('./main.ts', import.meta.url)),
          {
            ...directApiEnvironment(this.environment),
            AGENT_TOKEN: this.token,
            AGENT_MANAGED_CHILD: '1',
            CODER_CONFIG_DIR: privateConfigDirectory(this.environment),
            CODER_API_CONNECTION_ID: id,
            CODER_API_PORT: String(port),
            CODER_API_PARENT_PORT: String(this.parentPort),
          },
          60000,
          connection.apiKey ? [connection.apiKey] : [],
        )

        try {
          await service.start()

          if (this.closed) {
            throw new Error('代理已关闭')
          }
          const url = 'ws://127.0.0.1:' + port

          this.services.set(id, { service, url })

          return url
        } catch {
          service.stop()

          await service.waitForExit()

          throw new Error('接入启动失败，请检查对应 CLI 是否已安装及接入配置')
        }
      })().finally(() => this.pending.delete(id))

      this.pending.set(id, pending)
    }

    return pending
  }

  /** 修改前串行化并停止闲置服务，由网关提前验证该接入没有被使用。
   * @param action 配置写入操作。
   * @param id 修改或删除的接入标识。
   */
  private async change<T>(action: () => T | Promise<T>, id?: ApiProvider) {
    if (
      this.closed ||
      this.changing ||
      (id && (this.pending.has(id) || this.requests.has(id)))
    ) {
      throw new Error('接入正在处理，请稍后重试')
    }

    this.changing = true

    this.changingId = id

    try {
      const current = id && this.services.get(id)

      if (current && !current.service.unavailable()) {
        const remote = new RemoteCliConnection(
          current.url,
          this.token,
          this.store.get(id).type,
        )

        try {
          await remote.open()
          const status = (await remote.request('device.status', {})) as {
            apiBusy?: boolean
          }

          if (status.apiBusy === true) {
            throw new Error(
              '该接入仍有后台任务或待发送内容，请完成后再修改或删除',
            )
          }
        } finally {
          remote.close()
        }
      }

      const result = await action()

      if (current) {
        current.service.stop()

        await current.service.waitForExit()

        this.services.delete(id!)
      }

      return result
    } finally {
      this.changing = false

      this.changingId = undefined
    }
  }

  /** 识别 Key 对应模型后保存，已有配置的空 Key 保持原值。
   * @param input 已认证页面的提交参数。
   */
  save(input: unknown) {
    const value =
      input && typeof input === 'object'
        ? (input as Record<string, unknown>)
        : {}

    return this.change(
      async () => {
        const previous = value.id ? this.store.get(value.id) : undefined

        if (value.kind === 'local' || previous?.kind === 'local') {
          return this.store.save({
            ...previous,
            ...value,
            type:
              value.type === undefined
                ? (previous?.type ?? 'codex')
                : value.type,
            kind: 'local',
          })
        }

        if (
          previous &&
          typeof value.model === 'string' &&
          isImageModel(previous.model) !== isImageModel(value.model.trim())
        ) {
          throw new Error('请新建独立的生图接入')
        }

        if (isImageModel(value.model ?? previous?.model)) {
          if (
            !previous &&
            this.store
              .list()
              .connections.some(({ model }) => isImageModel(model))
          ) {
            throw new Error('已有图片接入，请编辑现有配置')
          }

          return this.store.save({
            ...value,
            type: 'codex',
            model: value.model ?? previous?.model,
            baseUrl: value.baseUrl ?? previous?.baseUrl,
          })
        }

        const resolved = previous
          ? { ...previous, ...value, apiKey: value.apiKey || previous.apiKey }
          : await discoverApiConnection(
              value,
              undefined,
              apiCliTypes.filter(
                (type) =>
                  !isDownloadableCli(type) ||
                  this.cliUpdates.hasProgram(type, this.environment),
              ),
            )

        return this.store.save(resolved)
      },
      isApiProvider(value.id) ? value.id : undefined,
    )
  }

  /** 删除配置，保留历史和独立目录供用户恢复。
   * @param input 接入标识和读取时的版本号。
   */
  remove(input: unknown) {
    const value =
      input && typeof input === 'object'
        ? (input as Record<string, unknown>)
        : {}

    return this.change(
      () => this.store.remove(value.id, value.revision),
      isApiProvider(value.id) ? value.id : undefined,
    )
  }

  /** 主代理退出时只停止本模块拥有的服务。 */
  close() {
    this.closed = true

    for (const { service } of this.services.values()) {
      service.stop()
    }
  }

  /** 等待本模块拥有的进程退出，避免测试或退出时留下临时服务。 */
  async waitForExit() {
    await Promise.allSettled(this.pending.values())

    await Promise.all(
      [...this.services.values()].map(({ service }) => service.waitForExit()),
    )
  }
}
