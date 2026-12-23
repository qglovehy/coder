import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type {
  RemoteCliAuthentication,
  RemoteUsage,
} from '@coder/protocol/remote'
import { directApiFetch } from '../api/directFetch'
import {
  deepcodeAccount,
  deepcodeBinary,
  deepcodeSettings,
  officialDeepSeek,
  type DeepCodeConfiguration,
} from './config'
import { deepcodeBilling } from './DeepCodeBilling'

/** Account configuration and real DeepSeek balances; credentials stay on the PC. */
export class DeepCodeUsage {
  private pending?: Promise<RemoteUsage>
  private configuring = false

  /** Bind requests to the dedicated CLI account.
   * @param configuration Isolated program, account and environment configuration.
   * @param request Injectable HTTP client for offline verification.
   */
  constructor(
    private configuration: DeepCodeConfiguration,
    private request: typeof fetch = directApiFetch,
  ) {}

  /** Report installation and configuration separately from model connectivity. */
  async readAuthentication(): Promise<RemoteCliAuthentication> {
    try {
      deepcodeBinary(this.configuration.environment)

      return deepcodeAccount(this.configuration).key
        ? { state: 'authenticated' }
        : {
            state: 'required',
            message:
              '填写 DeepSeek API Key 后验证并开始使用；也可在电脑的独立 settings.json 中配置。',
          }
    } catch (cause) {
      return {
        state: 'unavailable',
        message:
          cause instanceof Error ? cause.message : 'Deep Code 配置不可用',
      }
    }
  }

  /** Validate an official API key before atomically saving it, preserving other settings.
   * @param payload Authenticated phone request containing only the new API key.
   */
  async configure(payload: unknown) {
    const key = (payload as { apiKey?: unknown } | null)?.apiKey

    if (
      typeof key !== 'string' ||
      !new RegExp('^sk-[A-Za-z0-9_-]{8,250}$').test(key.trim())
    ) {
      throw new Error('请填写有效的 DeepSeek API Key')
    }

    if (this.configuring) {
      throw new Error('正在验证配置，请稍后重试')
    }

    if (
      this.configuration.environment.DEEPCODE_API_KEY ||
      this.configuration.environment.DEEPCODE_BASE_URL
    ) {
      throw new Error(
        '当前使用环境变量配置，请在电脑的 agent.deepseek.env 中修改后重启代理',
      )
    }

    this.configuring = true

    try {
      const response = await this.request('https://api.deepseek.com/models', {
        headers: { Authorization: 'Bearer ' + key.trim() },
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      })

      if (!response.ok) {
        throw new Error(
          response.status === 401
            ? 'API Key 验证失败，请检查后重试'
            : 'DeepSeek 暂时无法验证配置，请稍后重试',
        )
      }

      const catalog = (await response.json()) as { data?: unknown }

      if (
        !Array.isArray(catalog.data) ||
        !catalog.data.some((entry) => entry && typeof entry.id === 'string')
      ) {
        throw new Error('DeepSeek 未返回有效模型目录，配置未保存')
      }

      const settings = deepcodeSettings(this.configuration)
      const directory = join(this.configuration.cliDirectory, '.deepcode')
      const file = join(directory, 'settings.json')
      const temporary = file + '.' + randomUUID() + '.next'

      mkdirSync(directory, { recursive: true, mode: 0o700 })

      writeFileSync(
        temporary,
        JSON.stringify(
          {
            ...settings,
            env: {
              ...settings.env,
              BASE_URL: 'https://api.deepseek.com',
              API_KEY: key.trim(),
            },
          },
          null,
          2,
        ),
        { mode: 0o600, flag: 'wx' },
      )

      renameSync(temporary, file)

      return { state: 'authenticated' as const }
    } catch (cause) {
      if (
        cause instanceof Error &&
        new RegExp('API Key|DeepSeek|settings').test(cause.message)
      ) {
        throw cause
      }
      throw new Error(
        '无法验证或保存 DeepSeek 配置，请检查网络与配置目录后重试',
      )
    } finally {
      this.configuring = false
    }
  }

  /** 移除独立配置中的 API Key，保留模型、服务地址和其他用户设置。 */
  async logout(): Promise<RemoteCliAuthentication> {
    if (this.configuring) {
      throw new Error('正在验证配置，请稍后重试')
    }

    if (this.configuration.environment.DEEPCODE_API_KEY) {
      throw new Error(
        '当前账号由环境变量提供，请在电脑配置中移除 DEEPCODE_API_KEY 并重启代理',
      )
    }

    const settings = deepcodeSettings(this.configuration)
    const env = { ...settings.env }

    delete env.API_KEY

    const file = join(
      this.configuration.cliDirectory,
      '.deepcode/settings.json',
    )
    const temporary = file + '.' + randomUUID() + '.next'

    mkdirSync(join(this.configuration.cliDirectory, '.deepcode'), {
      recursive: true,
      mode: 0o700,
    })

    writeFileSync(temporary, JSON.stringify({ ...settings, env }, null, 2), {
      mode: 0o600,
      flag: 'wx',
    })

    renameSync(temporary, file)

    return { state: 'required' }
  }

  /** Share concurrent refreshes without retaining a stale account snapshot. */
  read() {
    this.pending ||= this.fetchBalance().finally(() => {
      this.pending = undefined
    })

    return this.pending
  }

  /** Read the official monetary balance without fabricating quota percentages. */
  private async fetchBalance(): Promise<RemoteUsage> {
    const account = deepcodeAccount(this.configuration)

    if (!account.key) {
      throw new Error('请先配置 DeepSeek API Key')
    }

    if (!officialDeepSeek(account.baseUrl)) {
      return {
        buckets: [],
        billing: deepcodeBilling(this.configuration.cliDirectory, false),
        fetchedAt: Date.now(),
        unavailableReason:
          '当前使用自定义服务或 Coding Plan，请到对应服务查看额度；DeepSeek 余额接口不适用。',
      }
    }

    const response = await this.request(
      'https://api.deepseek.com/user/balance',
      {
        headers: { Authorization: 'Bearer ' + account.key },
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      },
    )

    if (!response.ok) {
      throw new Error(
        response.status === 401
          ? 'DeepSeek API Key 无效，请在电脑检查配置'
          : 'DeepSeek 余额查询失败，请稍后刷新',
      )
    }

    const data = (await response.json()) as {
      is_available?: unknown
      balance_infos?: unknown
    }

    if (
      typeof data.is_available !== 'boolean' ||
      !Array.isArray(data.balance_infos) ||
      !data.balance_infos.length
    ) {
      throw new Error('DeepSeek 未返回有效余额数据')
    }

    const balances = data.balance_infos.map((entry) => {
      if (
        !entry ||
        !['CNY', 'USD'].includes(entry.currency) ||
        !['total_balance', 'granted_balance', 'topped_up_balance'].every(
          (key) =>
            typeof entry[key] === 'string' &&
            new RegExp('^-?\\d+(?:\\.\\d+)?$').test(entry[key]),
        )
      ) {
        throw new Error('DeepSeek 返回的余额格式无效')
      }

      return {
        currency: entry.currency as 'CNY' | 'USD',
        total: entry.total_balance as string,
        granted: entry.granted_balance as string,
        toppedUp: entry.topped_up_balance as string,
      }
    })

    return {
      buckets: [],
      balances,
      billing: deepcodeBilling(
        this.configuration.cliDirectory,
        true,
        balances[0].currency,
      ),
      accountAvailable: data.is_available,
      fetchedAt: Date.now(),
    }
  }

  /** No persistent subprocess or credentials are kept by the balance service. */
  close() {}
}
