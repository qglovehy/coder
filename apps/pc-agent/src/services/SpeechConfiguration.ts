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
  speechConfigurationError,
  type SpeechConfigurationInput,
  type SpeechConfigurationStatus,
} from '@coder/protocol/speechConfiguration'
import { agentEnvironmentFile } from '../../../../config/local.mjs'
import { createSpeechSession } from './TencentSpeech'

/** 仅向客户端提供配置状态；真实凭据保存在电脑环境文件及运行内存。 */
export class SpeechConfiguration {
  /** 使用原代理配置文件，保存完成后同步下一次重启所需的环境。
   * @param environment 当前代理用于签名的环境。
   * @param file 当前代理实际读取的环境配置文件。
   * @param saved 将已保存配置同步到代理重启环境的回调。
   */
  constructor(
    private environment = process.env,
    private file = agentEnvironmentFile(),
    private saved: (values: NodeJS.ProcessEnv) => void = () => {},
  ) {}

  /** 返回配置完整性与非敏感 AppID，不回传已有 SecretId 或 SecretKey。 */
  status(): SpeechConfigurationStatus {
    const input = this.current()
    const status = {
      appId: input.appId,
      configured: false,
      secretIdConfigured: Boolean(input.secretId),
      secretKeyConfigured: Boolean(input.secretKey),
    }

    status.configured = !speechConfigurationError(input, {
      ...status,
      secretIdConfigured: false,
      secretKeyConfigured: false,
    })

    return status
  }

  /** 获取本进程有效凭据，不读取浏览器缓存或其他 CLI 的私有配置。 */
  private current(): SpeechConfigurationInput {
    return {
      appId: this.environment.TENCENT_ASR_APP_ID?.trim() || '',
      secretId: this.environment.TENCENT_ASR_SECRET_ID?.trim() || '',
      secretKey: this.environment.TENCENT_ASR_SECRET_KEY?.trim() || '',
    }
  }

  /** 原子保存三个固定配置字段，失败时保留原文件和当前运行凭据。
   * @param value 已认证客户端提交的配置，空密钥表示保留现有值。
   */
  save(value: unknown) {
    const payload = value as Partial<SpeechConfigurationInput> | null

    if (
      !payload ||
      typeof payload.appId !== 'string' ||
      typeof payload.secretId !== 'string' ||
      typeof payload.secretKey !== 'string'
    ) {
      throw new Error('语音配置格式无效，请重新填写')
    }

    const input = {
      appId: payload.appId.trim(),
      secretId: payload.secretId.trim(),
      secretKey: payload.secretKey.trim(),
    }
    const error = speechConfigurationError(input, this.status())

    if (error) {
      throw new Error(error)
    }

    const current = this.current()
    const values = {
      TENCENT_ASR_APP_ID: input.appId,
      TENCENT_ASR_SECRET_ID: input.secretId || current.secretId,
      TENCENT_ASR_SECRET_KEY: input.secretKey || current.secretKey,
    }
    const combinedError = speechConfigurationError(
      {
        appId: values.TENCENT_ASR_APP_ID,
        secretId: values.TENCENT_ASR_SECRET_ID,
        secretKey: values.TENCENT_ASR_SECRET_KEY,
      },
      {
        configured: false,
        appId: '',
        secretIdConfigured: false,
        secretKeyConfigured: false,
      },
    )

    if (combinedError) {
      throw new Error(combinedError)
    }

    const temporary = this.file + '.' + randomUUID() + '.next'

    try {
      let content = existsSync(this.file) ? readFileSync(this.file, 'utf8') : ''

      for (const [key, entry] of Object.entries(values)) {
        const expression = new RegExp(
          '^[ \\t]*(?:export[ \\t]+)?' + key + '[ \\t]*=[^\\r\\n]*',
          'gm',
        )
        const line = key + '=' + JSON.stringify(entry)

        content = expression.test(content)
          ? content.replace(expression, () => line)
          : content + '\n' + line + '\n'
      }

      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })

      writeFileSync(temporary, content, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      })

      renameSync(temporary, this.file)
    } catch (cause) {
      if (existsSync(temporary)) {
        unlinkSync(temporary)
      }

      const code = (cause as NodeJS.ErrnoException).code

      throw new Error(
        '无法保存电脑语音配置，请检查文件写入权限' +
          (code ? '（' + code + '）' : ''),
      )
    }

    Object.assign(this.environment, values)

    this.saved(values)

    return this.status()
  }

  /** 使用当前已保存的凭据签发下一次语音连接地址。 */
  session() {
    return createSpeechSession(this.environment)
  }
}
