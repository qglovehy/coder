import { cliAuthorizationUrl } from '@coder/protocol/cliAuthentication'

/** 校验登录页声明的回环回调，禁止将用户输入作为任意网络请求目标。
 * @param authorizationUrl 当前 Codex 进程返回的官方授权页。
 */
export function codexLoginRedirect(authorizationUrl: string) {
  const authorization = new URL(cliAuthorizationUrl('codex', authorizationUrl))
  const redirects = authorization.searchParams.getAll('redirect_uri')
  const states = authorization.searchParams.getAll('state')
  let redirect: URL

  try {
    redirect = new URL(redirects[0])
  } catch {
    throw new Error('Codex 未返回有效登录回调，请更新 CLI 后重试')
  }

  if (
    redirects.length !== 1 ||
    states.length !== 1 ||
    !states[0] ||
    redirect.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname) ||
    !redirect.port ||
    Number(redirect.port) < 1024 ||
    redirect.pathname !== '/auth/callback' ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash
  ) {
    throw new Error('Codex 未返回有效登录回调，请更新 CLI 后重试')
  }

  return { redirect, state: states[0] }
}

/** 验证本次授权的回调地址，仅向原 CLI 的回环监听端口转交 code 与 state。
 * @param authorizationUrl 当前登录的官方授权页。
 * @param payload 用户回填的完整回调地址。
 */
export function codexLoginCallbackUrl(
  authorizationUrl: string,
  payload: unknown,
) {
  const value = payload as { callbackUrl?: unknown } | null
  const text = value?.callbackUrl

  if (
    !value ||
    Object.keys(value).length !== 1 ||
    typeof text !== 'string' ||
    text.length > 16384 ||
    !text.trim() ||
    new RegExp('[\\s\\\\]').test(text.trim()) ||
    [...text].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  ) {
    throw new Error('请粘贴授权后地址栏中的完整回调地址')
  }

  const expected = codexLoginRedirect(authorizationUrl)
  let callback: URL

  try {
    callback = new URL(text.trim())
  } catch {
    throw new Error('请粘贴授权后地址栏中的完整回调地址')
  }

  if (
    callback.origin !== expected.redirect.origin ||
    callback.pathname !== expected.redirect.pathname ||
    callback.username ||
    callback.password ||
    callback.hash ||
    callback.searchParams.getAll('state').length !== 1 ||
    callback.searchParams.get('state') !== expected.state ||
    callback.searchParams.getAll('code').length !== 1 ||
    !callback.searchParams.get('code') ||
    callback.searchParams.has('error')
  ) {
    throw new Error('回调地址与当前登录不匹配，请重新打开本次登录链接')
  }

  const target = new URL(expected.redirect)

  target.searchParams.set('code', callback.searchParams.get('code')!)

  target.searchParams.set('state', expected.state)

  return target
}

/** 读完 CLI 的响应再收尾，不保留正文，避免提前断开成功页造成授权中断。
 * @param response 官方 CLI 的本机 HTTP 响应。
 */
async function drainLoginResponse(response: Response) {
  const reader = response.body?.getReader()

  if (!reader) {
    return
  }
  let bytes = 0

  try {
    while (true) {
      const chunk = await reader.read()

      if (chunk.done) {
        break
      }

      bytes += chunk.value.byteLength

      if (bytes > 1024 * 1024) {
        await reader.cancel()

        throw new Error('登录响应超过允许大小')
      }
    }
  } finally {
    reader.releaseLock()
  }
}

/** 交回官方 CLI；仅跟进同端口的成功页，不跟随外部重定向或公开响应内容。
 * @param callback 已通过本次登录校验的固定回环地址。
 * @param signal 当前提交的取消信号。
 */
export async function completeCodexLoginCallback(
  callback: URL,
  signal: AbortSignal,
) {
  try {
    const options = {
      redirect: 'manual' as const,
      signal,
      headers: { Connection: 'close' },
    }
    const response = await fetch(callback, options)
    const location = response.headers.get('location')

    await drainLoginResponse(response)

    if (response.status === 302 && location) {
      const next = new URL(location, callback)

      if (
        next.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(next.hostname) &&
        next.port === callback.port &&
        next.pathname === '/success' &&
        !next.username &&
        !next.password &&
        !next.hash
      ) {
        const success = new URL('/success', callback)
        const completed = await fetch(success, options)

        await drainLoginResponse(completed)

        if (!completed.ok) {
          throw new Error('callback failed')
        }
      } else {
        // 新版 CLI 的托管成功页已完成退出，不向网页继续传递或请求令牌地址。
        cliAuthorizationUrl('codex', next.href)
      }
    } else if (!response.ok) {
      throw new Error('callback failed')
    }
  } catch {
    throw new Error('登录结果提交失败，请重新检查登录状态或重新登录')
  }
}
