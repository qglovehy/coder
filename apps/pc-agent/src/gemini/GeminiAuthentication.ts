import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { RemoteCliAuthentication } from '@coder/protocol/remote'
import type { AcpConfiguration } from '../acp/types'
import { openCliDesktopLogin } from '../services/CliDesktopLogin'
import { GeminiHeadlessLogin } from './GeminiHeadlessLogin'
import { geminiBinary } from './config'

const credentialFiles = [
  'oauth_creds.json',
  'application_default_credentials.json',
  'google_accounts.json',
]
const credentialKeys = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
]

/** 通过官方 CLI 握手核对账号，授权凭据留在 Gemini 的独立目录。 */
export class GeminiAuthentication {
  private readonly headless: GeminiHeadlessLogin
  private reading?: Promise<RemoteCliAuthentication>
  private opening?: Promise<RemoteCliAuthentication>
  private desktopExpires = 0
  private verifiedUntil = 0

  /** 为当前内置账号连接登录与授权状态。
   * @param configuration Gemini 进程与独立配置。
   * @param verify 通过 ACP 验证当前授权。
   */
  constructor(
    private configuration: AcpConfiguration,
    private verify: () => Promise<void>,
  ) {
    this.headless = new GeminiHeadlessLogin(configuration)
  }

  /** 关闭服务器端由本实例启动的授权进程。 */
  close() {
    this.headless.close()
  }

  /** 接收谷歌授权页返回的一次性授权码。
   * @param payload 客户端提交的授权码对象。
   */
  configure(payload: unknown) {
    return this.headless.submit(payload)
  }

  /** 合并并发状态查询，已有凭据时验证真实 ACP 握手。 */
  read(): Promise<RemoteCliAuthentication> {
    this.reading ||= this.inspect().finally(() => {
      this.reading = undefined
    })

    return this.reading
  }

  /** 检查安装、凭据及进行中的登录。 */
  private async inspect(): Promise<RemoteCliAuthentication> {
    const { environment, cliDirectory } = this.configuration
    const loginTarget = process.platform === 'linux' ? 'browser' : 'computer'

    try {
      geminiBinary(environment)
    } catch {
      return {
        state: 'unavailable',
        installRequired: true,
        message: '尚未安装 Gemini CLI',
      }
    }

    if (
      credentialKeys.some((key) => environment[key]) ||
      credentialFiles
        .slice(0, 2)
        .some((name) => existsSync(join(cliDirectory, '.gemini', name)))
    ) {
      try {
        if (Date.now() > this.verifiedUntil) {
          await this.verify()

          this.verifiedUntil = Date.now() + 5000
        }

        this.close()

        this.desktopExpires = 0

        return { state: 'authenticated' }
      } catch {
        return {
          state: 'unavailable',
          loginTarget,
          message: '无法验证 Gemini 授权，请重新登录或检查电脑配置',
        }
      }
    }

    this.verifiedUntil = 0

    if (loginTarget === 'browser') {
      return this.headless.read() || { state: 'required', loginTarget }
    }

    return Date.now() < this.desktopExpires
      ? { state: 'pending', loginTarget, pollIntervalMs: 3000 }
      : { state: 'required', loginTarget }
  }

  /** 用户点击后启动官方登录，重复请求共用同一启动流程。 */
  login(): Promise<RemoteCliAuthentication> {
    this.opening ||= (async () => {
      const state = await this.read()

      if (state.state === 'authenticated' || state.installRequired) {
        return state
      }

      if (process.platform === 'linux') {
        return this.headless.login()
      }

      await openCliDesktopLogin('gemini')

      this.desktopExpires = Date.now() + 10 * 60 * 1000

      return {
        state: 'pending',
        loginTarget: 'computer',
        pollIntervalMs: 3000,
      } as const
    })().finally(() => {
      this.opening = undefined
    })

    return this.opening
  }

  /** 清理当前独立账号的凭据，保留设置和会话。 */
  async logout(): Promise<RemoteCliAuthentication> {
    await this.opening

    await this.reading

    if (credentialKeys.some((key) => this.configuration.environment[key])) {
      throw new Error('当前授权来自环境变量，请移除对应凭据后重启代理')
    }

    this.close()

    for (const name of credentialFiles) {
      rmSync(join(this.configuration.cliDirectory, '.gemini', name), {
        force: true,
      })
    }

    this.desktopExpires = 0

    this.verifiedUntil = 0

    return this.inspect()
  }
}
