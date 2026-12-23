import { createPinia } from 'pinia'
import { persistPreferences } from './preferencesPersistence'

/** 应用唯一的 Pinia 初始化入口，集中注册可持久化的业务状态。 */
export function createApplicationPinia() {
  return createPinia().use(persistPreferences)
}

export { usePreferencesStore } from './preferences'
export { useProjectStore } from './project'
export { useThreadStore } from './thread'
export { useApprovalStore } from './approval'
export { useUsageStore } from './usage'
export { useWorkspaceStore } from './workspace'
export { useComposerStore } from './composer'
export { useApiConnectionsStore } from './apiConnections'
export { usePersistenceStore } from './persistence'
export { useAppLockStore } from './appLock'
