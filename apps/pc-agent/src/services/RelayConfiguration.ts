import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import {
  agentEnvironmentFile,
  agentRemoteFile,
  privateConfigFile,
} from '../../../../config/local.mjs'
import {
  relayConfigurationFromAddress,
  type RelaySecretStatus,
} from '@coder/protocol/relayConfiguration'
import {
  RelayBridge,
  relayOptions,
  type RelayOptions,
  type RelayConfiguration as Configuration,
} from '../websocket/RelayBridge'

/** 在电脑端验证中转注册后保存地址，保持原直连服务运行。 */
export class RelayConfiguration {
  private bridge?: RelayBridge
  private options?: RelayOptions
  private online = false
  private saving = false
  private stopped = false
  private cancelPending?: () => void
  private configuration?: Configuration
  private error = ''
  private startup?: Promise<void>
  private instanceId = randomUUID()

  /** 复用电脑已有密钥，配置成功后立即切换中转连接。
   * @param port 电脑代理的真实监听端口。
   * @param environment 已加载私有配置的电脑环境。
   * @param file 自动保存的用户中转配置文件。
   * @param status 中转状态日志回调。
   * @param timeout 等待服务器确认注册的毫秒数。
   * @param environmentFile 保存中转密钥的电脑环境文件。
   * @param saved 清除重启环境中旧密钥的回调。
   */
  constructor(
    private port: number,
    private environment = process.env,
    private file = privateConfigFile('remote.json'),
    private status: (message: string) => void = console.log,
    private timeout = 12000,
    private environmentFile = agentEnvironmentFile(),
    private saved: () => void = () => {},
  ) {}

  /** 按已有配置启动中转；配置异常交由入口报告。 */
  start() {
    const configuration = JSON.parse(
      readFileSync(
        existsSync(this.file) ? this.file : agentRemoteFile(),
        'utf8',
      ),
    ) as Configuration

    this.configuration = configuration

    let options: RelayOptions | undefined

    try {
      options = relayOptions(this.environment, this.port, configuration)
    } catch (cause) {
      this.error = cause instanceof Error ? cause.message : '中转配置无效'

      throw cause
    }

    if (options) {
      this.options = options

      this.bridge = this.createBridge(options)

      this.startup = this.ready(this.bridge).catch((cause: unknown) => {
        this.error = cause instanceof Error ? cause.message : '中转连接失败'
      })
    }
  }

  /** 等待首次注册结果，只返回需补填密钥的状态，不回传已有密钥。 */
  async inspect(): Promise<RelaySecretStatus> {
    await this.startup

    const url =
      this.environment.RELAY_URL ||
      (this.configuration?.relayEnabled ? this.configuration.relayUrl : '')
    const deviceId =
      this.environment.RELAY_DEVICE_ID ||
      this.configuration?.deviceId ||
      'my-pc'
    const address = this.options
      ? this.options.url + '/ws/' + this.options.deviceId
      : url
        ? url.replace(new RegExp('\\/$'), '') + '/ws/' + deviceId
        : ''
    const needsSecret = Boolean(
      address &&
      (((this.environment.RELAY_SECRET?.length || 0) < 32 &&
        this.error.includes('RELAY_SECRET')) ||
        this.error.includes('密钥错误')),
    )

    return {
      address,
      needsSecret,
      error: needsSecret ? this.error : '',
      instanceId: this.instanceId,
    }
  }

  /** 创建共享状态监听，避免候选连接影响当前中转状态。
   * @param options 已校验的中转凭据和地址。
   */
  private createBridge(options: RelayOptions) {
    const bridge = new RelayBridge(options)

    bridge.on(
      'status',
      ({ online, message }: { online: boolean; message: string }) => {
        if (this.bridge === bridge) {
          this.online = online

          this.error = online ? '' : message

          this.status(message)
        }
      },
    )

    return bridge
  }

  /** 等待真实注册结果，超时或密钥错误不会报告配置成功。
   * @param bridge 正在验证的中转连接。
   */
  private ready(bridge: RelayBridge) {
    if (bridge === this.bridge && this.online) {
      return Promise.resolve()
    }

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        finish(new Error('中转连接超时，请检查服务器地址、端口和网络'))
      }, this.timeout)

      /** 完成等待并释放状态监听。
       * @param error 服务器拒绝或等待超时的原因。
       */
      function finish(error?: Error) {
        clearTimeout(timer)

        bridge.off('status', changed)

        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }

      /** 将服务器注册状态转换为配置结果。
       * @param state 桥接器报告的在线状态和失败原因。
       */
      function changed(state: { online: boolean; message: string }) {
        finish(state.online ? undefined : new Error(state.message))
      }

      bridge.on('status', changed)

      this.cancelPending = () => finish(new Error('电脑代理已关闭'))

      bridge.start()
    })
  }

  /** 验证中转注册后保存地址和补填密钥，已有密钥不回传客户端。
   * @param value 中转地址及用户按需补填的密钥。
   */
  async save(value: unknown) {
    const address = (value as { address?: unknown } | null)?.address
    const secret = (value as { secret?: unknown } | null)?.secret

    if (typeof address !== 'string' || address.length > 2048) {
      throw new Error('中转地址无效')
    }

    const configuration = relayConfigurationFromAddress(address)

    if (
      secret !== undefined &&
      (typeof secret !== 'string' ||
        secret.trim().length < 32 ||
        secret.length > 2048 ||
        new RegExp('[\\r\\n\\0]').test(secret))
    ) {
      throw new Error('RELAY_SECRET 至少 32 个字符，且不能包含换行')
    }

    const environment = {
      ...this.environment,
      ...(typeof secret === 'string' ? { RELAY_SECRET: secret.trim() } : {}),
    }

    if (this.stopped || this.saving) {
      throw new Error('中转配置正在处理，请稍后重试')
    }

    if (!environment.RELAY_SECRET || environment.RELAY_SECRET.length < 32) {
      throw new Error('请填写与中转服务器相同的 RELAY_SECRET')
    }

    if (
      (this.environment.RELAY_URL &&
        new URL(this.environment.RELAY_URL).origin !==
          configuration.relayUrl) ||
      (this.environment.RELAY_DEVICE_ID &&
        this.environment.RELAY_DEVICE_ID !== configuration.deviceId)
    ) {
      throw new Error(
        '电脑环境变量覆盖了中转地址或标识，请先移除 RELAY_URL、RELAY_DEVICE_ID 覆盖',
      )
    }

    const options = relayOptions(environment, this.port, configuration)!
    const reuse =
      this.options?.url === options.url &&
      this.options?.deviceId === options.deviceId &&
      this.options?.secret === options.secret
    const bridge =
      reuse && this.bridge ? this.bridge : this.createBridge(options)
    const temporary = this.file + '.' + randomUUID() + '.next'
    const environmentTemporary =
      this.environmentFile + '.' + randomUUID() + '.next'
    const previousEnvironment =
      typeof secret === 'string' && existsSync(this.environmentFile)
        ? readFileSync(this.environmentFile, 'utf8')
        : undefined
    let environmentWritten = false

    this.saving = true

    try {
      await this.ready(bridge)

      if (this.stopped) {
        throw new Error('电脑代理已关闭')
      }

      const previous = existsSync(this.file)
        ? JSON.parse(readFileSync(this.file, 'utf8'))
        : {}

      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })

      writeFileSync(
        temporary,
        JSON.stringify({ ...previous, ...configuration }, null, 2) + '\n',
        { encoding: 'utf8', mode: 0o600, flag: 'wx' },
      )

      if (typeof secret === 'string') {
        const expression = new RegExp(
          '^[ \\t]*(?:export[ \\t]+)?RELAY_SECRET[ \\t]*=[^\\r\\n]*',
          'gm',
        )
        const content = previousEnvironment || ''
        const line = 'RELAY_SECRET=' + JSON.stringify(environment.RELAY_SECRET)

        mkdirSync(dirname(this.environmentFile), {
          recursive: true,
          mode: 0o700,
        })

        writeFileSync(
          environmentTemporary,
          expression.test(content)
            ? content.replace(expression, () => line)
            : content + '\n' + line + '\n',
          { encoding: 'utf8', mode: 0o600, flag: 'wx' },
        )

        renameSync(environmentTemporary, this.environmentFile)

        environmentWritten = true
      }

      renameSync(temporary, this.file)

      if (typeof secret === 'string') {
        this.environment.RELAY_SECRET = environment.RELAY_SECRET

        this.saved()
      }

      this.configuration = configuration

      this.error = ''

      if (bridge !== this.bridge) {
        this.bridge?.stop()

        this.bridge = bridge
      }

      this.options = options

      this.online = true

      this.status('公网中转已连接：' + bridge.phoneUrl)

      return { ...configuration, connected: true }
    } catch (cause) {
      if (bridge !== this.bridge) {
        bridge.stop()
      }

      try {
        if (environmentWritten) {
          if (previousEnvironment === undefined) {
            unlinkSync(this.environmentFile)
          } else {
            writeFileSync(environmentTemporary, previousEnvironment, {
              encoding: 'utf8',
              mode: 0o600,
            })

            renameSync(environmentTemporary, this.environmentFile)
          }
        }
      } catch {
        throw new Error(
          '中转配置保存失败，无法恢复原密钥，请检查电脑配置目录写入权限后重试',
        )
      } finally {
        if (existsSync(temporary)) {
          unlinkSync(temporary)
        }

        if (existsSync(environmentTemporary)) {
          unlinkSync(environmentTemporary)
        }
      }

      const code = (cause as NodeJS.ErrnoException).code

      if (code) {
        throw new Error(
          '无法保存电脑中转配置，请检查配置目录写入权限（' + code + '）',
        )
      }

      throw cause
    } finally {
      this.cancelPending = undefined

      this.saving = false
    }
  }

  /** 停止当前中转，防止关闭期间的保存请求重新启用连接。 */
  stop() {
    this.stopped = true

    this.cancelPending?.()

    this.bridge?.stop()

    this.online = false
  }
}
