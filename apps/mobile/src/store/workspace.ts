import { defineStore } from 'pinia'
import type { CliProvider } from '@coder/protocol/apiConnections'
import type { RemoteConversation } from '@/types/protocol'

/** 统一工作区共享状态，网络请求和生命周期仍由 composable 协调。 */
export const useWorkspaceStore = defineStore('workspace', {
  state: () => ({
    connecting: false,
    connectionError: '',
    connectionVisible: false,
    switchingCli: false,
    executionLoading: false,
    cliCapabilities: [] as string[],
    cliProviders: [] as CliProvider[],
    cliRunningProviders: [] as CliProvider[],
    workspaceWarnings: {} as Partial<Record<CliProvider, string>>,
    sidebarVisible: false,
    draft: '',
    managedThread: null as RemoteConversation | null,
    managementAction: 'rename' as 'rename' | 'archive',
    managementLoading: false,
    managementError: '',
    fetchingDesktopThreadId: '',
    submitting: false,
    submittedHistory: [] as string[],
    foreground: true,
    restoringConnection: false,
    cliInitializing: false,
    remoteQueueSending: false,
  }),
})
