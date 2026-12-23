import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { mkdirSync } from 'node:fs'
import type { RemoteCliAuthentication } from '@coder/protocol/remote'
import { cliAuthorizationUrl } from '@coder/protocol/cliAuthentication'

/** 仅运行官方登录命令，通过伪终端兼容无桌面服务器的手动授权。 */
export class HeadlessLogin {
  private child?: ChildProcessWithoutNullStreams
  private state?: RemoteCliAuthentication
  private output = ''
  private timer?: ReturnType<typeof setTimeout>
  private cancelWait?: () => void
  private starting?: Promise<RemoteCliAuthentication>

  /** 为一个内置 CLI 保留独立登录进程。
   * @param provider 用户选择的内置 CLI。
   * @param configuration 与运行时共用的私有授权目录。
   * @param commandLine 生成该接入的登录命令并准备配置。
   * @param launch 测试可替换的进程边界。
   */
  constructor(
    private provider: 'claude' | 'gemini',
    private configuration: {
      cliDirectory: string
      environment: NodeJS.ProcessEnv
    },
    private commandLine: () => string[],
    private launch = spawn,
  ) {}

  /** 返回登录进度，不根据命令输出推断已经登录。 */
  read() {
    return this.state
  }

  /** 终止本实例拥有的登录进程并清理临时授权数据。 */
  close() {
    clearTimeout(this.timer)

    this.cancelWait?.()

    this.cancelWait = undefined

    this.starting = undefined

    const child = this.child

    this.child = undefined

    this.state = undefined

    this.output = ''

    if (child && child.exitCode === null && child.signalCode === null) {
      // script 和 CLI 位于独立进程组，不能遗留等待输入的授权进程。
      try {
        if (child.pid) {
          process.kill(-child.pid, 'SIGTERM')
        }
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== 'ESRCH') {
          child.kill('SIGTERM')
        }
      }
    }
  }

  /** 合并重复点击，返回官方授权地址，服务器不启动图形浏览器。 */
  login(): Promise<RemoteCliAuthentication> {
    if (this.starting) {
      return this.starting
    }

    if (this.child && this.state?.state === 'pending') {
      return Promise.resolve(this.state)
    }

    this.close()
    const configuration = this.configuration

    mkdirSync(configuration.cliDirectory, { recursive: true, mode: 0o700 })

    const quote = (value: string) =>
      "'" + value.replaceAll("'", "'\"'\"'") + "'"
    const command = this.commandLine().map(quote).join(' ')
    const child = this.launch(
      'script',
      ['-q', '-e', '-c', 'exec ' + command, '/dev/null'],
      {
        cwd: configuration.cliDirectory,
        env: {
          ...configuration.environment,
          NO_BROWSER: 'true',
          BROWSER: '/bin/true',
          TERM: 'xterm',
          COLUMNS: '4096',
          LINES: '24',
        },
        stdio: 'pipe',
        detached: true,
        windowsHide: true,
      },
    ) as ChildProcessWithoutNullStreams

    this.child = child

    this.state = {
      state: 'pending',
      loginTarget: 'browser',
      pollIntervalMs: 2000,
    }

    this.timer = setTimeout(
      () => {
        this.close()

        this.state = {
          state: 'required',
          loginTarget: 'browser',
          message: '授权已超时，请重新登录',
        }
      },
      10 * 60 * 1000,
    )

    this.timer.unref()

    this.starting = new Promise<RemoteCliAuthentication>((resolve, reject) => {
      const waiting = setTimeout(() => {
        reject(new Error('未获取到官方授权地址，请检查 CLI 登录环境后重试'))

        this.close()
      }, 20000)

      this.cancelWait = () => {
        clearTimeout(waiting)

        reject(new Error('登录已取消'))
      }

      /** 登录输出仅在内存中解析，不向日志或页面转发终端全文。
       * @param chunk CLI 的终端输出片段。
       */
      const receive = (chunk: Buffer) => {
        if (this.child !== child) {
          return
        }

        this.output = stripVTControlCharacters(
          this.output + chunk.toString('utf8'),
        ).slice(-65536)
        const urls =
          this.output.match(
            new RegExp('https:\\/\\/[^\\s<>"\']+(?=\\s)', 'g'),
          ) || []

        for (const value of urls) {
          try {
            const authorizationUrl = cliAuthorizationUrl(this.provider, value)

            if (
              this.provider === 'claude' &&
              !new RegExp('oauth|authorize').test(authorizationUrl)
            ) {
              continue
            }

            this.state = {
              state: 'pending',
              loginTarget: 'browser',
              authorizationUrl,
              authorizationCodeRequired: new RegExp(
                '(?:paste.*code|enter.*authorization code)',
                'i',
              ).test(this.output),
              pollIntervalMs: 2000,
            }

            clearTimeout(waiting)

            resolve(this.state)
          } catch {
            // CLI 可能同时输出帮助网址，仅接受本提供商的官方登录地址。
          }
        }
      }

      child.stdout.on('data', receive)

      child.stderr.on('data', receive)

      child.stdin.on('error', () => {
        if (this.child === child) {
          this.close()
        }
      })

      child.once('error', () => {
        clearTimeout(waiting)

        if (this.child !== child) {
          reject(new Error('登录已取消'))

          return
        }

        this.cancelWait = undefined

        this.close()

        this.state = {
          state: 'unavailable',
          loginTarget: 'browser',
          message:
            '无法启动服务器登录，请确认已安装 util-linux（script）及对应 CLI',
        }

        reject(new Error(this.state.message))
      })

      child.once('close', (code) => {
        clearTimeout(waiting)

        if (this.child === child) {
          this.cancelWait = undefined

          this.close()

          this.state =
            code === 0
              ? undefined
              : {
                  state: 'required',
                  loginTarget: 'browser',
                  message: '授权未完成，请重新登录',
                }
        }

        reject(new Error('登录进程已退出，请重新检查或重试'))
      })
    }).finally(() => {
      if (this.child === child) {
        this.starting = undefined

        this.cancelWait = undefined
      }
    })

    return this.starting
  }

  /** 将一次性授权码写入当前登录进程，不拼接为命令或持久化。
   * @param payload 用户在授权页面获得的一次性授权码。
   */
  async submit(payload: unknown): Promise<RemoteCliAuthentication> {
    const value = payload as { authorizationCode?: unknown } | null
    const code = value?.authorizationCode

    if (
      !value ||
      Object.keys(value).length !== 1 ||
      typeof code !== 'string' ||
      !code.trim() ||
      code.length > 4096 ||
      new RegExp('\\s').test(code) ||
      [...code].some(
        (character) =>
          character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    ) {
      throw new Error('请输入有效的一次性授权码')
    }

    if (!this.child || !this.state?.authorizationCodeRequired) {
      throw new Error('当前没有等待授权码的登录，请重新登录')
    }
    const child = this.child

    this.output = ''

    this.state = {
      state: 'pending',
      loginTarget: 'browser',
      authorizationUrl: this.state.authorizationUrl,
      authorizationCodeRequired: false,
      pollIntervalMs: 2000,
    }

    await new Promise<void>((resolve, reject) =>
      child.stdin.write(code + '\n', (error) =>
        error ? reject(new Error('授权码提交失败，请重新登录')) : resolve(),
      ),
    )

    return this.state || { state: 'required', loginTarget: 'browser' }
  }
}
