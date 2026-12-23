import type { RemoteCliAuthentication } from '@coder/protocol/remote'
import { cliAuthorizationUrl } from '@coder/protocol/cliAuthentication'
import type { CodexRpcClient } from './CodexRpcClient'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolveAgentCodexHome, resolveCodexBinary } from '../config/codex'
import { launchWindowsDesktop } from '../services/DesktopLauncher'
import {
  codexLoginRedirect,
  codexLoginCallbackUrl,
  completeCodexLoginCallback,
} from './CodexLoginCallback'

const execute = promisify(execFile)

/** 将 CLI 明确返回的失败原因转换为安全提示，不展示包含授权码或令牌的原始错误。
 * @param value account/login/completed 返回的错误信息。
 */
function loginFailureMessage(value: unknown) {
  const error = typeof value === 'string' ? value : ''
  const status = error.match(
    new RegExp('\\b(?:HTTP|status(?:\\s+code)?)[\\s:=]*(\\d{3})\\b', 'i'),
  )?.[1]
  const http = status ? '（HTTP ' + status + '）' : ''

  if (new RegExp('state mismatch', 'i').test(error)) {
    return '登录回调与当前 CLI 不匹配，请重新发起登录。'
  }

  if (new RegExp('invalid_grant', 'i').test(error)) {
    return '授权码被拒绝，可能已使用、失效或与当前登录不匹配，请重新发起登录。'
  }

  if (
    new RegExp('persist|save.*credential|read.only|keyring', 'i').test(error)
  ) {
    return '登录凭据保存失败，请检查代理配置目录权限后重试。'
  }

  if (
    new RegExp(
      'workspace.*(?:restrict|allow)|(?:restrict|allow).*workspace',
      'i',
    ).test(error)
  ) {
    return '当前账号不符合工作区登录限制，请使用允许的账号。'
  }

  if (new RegExp('token exchange|exchange.*token', 'i').test(error)) {
    return (
      'Codex 交换登录凭据失败' +
      http +
      '，请检查代理访问授权服务的网络和账号权限。'
    )
  }

  if (new RegExp('timed?\\s*out|timeout', 'i').test(error)) {
    return '登录请求超时，请检查代理网络后重新登录。'
  }

  if (new RegExp('expired', 'i').test(error)) {
    return 'CLI 返回授权已失效，请重新发起登录。'
  }

  if (new RegExp('cancel|interrupt|not completed', 'i').test(error)) {
    return '登录已取消或中断，请重新登录。'
  }

  if (status) {
    return '登录服务请求失败' + http + '，请检查代理网络和账号权限。'
  }

  return 'Codex 登录未完成，请查看代理登录日志后重试。'
}

/** 在代理所在电脑打开官方登录页，让本机回调交回同一个 Codex 进程。
 * @param value Codex 返回的官方浏览器登录地址。
 */
export async function openCodexLoginBrowser(value: string) {
  const url = cliAuthorizationUrl('codex', value)
  const options = { windowsHide: true, timeout: 10000 }

  if (process.platform === 'win32') {
    await launchWindowsDesktop('codexLogin', url)

    return
  }

  await execute(
    process.platform === 'darwin' ? 'open' : 'xdg-open',
    [url],
    options,
  )
}

/** 用只读 CLI 命令核对文件凭据，识别常驻 app-server 尚未感知的外部登出。 */
export function readLocalCodexLogin(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    execFile(
      resolveCodexBinary(),
      ['--config', 'cli_auth_credentials_store="file"', 'login', 'status'],
      {
        env: { ...process.env, CODEX_HOME: resolveAgentCodexHome() },
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 32768,
        encoding: 'utf8',
      },
      (cause, stdout, stderr) => {
        if (!cause) {
          resolve(true)
        } else if (
          cause.code === 1 &&
          new RegExp('not logged in', 'i').test(stdout + stderr)
        ) {
          resolve(false)
        } else {
          reject(
            new Error('无法核对 Codex 本地登录状态，请检查电脑端 CLI 后重试'),
          )
        }
      },
    )
  })
}

/** 由 Codex 维护本地凭据，远端仅接收登录进度。 */
export class CodexAuthentication {
  private flow?: RemoteCliAuthentication
  private starting?: Promise<RemoteCliAuthentication>
  private loginId?: string
  private browserUrl?: string
  private loggingOut?: Promise<RemoteCliAuthentication>
  private submitting?: Promise<RemoteCliAuthentication>
  private callbackAbort?: AbortController

  /** 监听当前进程的授权结果，清理已结束或失败的登录状态。
   * @param rpc 当前代理的 Codex 协议连接。
   * @param localLogin 可选的本地 CLI 登录复核，避免常驻进程沿用已登出的账号缓存。
   * @param openBrowser 打开代理所在电脑的浏览器，测试注入无外部操作的实现。
   * @param platform 运行平台，用于服务器授权交接。
   */
  constructor(
    private rpc: CodexRpcClient,
    private localLogin?: () => Promise<boolean>,
    private openBrowser = openCodexLoginBrowser,
    private platform = process.platform,
  ) {
    rpc.on('notification', (method, value) => {
      if (
        method !== 'account/login/completed' ||
        !value ||
        value.loginId !== this.loginId
      ) {
        return
      }

      this.loginId = undefined

      this.browserUrl = undefined

      this.flow = value.success
        ? undefined
        : {
            state: 'required',
            ...(this.platform === 'linux'
              ? { loginTarget: 'browser' as const }
              : {}),
            message: loginFailureMessage(value.error),
          }
    })
  }

  /** 查询当前提供商是否确实需要登录，不把自定义无需授权的模型判为未登录。 */
  async read(): Promise<RemoteCliAuthentication> {
    if (this.loggingOut) {
      return this.loggingOut
    }

    const result = await this.rpc.request<{
      account: unknown
      requiresOpenaiAuth: boolean
    }>('account/read', { refreshToken: false })

    if (typeof result.requiresOpenaiAuth !== 'boolean') {
      throw new Error('Codex 未返回有效登录状态，请更新电脑端 CLI')
    }

    if (
      !result.requiresOpenaiAuth ||
      (result.account && (!this.localLogin || (await this.localLogin())))
    ) {
      this.flow = undefined

      this.browserUrl = undefined

      return { state: 'authenticated' }
    }

    return (
      this.flow || {
        state: 'required',
        ...(this.platform === 'linux'
          ? { loginTarget: 'browser' as const }
          : {}),
      }
    )
  }

  /** 合并重复登录点击，使用与普通 CLI 一致的本机浏览器回调流程。 */
  login(): Promise<RemoteCliAuthentication> {
    if (this.loggingOut) {
      return this.loggingOut
    }

    if (this.starting) {
      return this.starting
    }

    const pending = (async () => {
      const current = await this.read()

      if (current.state === 'authenticated') {
        return current
      }

      if (current.state === 'pending') {
        return this.showBrowserLogin()
      }

      const result = await this.rpc.request<{
        loginId: string
        authUrl: string
      }>('account/login/start', {
        type: 'chatgpt',
      })

      if (!result.loginId) {
        throw new Error('Codex 未返回登录信息，请更新电脑端 CLI 后重试')
      }

      this.loginId = result.loginId

      try {
        this.browserUrl = cliAuthorizationUrl('codex', result.authUrl)

        if (this.platform === 'linux') {
          codexLoginRedirect(this.browserUrl)
        }

        this.flow = {
          state: 'pending',
          loginTarget: 'computer',
          pollIntervalMs: 3000,
          ...(this.platform === 'linux'
            ? {
                loginTarget: 'browser' as const,
                authorizationUrl: this.browserUrl,
                authorizationCallbackRequired: true,
              }
            : {}),
        }
      } catch (cause) {
        try {
          await this.rpc.request('account/login/cancel', {
            loginId: this.loginId,
          })
        } finally {
          this.loginId = undefined

          this.browserUrl = undefined

          this.flow = undefined
        }

        throw cause
      }

      return this.showBrowserLogin()
    })()

    this.starting = pending

    const clear = () => {
      this.starting = undefined
    }

    void pending.then(clear, clear)

    return pending
  }

  /** 将用户回填的授权结果交给本次登录的官方 CLI，不交换或保存令牌。
   * @param payload 当前授权页最终跳转到的完整回调地址。
   */
  configure(payload: unknown): Promise<RemoteCliAuthentication> {
    if (
      this.platform !== 'linux' ||
      this.loggingOut ||
      !this.loginId ||
      !this.browserUrl ||
      !this.flow?.authorizationCallbackRequired
    ) {
      throw new Error('当前没有等待回调地址的登录，请重新登录')
    }

    if (this.submitting) {
      throw new Error('正在提交登录结果，请稍候')
    }

    const callback = codexLoginCallbackUrl(this.browserUrl, payload)
    const flow = this.flow
    const controller = new AbortController()

    this.callbackAbort = controller

    this.submitting = (async () => {
      await completeCodexLoginCallback(
        callback,
        AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      )

      if (this.loggingOut || controller.signal.aborted) {
        throw new Error('登录已取消')
      }

      if (this.flow === flow) {
        this.flow = { ...flow, authorizationCallbackRequired: false }
      }

      return this.read()
    })().finally(() => {
      this.submitting = undefined

      this.callbackAbort = undefined
    })

    return this.submitting
  }

  /** 通过官方协议退出账号，清除未完成授权并核实持久化结果。 */
  logout(): Promise<RemoteCliAuthentication> {
    this.loggingOut ||= (async (): Promise<RemoteCliAuthentication> => {
      this.callbackAbort?.abort()

      if (this.submitting) {
        // 退出主动取消本次网络交接，提交方仍收到失败，不阻止用户退出。
        await this.submitting.catch(() => {})
      }

      await this.starting

      if (this.loginId) {
        await this.rpc.request('account/login/cancel', {
          loginId: this.loginId,
        })
      }

      await this.rpc.request('account/logout', null)

      this.loginId = undefined

      this.browserUrl = undefined

      this.flow = undefined

      const result = await this.rpc.request<{ account: unknown }>(
        'account/read',
        {
          refreshToken: false,
        },
      )

      if (result.account || (this.localLogin && (await this.localLogin()))) {
        throw new Error('Codex 退出未完成，请重新检查登录状态')
      }

      return {
        state: 'required',
        ...(this.platform === 'linux'
          ? { loginTarget: 'browser' as const }
          : {}),
      }
    })().finally(() => {
      this.loggingOut = undefined
    })

    return this.loggingOut
  }

  /** 重开已有登录网页；打开失败时保留登录状态，允许重试并继续查询结果。 */
  private async showBrowserLogin(): Promise<RemoteCliAuthentication> {
    if (!this.flow || !this.browserUrl) {
      throw new Error('登录已结束，请重新检查登录状态')
    }

    const flow = this.flow

    if (this.platform === 'linux') {
      return flow
    }

    try {
      await this.openBrowser(this.browserUrl)

      delete flow.message
    } catch {
      flow.message =
        '无法打开电脑浏览器，请确认已登录 Windows，并检查默认浏览器或桌面启动任务后重试。'
    }

    return flow
  }
}
