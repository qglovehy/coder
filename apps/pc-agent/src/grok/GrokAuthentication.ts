import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { cliAuthorizationUrl } from '@coder/protocol/cliAuthentication'
import type { RemoteCliAuthentication } from '@coder/protocol/remote'
import type { AcpConfiguration } from '../acp/types'
import { grokBinary } from './config'

/** 官方设备授权进程拥有凭据，手机只接收授权网址和设备码。 */
export class GrokAuthentication {
  private child?: ChildProcessWithoutNullStreams
  private state?: RemoteCliAuthentication
  private opening?: Promise<RemoteCliAuthentication>
  private reading?: Promise<RemoteCliAuthentication>
  private verifiedAt = 0
  private closed = false
  private loggingOut?: Promise<RemoteCliAuthentication>

  /** 返回运行时使用的同一程序，支持受控的进程测试夹具。 */
  private program() {
    return this.configuration.binary
      ? this.configuration
      : grokBinary(this.configuration.environment)
  }

  /** 复用运行时的独立目录与只读 ACP 验证。
   * @param configuration Grok 程序环境和私有目录。
   * @param verify 不发送模型任务的 ACP 握手。
   */
  constructor(
    private configuration: AcpConfiguration,
    private verify: () => Promise<void>,
  ) {}

  /** 检查安装、凭据及实际握手，合并并发查询。 */
  read(): Promise<RemoteCliAuthentication> {
    if (this.loggingOut) {
      return this.loggingOut
    }

    this.reading ||= this.inspect().finally(() => {
      this.reading = undefined
    })

    return this.reading
  }

  /** 核对官方凭据，不把安装成功或登录进程退出视为授权成功。 */
  private async inspect(): Promise<RemoteCliAuthentication> {
    try {
      this.program()
    } catch {
      return {
        state: 'unavailable',
        installRequired: true,
        message: '尚未安装 Grok',
      }
    }

    if (this.child) {
      return (
        this.state || {
          state: 'pending',
          loginTarget: 'browser',
          pollIntervalMs: 3000,
        }
      )
    }

    const file = join(this.configuration.cliDirectory, '.grok', 'auth.json')
    let hasCredentials = Boolean(this.configuration.environment.XAI_API_KEY)

    try {
      if (existsSync(file)) {
        const credentials = JSON.parse(readFileSync(file, 'utf8'))

        hasCredentials ||= Boolean(
          credentials &&
          typeof credentials === 'object' &&
          !Array.isArray(credentials) &&
          Object.values(credentials).some(
            (entry) =>
              entry &&
              typeof entry === 'object' &&
              'key' in entry &&
              typeof entry.key === 'string' &&
              entry.key,
          ),
        )
      }
    } catch {
      return {
        state: 'unavailable',
        message: 'Grok 凭据文件无法读取，请重新登录',
      }
    }

    if (!hasCredentials) {
      return this.state || { state: 'required' }
    }

    try {
      if (Date.now() - this.verifiedAt > 5000) {
        await this.verify()

        this.verifiedAt = Date.now()
      }

      this.state = undefined

      return { state: 'authenticated' }
    } catch {
      return {
        state: 'unavailable',
        message: 'Grok 授权或模型不可用，请重新登录或检查电脑网络',
      }
    }
  }

  /** 用户主动点击后运行官方设备授权，重复点击复用原进程。 */
  login(): Promise<RemoteCliAuthentication> {
    if (this.loggingOut) {
      return this.loggingOut
    }

    this.opening ||= this.startLogin().finally(() => {
      this.opening = undefined
    })

    return this.opening
  }

  /** 解析内存中的官方输出，不向客户端转发终端全文。 */
  private async startLogin(): Promise<RemoteCliAuthentication> {
    if (this.closed) {
      throw new Error('Grok 代理已关闭')
    }
    const status = await this.read()

    if (
      status.state === 'authenticated' ||
      status.installRequired ||
      this.child
    ) {
      return status
    }
    const configuration = this.configuration

    if (this.closed) {
      throw new Error('Grok 代理已关闭')
    }
    const program = this.program()

    mkdirSync(configuration.cliDirectory, { recursive: true, mode: 0o700 })
    const child = spawn(
      program.binary,
      [...program.binaryArgs, '--no-auto-update', 'login', '--device-auth'],
      {
        cwd: configuration.cliDirectory,
        env: configuration.environment,
        windowsHide: true,
        stdio: 'pipe',
      },
    )

    this.child = child

    this.state = undefined

    return new Promise((resolve, reject) => {
      let output = ''
      let settled = false
      const timeout = setTimeout(
        () => {
          this.stopLogin()

          this.state = {
            state: 'required',
            message: 'Grok 授权已超时，请重新登录',
          }

          reject(new Error(this.state.message))
        },
        10 * 60 * 1000,
      )
      const waiting = setTimeout(() => {
        this.stopLogin()

        reject(new Error('未获取到 Grok 授权地址，请检查 CLI 版本和网络后重试'))
      }, 20000)

      timeout.unref()

      /** 仅接受官方 HTTPS 地址和独立设备码。
       * @param chunk CLI 标准输出或错误输出片段。
       */
      const receive = (chunk: Buffer) => {
        output = stripVTControlCharacters(
          output + chunk.toString('utf8'),
        ).slice(-32768)

        for (const value of output.match(
          new RegExp('https:\\/\\/[^\\s<>"\']+', 'g'),
        ) || []) {
          try {
            const authorizationUrl = cliAuthorizationUrl('grok', value)
            const code = output.match(
              new RegExp(
                '(?:Then enter this code|Confirm this code in your browser):\\s*([A-Z0-9-]{4,64})\\b',
                'i',
              ),
            )?.[1]

            if (!code) {
              continue
            }

            this.state = {
              state: 'pending',
              loginTarget: 'browser',
              authorizationUrl,
              userCode: code,
              pollIntervalMs: 3000,
            }

            settled = true

            clearTimeout(waiting)

            resolve(this.state)
          } catch {
            // 忽略帮助链接，授权域名由共享协议严格校验。
          }
        }
      }

      child.stdout.on('data', receive)

      child.stderr.on('data', receive)

      child.once('error', () => {
        this.state = {
          state: 'unavailable',
          message: '无法启动 Grok 登录，请检查电脑端 CLI',
        }

        reject(new Error(this.state.message))
      })

      child.once('close', (code) => {
        clearTimeout(timeout)

        clearTimeout(waiting)

        if (this.child === child) {
          this.child = undefined

          this.verifiedAt = 0

          this.state =
            code === 0
              ? undefined
              : { state: 'required', message: 'Grok 授权未完成，请重新登录' }
        }

        if (!settled) {
          reject(new Error('Grok 登录进程已退出，请重新检查登录状态'))
        }
      })
    })
  }

  /** 退出官方账号，保留会话；环境变量账号须在电脑配置中移除。 */
  logout(): Promise<RemoteCliAuthentication> {
    this.loggingOut ||= this.performLogout().finally(() => {
      this.loggingOut = undefined
    })

    return this.loggingOut
  }

  /** 串行完成退出及状态核对，防止轮询与退出互相覆盖。 */
  private async performLogout(): Promise<RemoteCliAuthentication> {
    if (this.configuration.environment.XAI_API_KEY) {
      throw new Error('请在电脑配置中移除 XAI_API_KEY 并重启代理后退出')
    }

    this.stopLogin()

    await this.opening?.catch(() => undefined)

    await this.reading
    const program = this.program()

    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        program.binary,
        [...program.binaryArgs, '--no-auto-update', 'logout'],
        {
          cwd: this.configuration.cliDirectory,
          env: this.configuration.environment,
          windowsHide: true,
          stdio: 'ignore',
          timeout: 12000,
        },
      )

      child.once('error', () =>
        reject(new Error('Grok 退出失败，请检查电脑端 CLI')),
      )

      child.once('close', (code) =>
        code === 0 ? resolve() : reject(new Error('Grok 退出失败，请重试')),
      )
    })

    this.verifiedAt = 0

    this.state = undefined
    const state = await this.inspect()

    if (state.state !== 'required') {
      throw new Error('Grok 退出未完成，请重新检查')
    }

    return state
  }

  /** 终止当前设备授权，不影响其他 CLI。 */
  private stopLogin() {
    this.child?.kill()
  }

  /** 关闭本实例创建的授权进程。 */
  close() {
    this.closed = true

    this.stopLogin()
  }
}
