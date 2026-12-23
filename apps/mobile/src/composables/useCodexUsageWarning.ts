import { watch } from 'vue'
import { isCodexProvider } from '@coder/protocol/apiConnections'
import { usePreferencesStore } from '../store/preferences'
import { useUsageStore } from '../store/usage'
import { codexWindows, usageRemainingPercent } from '../services/usageWindows'
import { message } from '../services/message'

/** 监听当前账号的五小时额度，每个真实重置周期只提醒一次。
 * @param active 当前页面可见、已解锁且额度连接可用时才展示提示。
 */
export function useCodexUsageWarning(active: () => boolean) {
  const preferences = usePreferencesStore()
  const usage = useUsageStore()

  watch(
    [
      () => usage.snapshot,
      () => preferences.codexUsageWarningEnabled,
      () => preferences.modelContext,
      () => preferences.cliProvider,
      active,
    ],
    () => {
      const snapshot = usage.snapshot

      if (
        !active() ||
        !preferences.codexUsageWarningEnabled ||
        !isCodexProvider(preferences.cliProvider) ||
        snapshot.unavailableReason ||
        snapshot.accountAvailable === false
      ) {
        return
      }

      const window = codexWindows(snapshot)[0].window

      if (
        !window ||
        !Number.isFinite(window.usedPercent) ||
        window.usedPercent < 90 ||
        window.usedPercent > 100 ||
        !Number.isFinite(window.resetsAt) ||
        window.resetsAt <= Date.now() / 1000
      ) {
        return
      }

      const key = preferences.modelContext

      if (preferences.codexUsageWarningCycles[key] === window.resetsAt) {
        return
      }

      preferences.codexUsageWarningCycles = Object.fromEntries(
        [
          ...Object.entries(preferences.codexUsageWarningCycles).filter(
            ([context, reset]) => context !== key && reset > Date.now() / 1000,
          ),
          [key, window.resetsAt],
        ].slice(-30),
      )

      message.warning(
        `Codex 5 小时额度仅剩 ${usageRemainingPercent(window.usedPercent)}%`,
      )
    },
    { immediate: true },
  )
}
