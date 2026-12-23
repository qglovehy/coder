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
import { parseEnv } from 'node:util'
import { privateConfigFile } from '../../../../config/local.mjs'
import {
  mailConfigurationError,
  type MailConfigurationInput,
  type MailConfigurationStatus,
} from '@coder/protocol/mailConfiguration'

const keys = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
  'SMTP_TO',
  'SMTP_BATTERY_REMINDER_ENABLED',
  'SMTP_TEMPERATURE_REMINDER_ENABLED',
] as const

/** 读取可视化保存的共享配置，未配置时沿用原代理环境；所有 CLI 每次发信使用最新值。
 * @param environment 代理启动时读取的环境变量。
 * @param file 电脑私有目录中的 SMTP 专用配置文件。
 */
export function mailEnvironment(
  environment = process.env,
  file = privateConfigFile('smtp.env'),
) {
  if (!existsSync(file)) {
    return environment
  }

  try {
    const saved = parseEnv(readFileSync(file, 'utf8'))
    const result = { ...environment }

    for (const key of keys) {
      if (Object.hasOwn(saved, key)) {
        result[key] = saved[key]
      }
    }

    return result
  } catch {
    throw new Error('无法读取电脑 SMTP 配置，请检查文件读取权限')
  }
}

/** 在电脑私有目录保存发信设置，状态响应始终不包含已有授权码。 */
export class MailConfiguration {
  /** 支持注入独立环境与文件，使测试不会访问真实凭据。
   * @param environment 原代理的兼容环境配置。
   * @param file 可视化 SMTP 配置的固定保存位置。
   */
  constructor(
    private environment = process.env,
    private file = privateConfigFile('smtp.env'),
  ) {}

  /** 返回非敏感配置与授权码是否存在，不检验远端 SMTP 登录。 */
  status(): MailConfigurationStatus {
    const environment = mailEnvironment(this.environment, this.file)
    const input = {
      host: environment.SMTP_HOST?.trim() || '',
      port: environment.SMTP_PORT || '465',
      user: environment.SMTP_USER?.trim() || '',
      password: environment.SMTP_PASS || '',
      from: environment.SMTP_FROM?.trim() || '',
      recipient: environment.SMTP_TO?.trim() || '',
      batteryReminderEnabled:
        environment.SMTP_BATTERY_REMINDER_ENABLED === undefined
          ? Boolean(environment.SMTP_TO?.trim())
          : environment.SMTP_BATTERY_REMINDER_ENABLED === '1',
      temperatureReminderEnabled:
        environment.SMTP_TEMPERATURE_REMINDER_ENABLED === undefined
          ? Boolean(environment.SMTP_TO?.trim())
          : environment.SMTP_TEMPERATURE_REMINDER_ENABLED === '1',
    }
    const { password, ...fields } = input
    const status = {
      ...fields,
      configured: false,
      passwordConfigured: Boolean(password),
    }

    status.configured = !mailConfigurationError(input, status)

    return status
  }

  /** 原子保存固定 SMTP 字段，失败时保留旧配置且不回传底层凭据。
   * @param value 已认证客户端提交的表单，空授权码表示保留原账号凭据。
   */
  save(value: unknown) {
    const payload = value as MailConfigurationInput | null

    if (
      !payload ||
      ['host', 'port', 'user', 'password', 'from', 'recipient'].some(
        (key) =>
          typeof (payload as unknown as Record<string, unknown>)[key] !==
          'string',
      )
    ) {
      throw new Error('SMTP 配置格式无效，请重新填写')
    }

    for (const key of [
      'batteryReminderEnabled',
      'temperatureReminderEnabled',
    ] as const) {
      if (payload[key] !== undefined && typeof payload[key] !== 'boolean') {
        throw new Error('电脑邮件提醒选项格式无效，请重新填写')
      }
    }

    const current = this.status()

    const input: MailConfigurationInput = {
      host: payload.host.trim(),
      port: payload.port.trim(),
      user: payload.user.trim(),
      password: payload.password,
      from: payload.from.trim(),
      recipient: payload.recipient.trim(),
      batteryReminderEnabled:
        payload.batteryReminderEnabled ?? current.batteryReminderEnabled,
      temperatureReminderEnabled:
        payload.temperatureReminderEnabled ??
        current.temperatureReminderEnabled,
    }
    const error = mailConfigurationError(input, current)

    if (error) {
      throw new Error(error)
    }

    const environment = mailEnvironment(this.environment, this.file)
    const values = {
      SMTP_HOST: input.host,
      SMTP_PORT: input.port,
      SMTP_USER: input.user,
      SMTP_PASS: input.password || environment.SMTP_PASS || '',
      SMTP_FROM: input.from,
      SMTP_TO: input.recipient,
      SMTP_BATTERY_REMINDER_ENABLED: input.batteryReminderEnabled ? '1' : '0',
      SMTP_TEMPERATURE_REMINDER_ENABLED: input.temperatureReminderEnabled
        ? '1'
        : '0',
    }
    const combinedError = mailConfigurationError(
      { ...input, password: values.SMTP_PASS },
      this.status(),
    )

    if (combinedError) {
      throw new Error(combinedError)
    }

    const temporary = this.file + '.' + randomUUID() + '.next'

    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })

      writeFileSync(
        temporary,
        Object.entries(values)
          .map(([key, entry]) => key + '=' + JSON.stringify(entry))
          .join('\n') + '\n',
        { encoding: 'utf8', mode: 0o600, flag: 'wx' },
      )

      renameSync(temporary, this.file)
    } catch {
      if (existsSync(temporary)) {
        unlinkSync(temporary)
      }

      throw new Error('无法保存电脑 SMTP 配置，请检查文件写入权限')
    }

    return this.status()
  }
}
