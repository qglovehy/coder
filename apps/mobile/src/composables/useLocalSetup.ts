import { localSetupConnection } from '../services/localSetup'
import { usePreferencesStore } from '../store/preferences'
import { normalizePreferences } from '../store/preferencesPersistence'

/** 在工作区建立连接之前消费本机安装器参数，其他平台沿用正常连接流程。 */
export function useLocalSetup() {
  // #ifdef H5
  if (typeof window === 'undefined') {
    return
  }

  const setup = localSetupConnection(window.location.href)
  let containerSetup: string | null = null

  try {
    containerSetup =
      window.sessionStorage?.getItem('coder-container-connection') || null

    if (containerSetup) {
      window.sessionStorage.removeItem('coder-container-connection')
    }
  } catch {
    // 浏览器禁用会话存储时保留普通连接入口。
  }

  if (containerSetup) {
    try {
      const value = JSON.parse(containerSetup) as {
        token?: unknown
        preferences?: unknown
      }

      if (
        typeof value.token === 'string' &&
        value.token.length > 0 &&
        value.token.length <= 2048
      ) {
        const agentUrl =
          (window.location.protocol === 'https:' ? 'wss://' : 'ws://') +
          window.location.host +
          '/agent'
        const preferences = usePreferencesStore()
        const saved = normalizePreferences(value.preferences)

        if (value.preferences && typeof value.preferences === 'object') {
          preferences.$patch({
            themeMode: saved.themeMode,
            themeColor: saved.themeColor,
            userSettings: saved.userSettings,
            promptCategories: saved.promptCategories,
            rightPanel: saved.rightPanel,
            sidebarWidths: saved.sidebarWidths,
            sidebarCollapsed: saved.sidebarCollapsed,
            codexUsageWarningEnabled: saved.codexUsageWarningEnabled,
            cliProfiles: saved.cliProfiles,
            cliProvider: saved.cliProvider,
            modelId: saved.modelId,
            effort: saved.effort,
            fast: saved.fast,
          })
        }

        preferences.$patch({
          agentUrl,
          agentToken: value.token,
          connectionAddresses: {
            ...preferences.connectionAddresses,
            local: agentUrl,
          },
        })
      }
    } catch {
      // 无效交接数据不改变已有连接。
    }
  }

  if (setup) {
    window.history.replaceState(window.history.state, '', setup.cleanUrl)

    if (setup.connection) {
      const preferences = usePreferencesStore()

      preferences.$patch({
        ...setup.connection,
        connectionAddresses: {
          ...preferences.connectionAddresses,
          local: setup.connection.agentUrl,
        },
      })
    }
  }
  // #endif
}
