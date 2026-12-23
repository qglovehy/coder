import { execFile, type ExecFileOptions } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { promisify } from 'node:util'
import type { RemoteCliAuthentication } from '@coder/protocol/remote'
import { claudeBinary, type ClaudeConfiguration } from './config'
import { openClaudeDesktopLogin } from './ClaudeDesktopLogin'

const execute = promisify(execFile)

/** 管理独立 Claude 的授权状态，凭据始终由官方 CLI 保存在代理端。 */
export class ClaudeAuthentication {
  private pendingSince = 0
  private reading?: Promise<RemoteCliAuthentication>
  private opening?: Promise<RemoteCliAuthentication>
  private loggingOut?: Promise<RemoteCliAuthentication>

  /** 连接现有 CLI 配置和不发送模型任务的验证流程。
   * @param configuration 代理独立的程序与授权目录。
   * @param command 可替换的只读 CLI 命令，测试不会访问真实账号。
   * @param open 用户点击后才启动的本机登录入口。
   * @param platform 运行平台，Linux 由用户在服务器终端完成官方授权。
   */
  constructor(
    private configuration: ClaudeConfiguration,
    private command: (
      binary: string,
      args: string[],
      options: ExecFileOptions,
    ) => Promise<{ stdout: string | Buffer }> = execute,
    private open = openClaudeDesktopLogin,
    private platform = process.platform,
  ) {}

  /** 清除本地等待状态；官方终端登录由用户自己管理。 */
  close() {
    this.pendingSince = 0
  }

  /** 合并状态查询，凭据缺失时明确要求登录；安装缺失单独反馈。 */
  read(): Promise<RemoteCliAuthentication> {
    if (this.loggingOut) {
      return this.loggingOut
    }

    this.reading ||= this.inspect()
      .then((state) =>
        this.platform === 'linux' && state.state === 'required'
          ? {
              ...state,
              loginTarget: 'computer' as const,
              message:
                '请在服务器终端运行官方 CLI 登录。源码目录执行 npm run claude:login；安装目录执行 node apps/pc-agent/app/claude/login.mjs。完成后点击重新检查。也可在本机配置自己的 ANTHROPIC_API_KEY 后重启代理。',
            }
          : state,
      )
      .finally(() => {
        this.reading = undefined
      })

    return this.reading
  }

  /** 只读核对真实授权，不根据 CLI 已安装推断已经登录。 */
  private async inspect(): Promise<RemoteCliAuthentication> {
    const { configuration } = this
    let program

    try {
      program = claudeBinary(configuration.environment)
    } catch {
      return {
        state: 'unavailable',
        installRequired: true,
        message: '尚未安装 Claude CLI',
      }
    }
    let authenticated = false

    try {
      mkdirSync(configuration.cliDirectory, { recursive: true, mode: 0o700 })

      const { stdout } = await this.command(
        program.binary,
        [...program.binaryArgs, 'auth', 'status'],
        {
          env: configuration.environment,
          cwd: configuration.cliDirectory,
          windowsHide: true,
          timeout: 12000,
          maxBuffer: 32768,
        },
      )
      const result = JSON.parse(String(stdout))

      if (typeof result.loggedIn !== 'boolean') {
        throw new Error('invalid status')
      }

      authenticated = result.loggedIn
    } catch (cause) {
      if (
        typeof cause === 'object' &&
        cause &&
        'code' in cause &&
        cause.code === 1
      ) {
        authenticated = false
      } else {
        return {
          state: 'unavailable',
          message:
            '无法核对 Claude' +
            (this.platform === 'linux'
              ? ' 授权，请重新检查或重新登录'
              : ' 授权，请重新检查或在电脑登录'),
        }
      }
    }

    if (authenticated) {
      this.pendingSince = 0

      return { state: 'authenticated' }
    }

    if (this.pendingSince && Date.now() - this.pendingSince < 10 * 60 * 1000) {
      return { state: 'pending', loginTarget: 'computer', pollIntervalMs: 3000 }
    }

    return { state: 'required' }
  }

  /** 桌面打开官方终端；服务器返回手动登录说明，不接收或转发授权码。 */
  login(): Promise<RemoteCliAuthentication> {
    if (this.loggingOut) {
      return this.loggingOut
    }

    this.opening ||= (async () => {
      const state = await this.read()

      if (state.state === 'authenticated' || state.installRequired) {
        return state
      }

      if (this.platform === 'linux') {
        return state
      }

      try {
        await this.open()
      } catch (cause) {
        throw new Error('无法打开电脑登录窗口，请确认已登录电脑后重试。', {
          cause,
        })
      }

      this.pendingSince = Date.now()

      return {
        state: 'pending',
        loginTarget: 'computer',
        pollIntervalMs: 3000,
      } as RemoteCliAuthentication
    })().finally(() => {
      this.opening = undefined
    })

    return this.opening
  }

  /** 退出独立 CLI 账号，只清除授权文件并保留设置和会话历史。 */
  logout(): Promise<RemoteCliAuthentication> {
    this.loggingOut ||= (async () => {
      await this.opening

      await this.reading

      const environment = this.configuration.environment
      const keys = [
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'CLAUDE_CODE_OAUTH_TOKEN',
      ]

      if (keys.some((key) => environment[key])) {
        throw new Error(
          '当前账号由环境变量提供，请在电脑配置中移除对应凭据并重启代理',
        )
      }

      const program = claudeBinary(environment)

      try {
        await this.command(
          program.binary,
          [...program.binaryArgs, 'auth', 'logout'],
          {
            env: environment,
            cwd: this.configuration.cliDirectory,
            windowsHide: true,
            timeout: 12000,
            maxBuffer: 32768,
          },
        )
      } catch {
        throw new Error('Claude 退出失败，请检查电脑端 CLI 后重试')
      }

      this.pendingSince = 0

      const state = await this.inspect()

      if (state.state !== 'required') {
        throw new Error('退出未完成，请重新检查登录状态')
      }

      return this.platform === 'linux'
        ? { ...state, loginTarget: 'computer' as const }
        : state
    })().finally(() => {
      this.loggingOut = undefined
    })

    return this.loggingOut
  }
}
