/** 校验 CLI 提供的官方 HTTPS 授权地址，兼容手机和电脑浏览器。
 * @param provider 发起登录的 CLI。
 * @param value CLI 返回的授权网址。
 */
export function cliAuthorizationUrl(
  provider: 'codex' | 'codex2' | 'codex3' | 'grok' | 'claude' | 'gemini',
  value: unknown,
) {
  if (typeof value !== 'string') {
    throw new Error('登录服务未返回授权地址，请重试')
  }

  const match = new RegExp(
    '^https:\\/\\/([a-z\\d.-]+)(?::443)?(?:[/?#][^\\s\\\\]*)?$',
    'i',
  ).exec(value)
  const host = match?.[1].toLowerCase()
  const allowed =
    host &&
    (isCodexProvider(provider)
      ? ['auth.openai.com', 'chatgpt.com'].includes(host)
      : provider === 'claude'
        ? [
            'claude.ai',
            'platform.claude.com',
            'console.anthropic.com',
            'claude.com',
          ].includes(host)
        : provider === 'gemini'
          ? host === 'accounts.google.com'
          : provider === 'grok' &&
            ['auth.x.ai', 'accounts.x.ai', 'grok.com'].includes(host))

  if (!allowed) {
    throw new Error('登录服务返回了无效授权地址，请更新电脑端 CLI 后重试')
  }

  return value
}
import { isCodexProvider } from './apiConnections'
