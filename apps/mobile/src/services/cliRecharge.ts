import type { RemoteUsage } from '../types/protocol'
import type { CliProvider } from './cliProfiles'
import { isApiProvider, isCodexProvider } from '@coder/protocol/apiConnections'
import { usageWindows } from './usageWindows'

/** 余额或额度确已耗尽时返回当前 CLI 的官网入口，未知数据不视为零。
 * @param snapshot 当前接入返回的真实余额及额度。
 * @param provider 当前选择的 CLI，API Key 接入不提供充值入口。
 */
export function cliRechargeUrl(snapshot: RemoteUsage, provider: CliProvider) {
  if (isApiProvider(provider)) {
    return ''
  }

  const depleted = snapshot.balances?.length
    ? snapshot.balances.every((balance) =>
        new RegExp('^[+-]?0+(?:\\.0+)?$').test(balance.total.trim()),
      )
    : usageWindows(snapshot, provider).some(
        ({ window }) =>
          window &&
          Number.isFinite(window.usedPercent) &&
          window.usedPercent >= 100,
      )

  if (!depleted) {
    return ''
  }

  if (isCodexProvider(provider)) {
    return 'https://chatgpt.com/codex/settings/usage'
  }

  return {
    deepseek: 'https://platform.deepseek.com/usage',
    grok: 'https://grok.com',
    claude: undefined,
    gemini: undefined,
  }[provider]
}
