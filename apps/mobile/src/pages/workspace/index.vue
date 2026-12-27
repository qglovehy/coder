<script setup lang="ts">
/* global plus:readonly */
import AppScrollView from '@/components/AppScrollView.vue'
import AppLoadingState from '@/components/AppLoadingState.vue'
import {
  assistantWorkProject,
  workspaceManagementCapability,
} from '../../../../../packages/feature-catalog/src/workspace'
import MotionPresence from '@/components/MotionPresence.vue'
import {
  computed,
  ref,
  nextTick,
  onBeforeUnmount,
  provide,
  reactive,
  shallowRef,
  watch,
  watchEffect,
} from 'vue'
// #ifndef APP-PLUS
import { defineAsyncComponent } from 'vue'
// #endif
import {
  taskModelPickerActions,
  taskModelSource,
} from '@/services/taskModelPicker'
import { createUsageState } from '@/store/usage'
import {
  consumeUsageReset,
  isLocalModelUsage,
  readUsage,
} from '@/services/usage'
import { applicationVisible, pageVisible } from '@/services/platform'
import { openImageTaskKey } from '@/composables/useRichTextFormat'
import { modelEfforts } from '@/services/modelSettings'
import { useWebPage } from '@/composables/useWebPage'
import { onBackPress } from '@dcloudio/uni-app'
import { useWorkspace } from '@/composables/useWorkspace'
import { useComputerBattery } from '@/composables/useComputerBattery'
import { useScreenshotSuggestion } from '@/composables/useScreenshotSuggestion'
import ComputerBattery from './components/battery/ComputerBattery.vue'
import ComputerTemperature from './components/temperature/ComputerTemperature.vue'
import ComputerMemory from './components/memory/ComputerMemory.vue'
import ComputerResourceDetails from './components/memory/ComputerResourceDetails.vue'
import DesktopNetworkStatus from './components/memory/DesktopNetworkStatus.vue'
import { memorySize, networkRateLabels } from './components/memory/computerResourceLabels'
import { useComputerTemperature } from '@/composables/useComputerTemperature'
import { useComputerMemory } from '@/composables/useComputerMemory'
import { useCliUpdates } from '@/composables/useCliUpdates'
import { useSpeechConfiguration } from '@/composables/useSpeechConfiguration'
import { useSidebarLayout } from '@/composables/useSidebarLayout'
import { usePresence } from '@/composables/usePresence'
import { useProjectManagement } from '@/composables/useProjectManagement'
import { useFoldLayout } from '@/composables/useFoldLayout'
import { useApprovalStore } from '@/store/approval'
import AppIcon from '@/components/AppIcon.vue'
// #ifdef H5
import DockerUninstallDialog from './components/settings/DockerUninstallDialog.vue'
// #endif
// #ifdef APP-PLUS
import { onMounted, onUpdated } from 'vue'
import { onReady } from '@dcloudio/uni-app'
import AttachmentPreview from '@/components/AttachmentPreview.vue'
import {
  attachmentPreviewTarget,
  type AttachmentPreviewRequest,
} from '@/services/attachmentPreview'
import AppAssistantPage from './components/assistant/AssistantPage.vue'
import AppAssistantSettings from './components/assistant/AssistantSettings.vue'
import AppKnowledgeCitationDialog from './components/knowledge/KnowledgeCitationDialog.vue'
import AppPersonalKnowledgePage from './components/knowledge/PersonalKnowledgePage.vue'
import AppSkillEditorDialog from './components/settings/SkillEditorDialog.vue'
import AppUserSettingsPanel from './components/settings/UserSettingsPanel.vue'
import AppWebPageReader from '@/components/WebPageReader.vue'
// #endif
import SidebarResizer from '@/components/SidebarResizer.vue'
import AssistantMark from './components/assistant/AssistantMark.vue'
import { useAssistant } from './components/assistant/useAssistant'
import { useAssistantWorkspace } from './components/assistant/useAssistantWorkspace'
import ProjectSidebar from './components/sidebar/ProjectSidebar.vue'
import WorkspaceRightPanel from './components/sidebar/WorkspaceRightPanel.vue'
import ChatStream from './components/chat/ChatStream.vue'
import CliLoginPanel from './components/chat/CliLoginPanel.vue'
import ComposerBar from './components/composer/ComposerBar.vue'
import QueueSteerAllButton from './components/composer/QueueSteerAllButton.vue'
import PluginOutlet from '../../../../../packages/plugin-ui/src/PluginOutlet.vue'
import { transport } from '@/services/transport'
import { knowledgeActivityLabel } from './components/knowledge/knowledgeActivityLabel'
import type {
  KnowledgeEmbeddingState,
  KnowledgeRetrievalActivity,
} from '@coder/protocol/knowledgeEmbedding'
import type { KnowledgeCitation } from '@coder/protocol/personalKnowledge'
import {
  knowledgeMenu,
  type KnowledgePage,
} from './components/knowledge/navigation'
import ConnectionDialog from './components/connection/ConnectionDialog.vue'
import RelaySecretDialog from './components/connection/RelaySecretDialog.vue'
import CliSwitcher from './components/connection/CliSwitcher.vue'
import ApiConnectionsDialog from './components/settings/ApiConnectionsDialog.vue'
import LocalModelsDialog from './components/settings/LocalModelsDialog.vue'
import { useApiConnections } from '@/composables/useApiConnections'
import { useSharedPromptLibrary } from '@/composables/useSharedPromptLibrary'
import { isApiProvider } from '@coder/protocol/apiConnections'
import type { CliProvider } from '@/services/cliProfiles'
import UsagePanel from './components/usage/UsagePanel.vue'
import UsageTrigger from './components/usage/UsageTrigger.vue'
import ApprovalCard from './components/approval/ApprovalCard.vue'
import ManagementDialog from './components/sidebar/ManagementDialog.vue'
import ProjectDialog from './components/sidebar/ProjectDialog.vue'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import {
  usePreferencesStore,
  type WorkspaceRightPanelPreferences,
} from '@/store/preferences'
import { useSkillManagement } from '@/composables/useSkillManagement'
import DesktopPetPendingDialog from './components/sidebar/DesktopPetPendingDialog.vue'
import type { DesktopPetPendingConversation } from '@coder/protocol/desktopPet'
import SpeechConfigurationDialog from './components/settings/SpeechConfigurationDialog.vue'
import MailConfigurationDialog from './components/settings/MailConfigurationDialog.vue'
import type { RemoteUserSettings } from '@/types/protocol'
import {
  activePromptInstructions,
  type PromptCategories,
} from '@/services/promptCategories'
import {
  apiUsageRemaining,
  usageRemainingPercent,
  usageWindows,
  quotaColor,
} from '@/services/usageWindows'
import { formatDecimal } from '@coder/mixed-answer/source'
import MessageToast from '@/components/MessageToast.vue'
import AppDialog from '@/components/AppDialog.vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppLockScreen from '@/components/AppLockScreen.vue'
import { useAppLockStore } from '@/store/appLock'
import { showDialog, dialogNotice, resolveDialog } from '@/services/dialog'
import { message } from '@/services/message'
import { useMessageError } from '@/composables/useMessageError'
import { useAgentRestart } from '@/composables/useAgentRestart'
import { preferencesStorageError } from '@/store/preferencesPersistence'
import { useThemeLifecycle } from '@/composables/useThemeLifecycle'
import { useStartupCover } from '@/composables/useStartupCover'
import { availableResetCredits } from '@coder/protocol/usageResets'
import { formatResetExpiry } from '@/services/usageResetCredits'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import {
  assistantKnowledgeTurnCapability,
  assistantWorkspaceLabel,
} from '@coder/protocol/assistant'
import { isUsageLimitError } from '@/services/usageLimitError'
import { isCodexExitError } from '@/services/workspaceErrors'
import { recordActivity } from '@/services/activityLog'
import { useSoulMemory } from '@/composables/useSoulMemory'
import SoulMemoryNotice from './components/SoulMemoryNotice.vue'
import OmniHeader from './omni/OmniHeader.vue'
import OmniDock from './omni/OmniDock.vue'
import OmniFeatures from './omni/OmniFeatures.vue'
import { isManagementFeature } from './omni/featurePrompts'
import TaskSchedules from './components/TaskSchedules.vue'
import { taskSchedulesCapability } from '@coder/protocol/taskSchedule'
import OmniHistory from './omni/OmniHistory.vue'
import OmniProgress from './omni/OmniProgress.vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'
import OmniCompletion, {
  type OmniCompletionNotice,
} from './omni/OmniCompletion.vue'
import OmniDirectory from './omni/OmniDirectory.vue'
import OmniGreeting from './omni/OmniGreeting.vue'
import OmniProjectIcon from './omni/OmniProjectIcon.vue'
import {
  runningTasks,
  assistantProgressRows,
  orderProgressRows,
  progressRowKey,
  type OmniProgressRow,
} from './omni/progress'
import {
  omniFloatingPanels,
  useOmniMode,
  type OmniDockPanel,
  type OmniFloatingPanel,
  type OmniTemporaryPanel,
} from './omni/useOmniMode'
import { useOmniKeyboard } from './omni/keyboard'
import { copyDraftAttachment } from '@/services/draftFiles'

// App 的 IIFE 输出只支持单个文件，其他平台可按需加载页面。
let workspacePages

// #ifndef APP-PLUS
const workspacePageLoading = {
  loadingComponent: AppLoadingState,
  errorComponent: AppLoadingState,
  delay: 0,
}

workspacePages = {
  AssistantPage: defineAsyncComponent(
    () => import('./components/assistant/AssistantPage.vue'),
  ),
  AssistantSettings: defineAsyncComponent(
    () => import('./components/assistant/AssistantSettings.vue'),
  ),
  KnowledgeCitationDialog: defineAsyncComponent(
    () => import('./components/knowledge/KnowledgeCitationDialog.vue'),
  ),
  PersonalKnowledgePage: defineAsyncComponent({
    ...workspacePageLoading,
    loader: () => import('./components/knowledge/PersonalKnowledgePage.vue'),
  }),
  SkillEditorDialog: defineAsyncComponent(
    () => import('./components/settings/SkillEditorDialog.vue'),
  ),
  UserSettingsPanel: defineAsyncComponent({
    ...workspacePageLoading,
    loader: () => import('./components/settings/UserSettingsPanel.vue'),
  }),
  WebPageReader: defineAsyncComponent(
    () => import('@/components/WebPageReader.vue'),
  ),
}
// #endif

// #ifdef APP-PLUS
workspacePages = {
  AssistantPage: AppAssistantPage,
  AssistantSettings: AppAssistantSettings,
  KnowledgeCitationDialog: AppKnowledgeCitationDialog,
  PersonalKnowledgePage: AppPersonalKnowledgePage,
  SkillEditorDialog: AppSkillEditorDialog,
  UserSettingsPanel: AppUserSettingsPanel,
  WebPageReader: AppWebPageReader,
}
// #endif

const {
  AssistantPage,
  AssistantSettings,
  KnowledgeCitationDialog,
  PersonalKnowledgePage,
  SkillEditorDialog,
  UserSettingsPanel,
  WebPageReader,
} = workspacePages

let desktopPetDestination: string | null = null

// #ifdef H5
if (typeof window !== 'undefined') {
  const desktopPetQuery = window.location.hash.split('?')[1]

  desktopPetDestination = new URLSearchParams(desktopPetQuery).get('desktopPet')
}
// #endif

const theme = useThemeLifecycle()
const preferences = usePreferencesStore()

useStartupCover()

// #ifdef APP-PLUS
if (typeof plus !== 'undefined' && plus.os?.name === 'Android') {
  onReady(() => {
    try {
      plus.android.invoke(
        'com.coder.nativebridge.StartupDiagnosticsActivity',
        'ready',
      )
    } catch {
      // 旧调试基座未内置启动诊断页。
    }
  })
}
// #endif

const appLock = useAppLockStore()
const apiConnections = useApiConnections()
const {
  active: omniActive,
  setActive: saveOmniMode,
  panelPins: omniPanelPins,
  setPanelPinned: saveOmniPanelPin,
} = useOmniMode(desktopPetDestination === null)
const workspace = useWorkspace(
  desktopPetDestination === 'pending' || desktopPetDestination === 'knowledge',
  (provider) =>
    apiConnections.localConnections.value.some(({ id }) => id === provider),
  () => omniActive.value,
  showPickedProject,
)
const workspaceArea = ref<'chat' | 'knowledge' | 'assistant'>(
  desktopPetDestination === 'knowledge' ? 'knowledge' : 'chat',
)
const knowledgePage = ref<KnowledgePage>('overview')
let knowledgeReturnArea: 'chat' | 'assistant' = 'chat'
const omniKnowledgeOpen = computed(
  () => omniActive.value && workspaceArea.value === 'knowledge',
)
const omniKnowledgeSections = [
  { value: 'overview', label: '首页' },
  { value: 'sources', label: '资料库' },
  { value: 'notes', label: '笔记' },
  { value: 'profile', label: '个人画像' },
  { value: 'settings', label: '设置' },
] as const

useOmniKeyboard()
const omniPanel = ref<OmniDockPanel | null>(null)
const omniTemporaryPanel = ref<OmniTemporaryPanel | null>(null)
const omniProgressOpen = computed(
  () => omniPanelPins.progress || omniTemporaryPanel.value === 'progress',
)
const omniFeaturesOpen = computed(() => omniTemporaryPanel.value === 'features')
const omniHistoryOpen = computed(
  () =>
    !omniFeaturesOpen.value &&
    (omniPanelPins.history || omniTemporaryPanel.value === 'history'),
)

for (const panel of [...omniFloatingPanels, 'features'] as const) {
  useOutsideDismiss(
    computed({
      get: () => omniActive.value && omniTemporaryPanel.value === panel,
      set: (open) => {
        if (!open) {
          closeOmniFloatingPanel(panel)
        }
      },
    }),
    '#omni-' + panel + '-panel, .omni-' + panel + '-trigger, .omni-completion',
  )
}

const omniLogin = ref(false)
const omniProjectChanging = ref(false)
const omniProjectChat = ref(false)
const omniAutoSelectionPending = ref(omniActive.value)
let basicArea: typeof workspaceArea.value = 'chat'

const {
  projects,
  threads,
  usage,
  attachments,
  connecting,
  connected,
  initialConnectionPending,
  connectionError,
  visibleThreadError,
  connectionVisible,
  usageAvailable,
  localModel,
  canSwitchCli,
  sidebarVisible,
  draft,
  inputHistory,
  skillCatalog,
  projectPicker,
  promptQueue,
  models,
  model,
  effort,
  fast,
  status,
  managedThread,
  managementAction,
  managementLoading,
  managementError,
} = workspace
const assistantSupported = computed(() =>
  workspace.cliCapabilities.value.includes('assistant'),
)
const omniStarting = computed(
  () => omniActive.value && workspace.initialConnectionPending.value,
)
const omniAssistant = computed(
  () =>
    omniActive.value &&
    assistantSupported.value &&
    !omniProjectChat.value &&
    !omniLogin.value,
)
const personal = computed(() =>
  omniActive.value ? omniAssistant.value : workspaceArea.value === 'assistant',
)
const assistant = useAssistant(
  () => connected.value && !connecting.value && assistantSupported.value,
  () => personal.value,
)
const omniModelStatus = computed(() => {
  const personalSession = omniAssistant.value
  const modelId = personalSession ? assistant.active.value.id : model.value
  const catalog = personalSession ? assistant.pickerModels.value : models.value
  const selected = catalog.find(({ id }) => id === modelId)

  return {
    provider: personalSession
      ? selected?.source || preferences.cliProvider
      : preferences.cliProvider,
    levels: modelEfforts(selected),
    effort: personalSession ? assistant.active.value.effort : effort.value,
    fast: !personalSession && !!selected?.fastServiceTier && fast.value,
  }
})
const assistantSessionTitle = computed(() =>
  assistant.sessions.value
    .find((item) => item.id === assistant.session.value)
    ?.title.replace(new RegExp('\\s+', 'g'), ' ')
    .trim(),
)
const connectionBannerVisible = ref(false)
const unavailableStorage = ref<{
  status: 'offline' | 'missing'
  path?: string
  target?: string
}>()
const restartRequired = computed(
  () => connected.value && isCodexExitError(connectionError.value),
)

/** 确认 Codex 退出后的代理重启，并等待连接自动恢复。 */
async function confirmAgentRestart() {
  const result = await showDialog({
    title: '重启电脑代理',
    content:
      'Codex 进程已退出。重启代理会短暂断开连接，完成后自动恢复，是否继续？',
    confirmText: '重启并连接',
  })

  return result.confirm
}

const agentRestart = useAgentRestart({
  connected: () => connected.value,
  confirm: confirmAgentRestart,
  request: () => transport.request<{ restarting: true }>('device.restart'),
})

/** 在线且 Codex 已退出时重启代理，其余状态打开原连接设置。 */
function openConnectionOrRestart() {
  if (restartRequired.value) {
    void agentRestart.restart()

    return
  }

  connectionVisible.value = true
}

// #ifdef H5
watch(
  [connected, () => preferences.agentUrl],
  ([online, agentUrl], _previous, onCleanup) => {
    unavailableStorage.value = undefined

    if (online || typeof window === 'undefined') {
      return
    }
    let agentHost = window.location.hostname

    if (agentUrl) {
      try {
        agentHost = new URL(agentUrl).hostname
      } catch {
        return
      }
    }

    if (!['localhost', '127.0.0.1', '[::1]'].includes(agentHost)) {
      return
    }

    const controller = new AbortController()
    let checking = false

    /** Ask the local web service whether an offline agent lost access to its data disk. */
    async function checkLocalStorage() {
      if (checking) {
        return
      }

      checking = true

      try {
        const response = await fetch('/__coder/storage/status', {
          signal: controller.signal,
        })
        const state = response.ok ? await response.json() : null

        if (!controller.signal.aborted) {
          unavailableStorage.value =
            state?.status === 'offline' || state?.status === 'missing'
              ? state
              : undefined
        }
      } catch {
        // A remote or older web server may have no local storage status endpoint.
      } finally {
        checking = false
      }
    }

    void checkLocalStorage()
    const timer = setInterval(checkLocalStorage, 8000)

    onCleanup(() => {
      clearInterval(timer)

      controller.abort()
    })
  },
  { immediate: true },
)
// #endif

// 普通断线持续六秒才展示横幅；连接恢复或卸载时取消等待。
watch(
  connected,
  (online, _previous, onCleanup) => {
    connectionBannerVisible.value = false

    if (online) {
      return
    }

    const timer = setTimeout(() => {
      connectionBannerVisible.value = true
    }, 6000)

    onCleanup(() => clearTimeout(timer))
  },
  { immediate: true, flush: 'sync' },
)

// 全能模式离线时打开连接入口；Codex 退出时两种模式都提供重启入口。
watch(
  [
    connected,
    connecting,
    initialConnectionPending,
    restartRequired,
    unavailableStorage,
    omniActive,
  ],
  ([online, pending, initialPending, restart, unavailable, omni]) => {
    if (
      !unavailable &&
      !pending &&
      !initialPending &&
      (restart || (omni && !online))
    ) {
      connectionVisible.value = true
    }
  },
  { immediate: true },
)

const { mode, width, contentWidth, viewportStyle } = useFoldLayout()

const memoryAvailable = computed(
  () => connected.value && workspace.supports('device.memory'),
)
const computerMemory = useComputerMemory(
  () => memoryAvailable.value,
  () => preferences.agentContext,
)
const resourceDetailsSection = ref<'sessions' | 'network' | null>(null)
const resourceMonitorEnabled = computed(
  () => memoryAvailable.value && computerMemory.status.value?.enabled,
)
const computerBattery = useComputerBattery(() => resourceMonitorEnabled.value === true)
const computerTemperature = useComputerTemperature(() => resourceMonitorEnabled.value === true)
const desktopNetworkVisible = computed(
  () => width.value > 600 && resourceMonitorEnabled.value,
)
const desktopNetworkRates = computed(() => {
  const snapshot = computerMemory.snapshot.value

  return networkRateLabels((snapshot?.host ?? snapshot)?.network)
})
const rightPanelMemoryVisible = computed(
  () => preferences.rightPanel.memory && resourceMonitorEnabled.value === true,
)
const readResourceProcesses = computed(() =>
  workspace.supports('device.processMemory')
    ? computerMemory.readProcesses
    : undefined,
)

watch([resourceMonitorEnabled, () => preferences.agentContext], () => {
  resourceDetailsSection.value = null
})

let workspacePlatform: 'app' | 'h5' | 'other' = 'other'

// #ifdef APP-PLUS
workspacePlatform = 'app'

// #endif
// #ifdef H5
workspacePlatform = 'h5'
// #endif
const sidebar = useSidebarLayout(mode, width)
const sidebarOpen = computed(() =>
  mode.value === 'compact' ? sidebarVisible.value : !sidebar.collapsed.value,
)
const workspaceMain = ref<HTMLElement | { $el: HTMLElement } | null>(null)
const measuredMainWidth = ref<number>()
const chatColumnWidth = 780
const chatColumnPadding = 34
const rightPanelOffset = 10
const rightPanelRailWidth = 40
const rightPanelGap = 8
const knowledgeActivity = ref<
  KnowledgeRetrievalActivity & { threadId: string; previousTurnId?: string }
>()
const latestTurn = computed(() => {
  const turns = threads.current?.turns

  return turns?.[turns.length - 1]
})
const activeKnowledgeActivity = computed(() =>
  workspace.currentKnowledgeScope.value.length &&
  threads.current?.id === knowledgeActivity.value?.threadId &&
  latestTurn.value?.id === knowledgeActivity.value?.previousTurnId
    ? knowledgeActivity.value
    : undefined,
)
const visibleCitations = computed(() => {
  const saved = latestTurn.value?.knowledgeCitations ?? []
  const live = activeKnowledgeActivity.value

  if (live && latestTurn.value?.status !== 'inProgress') {
    return live.citations ?? []
  }

  return workspace.currentKnowledgeScope.value.length
    ? saved
    : saved.filter(({ origin }) => origin === 'soul')
})
const knowledgeCollapsed = ref(false)
type RightPanelSection =
  'memoryCollapsed' | 'promptsCollapsed' | 'knowledgeCollapsed'

const rightPanelPreview = ref<RightPanelSection | null>(null)
const rightPanelVisible = computed(
  () =>
    !appLock.locked &&
    (personal.value
      ? connected.value && assistantSupported.value
      : workspaceArea.value === 'chat') &&
    (rightPanelMemoryVisible.value ||
      preferences.rightPanel.prompts ||
      (!personal.value &&
        Boolean(
          activeKnowledgeActivity.value || visibleCitations.value.length,
        ))),
)
const rightPanelWidth = computed(() =>
  Math.min(310, Math.max(228, width.value * 0.17)),
)
const rightPanelAutoCollapsed = computed(() => {
  if (mode.value !== 'expanded' || !rightPanelVisible.value) {
    return false
  }

  const targetWidth =
    contentWidth.value - (sidebar.collapsed.value ? 0 : sidebar.width.value)
  const mainWidth = Math.min(
    targetWidth,
    measuredMainWidth.value ?? targetWidth,
  )
  const rightGutter =
    Math.max(0, mainWidth - chatColumnWidth) / 2 + chatColumnPadding

  return rightGutter < rightPanelWidth.value + rightPanelGap
})
const rightPanelLayout = computed(() => {
  const railGutter = rightPanelOffset + rightPanelRailWidth + rightPanelGap
  const columnReduction =
    mode.value === 'expanded' && rightPanelVisible.value
      ? 2 * (railGutter - chatColumnPadding)
      : 0

  return {
    '--chat-column-width': `min(${chatColumnWidth}px, calc(100% - ${columnReduction}px))`,
    '--chat-column-padding': chatColumnPadding + 'px',
    '--right-panel-width': rightPanelWidth.value - rightPanelOffset + 'px',
    '--right-panel-offset': rightPanelOffset + 'px',
    '--right-panel-rail-width': rightPanelRailWidth + 'px',
  }
})

// #ifdef H5
// 等左栏实际腾出空间再展开，避免在左栏收起动画途中盖住消息。
watch(workspaceMain, (root, _previous, onCleanup) => {
  if (!root || typeof ResizeObserver === 'undefined') {
    return
  }

  const element = '$el' in root ? root.$el : root
  const observer = new ResizeObserver(([entry]) => {
    measuredMainWidth.value = entry.contentRect.width || undefined
  })

  observer.observe(element)

  onCleanup(() => observer.disconnect())
})
// #endif

watch(
  [
    rightPanelAutoCollapsed,
    workspaceArea,
    width,
    sidebar.width,
    sidebar.collapsed,
    rightPanelMemoryVisible,
    () => preferences.rightPanel.prompts,
  ],
  () => {
    rightPanelPreview.value = null
  },
)

const drawer = usePresence(
  () => mode.value === 'compact' && sidebarVisible.value,
  220,
)
const projectManagement = useProjectManagement(projects, {
  disabled: () =>
    !connected.value ||
    connecting.value ||
    workspace.authentication.visible.value ||
    threads.opening ||
    threads.sending ||
    workspace.remoteQueueSending.value ||
    projects.refreshing,
  removed: workspace.removeProject,
})
const approvals = useApprovalStore()
const usageVisible = ref(false)
const settingsVisible = ref(false)
const storageMigrationAvailable = ref(false)

watch(
  [connected, () => preferences.agentUrl, () => preferences.agentToken],
  async ([online, url, token], [, previousUrl, previousToken], onCleanup) => {
    if (url !== previousUrl || token !== previousToken) {
      storageMigrationAvailable.value = false
    }

    if (!online) {
      return
    }

    let current = true

    onCleanup(() => {
      current = false
    })

    try {
      const status = await transport.request<{ supported?: boolean }>(
        'knowledge.storageStatus',
      )

      if (current) {
        storageMigrationAvailable.value = status?.supported === true
      }
    } catch {
      // Preserve the last confirmed capability while this computer reconnects.
    }
  },
  { immediate: true },
)

const settingsPanel = ref<InstanceType<typeof UserSettingsPanel> | null>(null)
const uninstallReminderVisible = ref(false)
const skillManagement = useSkillManagement(
  () => settingsVisible.value && connected.value,
  () => preferences.agentUrl,
)
// 只在首次查看或编辑技能时加载，之后由弹窗自己完成关闭动画。
const skillEditorOpened = ref(false)

watch(skillManagement.mode, (mode) => {
  if (mode) {
    skillEditorOpened.value = true
  }
})
const settingsSaving = ref(false)
const sharedPrompts = useSharedPromptLibrary(
  () =>
    connected.value &&
    workspace.cliCapabilities.value.includes('settings.agents'),
  () => preferences.agentUrl,
)
const dockerUninstallVisible = ref(false)
type SettingsSection = NonNullable<
  InstanceType<typeof UserSettingsPanel>['$props']['initialSection']
>
const settingsSection = ref<SettingsSection>('appearance')
const pendingDialog = ref(false)
const pendingLoading = ref(false)
const pendingOpening = ref(false)
const pendingError = ref('')
const pendingConversations = ref<DesktopPetPendingConversation[]>([])
let pendingRevision = 0
const configuration = ref<'speech' | 'mail' | null>(null)
const configurationRevision = ref(0)
const speechConfiguration = useSpeechConfiguration({
  visible: () => true,
  connected: () => connected.value,
  context: () => preferences.agentUrl,
  refresh: () => configurationRevision.value,
})
const speechConfigurationDialog = ref<InstanceType<
  typeof SpeechConfigurationDialog
> | null>(null)
const mailConfigurationDialog = ref<InstanceType<
  typeof MailConfigurationDialog
> | null>(null)
const cliSwitchOpen = ref(false)
const cliAccessError = ref('')
const cliSwitchVisible = computed(
  () =>
    workspace.cliProviders.value.filter(
      (provider) =>
        provider === 'codex' ||
        provider === 'codex2' ||
        provider === 'codex3' ||
        provider === 'deepseek' ||
        provider === 'grok' ||
        provider === 'claude' ||
        provider === 'gemini' ||
        isApiProvider(provider),
    ).length > 0 || apiConnections.supported.value,
)
const resetConfirming = ref(false)
const manuallyRefreshingProjects = ref(false)
const projectSidebar = ref<InstanceType<typeof ProjectSidebar> | null>(null)
const webPage = useWebPage()
const pluginOutlet = ref<InstanceType<typeof PluginOutlet> | null>(null)
const mcpOutlet = ref<InstanceType<typeof PluginOutlet> | null>(null)
const taskSchedules = ref<InstanceType<typeof TaskSchedules> | null>(null)
const schedulesOpen = ref(false)
const collapsedFeaturesOpen = ref(false)
const collapsedFeaturesPosition = usePopoverPosition(
  collapsedFeaturesOpen,
  220,
  'below',
  320,
)

useOutsideDismiss(
  collapsedFeaturesOpen,
  '.collapsed-feature-menu, .collapsed-features-trigger',
  false,
)
const mcpPluginId = 'mcp-connector'

/** 切换 CLI 前收起旧浮层，随后在当前连接中恢复目标配置。
 * @param provider 左侧品牌菜单选中的 CLI。
 */
async function switchCli(provider: CliProvider) {
  cliAccessError.value = ''

  usageVisible.value = false

  settingsVisible.value = false

  webPage.close()

  const context = preferences.agentContext

  await workspace.switchCli(provider)

  if (connectionError.value) {
    const detail = connectionError.value

    if (
      context !== preferences.agentContext ||
      !connected.value ||
      (detail !== '请选择当前入口支持的 CLI' &&
        detail !== '当前电脑入口没有其他可切换的 CLI')
    ) {
      message.error(detail)

      return
    }

    void workspace.refreshCliProvidersAfterRejection(provider)

    cliAccessError.value = apiConnections.supported.value
      ? '此接入已不可用，请选择其他模型，或添加 API / 本地模型。'
      : '此接入已不可用，请选择其他模型。'

    connectionError.value = ''

    if (omniActive.value) {
      openOmniAccess()
    } else {
      cliSwitchOpen.value = true
    }
  }
}

/** 从下拉进入所选接入的现有登录页，不自动发起授权。
 * @param provider 需要登录的接入。
 */
async function openCliLogin(provider: CliProvider) {
  const { agentUrl, agentToken } = preferences

  if (provider !== preferences.cliProvider) {
    await switchCli(provider)
  }

  if (
    connected.value &&
    agentUrl === preferences.agentUrl &&
    agentToken === preferences.agentToken &&
    provider === preferences.cliProvider
  ) {
    await workspace.authentication.refresh()
  }
}

onBeforeUnmount(webPage.close)

// #ifdef APP-PLUS
const attachmentPreview = shallowRef<AttachmentPreviewRequest>()

provide(attachmentPreviewTarget, attachmentPreview)
// #endif

onBackPress(() => {
  // #ifdef APP-PLUS
  if (!appLock.locked && attachmentPreview.value) {
    attachmentPreview.value.close()

    return true
  }

  // #endif
  if (schedulesOpen.value) {
    taskSchedules.value?.close()

    return true
  }

  if (mcpOutlet.value?.opened) {
    mcpOutlet.value.close()

    return true
  }

  if (collapsedFeaturesOpen.value || omniFeaturesOpen.value) {
    collapsedFeaturesOpen.value = false

    closeOmniFloatingPanel('features')

    return true
  }

  if (pluginOutlet.value?.opened) {
    pluginOutlet.value.close()

    return true
  }

  if (workspace.relaySecret.visible.value) {
    if (!workspace.relaySecret.saving.value) {
      workspace.relaySecret.cancel()
    }

    return true
  }

  if (appLock.locked) {
    return true
  }

  if (appLock.panelVisible) {
    appLock.cancel()

    return true
  }

  if (configuration.value) {
    if (configuration.value === 'speech') {
      speechConfigurationDialog.value?.close()
    } else {
      mailConfigurationDialog.value?.close()
    }

    return true
  }

  const dialog = dialogNotice.value

  if (!dialog) {
    if (uninstallReminderVisible.value) {
      uninstallReminderVisible.value = false

      return true
    }

    if (skillManagement.mode.value) {
      skillManagement.close()

      return true
    }

    if (settingsVisible.value) {
      settingsVisible.value = false

      return true
    }

    if (projectSidebar.value?.menuVisible) {
      projectSidebar.value.dismissMenus()

      return true
    }

    if (webPage.visible.value) {
      webPage.close()

      return true
    }

    if (mode.value === 'compact' && sidebarVisible.value) {
      sidebarVisible.value = false

      return true
    }

    if (omniActive.value) {
      if (omniPanel.value || omniLogin.value) {
        omniPanel.value = null

        omniLogin.value = false
      } else if (omniTemporaryPanel.value) {
        omniTemporaryPanel.value = null
      } else if (omniKnowledgeOpen.value) {
        toggleKnowledgeArea()
      } else {
        setOmniMode(false)
      }

      return true
    }

    return false
  }

  resolveDialog(dialog.id, false)

  return true
})

const composer = ref<InstanceType<typeof ComposerBar> | null>(null)
const assistantPage = ref<InstanceType<typeof AssistantPage> | null>(null)
const omniComposer = computed(() =>
  omniAssistant.value ? assistantPage.value?.composer : composer.value,
)
const chatStream = ref<InstanceType<typeof ChatStream> | null>(null)
const promptChoices = computed(() =>
  preferences.promptCategories.categories
    .filter(
      (item) =>
        !item.autoCreated ||
        (!personal.value && item.id === workspace.currentPromptCategory.value),
    )
    .map(({ id, name }) => ({ id, name })),
)
const assistantPromptDisabled = computed(
  () =>
    !assistant.state.value ||
    (assistant.saving.value && !assistant.modelSaving.value),
)

provide(openImageTaskKey, (session) => openAssistant(session))

provide(taskModelPickerActions, {
  configureModels: openOmniAccess,
  manageAgents: () => openSettings('instructions'),
  connections: () => apiConnections.chatConnections.value,
})
const soulMemory = useSoulMemory({
  connected: () => connected.value,
  device: () => preferences.agentContext,
  project: () => threads.current?.projectId || projects.currentProjectId,
  thread: () => threads.current?.id,
  agent: () =>
    preferences.settingsForPromptCategory(workspace.currentPromptCategory.value)
      .agentId,
})

const runningCliProviders = workspace.runningCliProviders
const attachmentLoading = computed(
  () => attachments.picking.value || attachments.uploading.value,
)
const composerSessionUnavailable = computed(
  () =>
    !connected.value ||
    connecting.value ||
    workspace.executionLoading.value ||
    workspace.authentication.visible.value ||
    projectManagement.removing.value ||
    threads.opening ||
    workspace.remoteQueueSending.value,
)
const composerUnavailable = computed(
  () => composerSessionUnavailable.value || attachments.uploading.value,
)
const composerInputDisabled = computed(
  () =>
    composerUnavailable.value ||
    (!omniActive.value && !projects.currentProjectId),
)
const composerDisabled = computed(
  () => composerInputDisabled.value || Boolean(threads.current?.readOnly),
)
const composerSubmitting = computed(
  () =>
    threads.sending ||
    workspace.remoteQueueSending.value ||
    threads.steering ||
    promptQueue.sending.value ||
    workspace.steeringAllPrompts.value,
)
const composerSending = computed(
  () => composerSubmitting.value || attachments.uploading.value,
)
const omniCaptureDisabled = computed(() =>
  omniAssistant.value
    ? !connected.value ||
      !assistant.state.value?.attachmentsSupported ||
      assistant.saving.value ||
      assistant.uploading.value ||
      omniProjectChanging.value ||
      assistant.attachments.picking.value ||
      assistant.attachments.uploading.value
    : composerUnavailable.value ||
      composerSending.value ||
      workspace.submitting.value ||
      attachmentLoading.value ||
      omniProjectChanging.value ||
      Boolean(threads.current?.readOnly),
)
const composerSpeechDisabled = computed(
  () =>
    composerSessionUnavailable.value ||
    composerSubmitting.value ||
    Boolean(threads.current?.readOnly) ||
    (omniActive.value
      ? omniProjectChanging.value || workspace.submitting.value
      : !projects.currentProjectId),
)
const sessionPromptDisabled = computed(
  () =>
    threads.current?.archived ||
    composerDisabled.value ||
    composerSending.value ||
    (!threads.current && workspace.submitting.value),
)
const projectSelectionAvailable = computed(
  () =>
    connected.value &&
    !connecting.value &&
    !workspace.authentication.visible.value &&
    !workspace.executionLoading.value &&
    !projectManagement.removing.value &&
    !threads.opening &&
    !composerSending.value &&
    !attachmentLoading.value &&
    !workspace.creatingChat?.value &&
    !projectPicker.nativePicking.value,
)
const workspaceControl = useAssistantWorkspace(
  assistant,
  workspace,
  () => personal.value && !appLock.locked && projectSelectionAvailable.value,
  () => {
    workspaceArea.value = 'chat'

    omniProjectChat.value = true
  },
  () => apiConnections.chatConnections.value,
  {
    ensureKnowledge,
    saveDefault: saveDefaultPrompt,
    reminders: mailConfigurationSaved,
    open: (section) => {
      if (section === 'mail' || section === 'speech') {
        configuration.value = section
      } else if (section === 'api') {
        apiConnections.open()
      } else if (section === 'local') {
        apiConnections.openLocal()
      } else {
        openSettings(section)
      }
    },
    phone: async (changes) => {
      if (
        changes?.screenshot !== undefined &&
        screenshot.supported.value &&
        changes.screenshot !== screenshot.enabled.value
      ) {
        await screenshot.toggle()
      }

      if (
        changes?.fingerprint !== undefined &&
        appLock.native &&
        changes.fingerprint !== appLock.enabled
      ) {
        await appLock.toggle()

        if (changes.fingerprint !== appLock.enabled) {
          throw new Error(
            appLock.error || '设备验证未完成，请先在设置中核对指纹解锁。',
          )
        }
      }

      return {
        ...(screenshot.supported.value && {
          screenshot: screenshot.enabled.value,
        }),
        ...(appLock.native && { fingerprint: appLock.enabled }),
      }
    },
  },
  () => omniActive.value && assistantSupported.value && !omniProjectChat.value,
)
const screenshot = useScreenshotSuggestion(
  (...args) =>
    (omniAssistant.value ? assistant.attachments : attachments).add(...args),
  () =>
    omniActive.value
      ? omniCaptureDisabled.value
      : composerDisabled.value ||
        composerSending.value ||
        attachmentLoading.value,
)

useMessageError(() =>
  workspaceArea.value === 'chat' && threads.current
    ? visibleThreadError.value
    : '',
)

useMessageError(() => projects.error, '项目读取失败，请重试')

useMessageError(projectManagement.error, '项目修改失败，请重试')

useMessageError(projectPicker.error, '目录操作失败，请查看错误详情后重试')

useMessageError(managementError, '会话修改失败，请重试')

useMessageError(attachments.error, '附件处理失败，请查看错误详情后重试')

useMessageError(skillCatalog.error, '技能读取失败，请重试')
const usagePosition = usePopoverPosition(usageVisible, 300, 'below')
const providerUsageSupported = computed(() =>
  workspace.cliCapabilities.value.includes('usage.readProvider'),
)
const assistantQuotaProvider = computed(() => {
  const provider =
    omniAssistant.value && taskModelSource(assistant.active.value.id)

  return provider &&
    (providerUsageSupported.value || provider !== preferences.cliProvider)
    ? provider
    : undefined
})
const assistantQuota = reactive(
  createUsageState(
    async () => {
      if (!providerUsageSupported.value) {
        throw new Error('请更新电脑代理后读取所选账号的额度')
      }

      return readUsage(assistantQuotaProvider.value)
    },
    (key, credit) => consumeUsageReset(key, credit, assistantQuotaProvider.value),
  ),
)
const assistantLocalConnection = computed(() =>
  apiConnections.localConnections.value.some(
    ({ id }) => id === assistantQuotaProvider.value,
  ),
)
const assistantQuotaRevision = ref(0)

watch(
  [
    assistantQuotaProvider,
    () => preferences.agentContext,
    () => preferences.agentToken,
    connected,
    assistantLocalConnection,
    providerUsageSupported,
  ],
  ([provider, , , online, local], _previous, onCleanup) => {
    assistantQuotaRevision.value++

    assistantQuota.reset()

    if (!provider || !online || local) {
      return
    }

    void assistantQuota.refresh()
    const timer = setInterval(
      () => {
        if (!appLock.locked && applicationVisible.value && pageVisible()) {
          void assistantQuota.refresh()
        }
      },
      isApiProvider(provider) ? 300000 : 60000,
    )

    onCleanup(() => clearInterval(timer))
  },
  { immediate: true, flush: 'sync' },
)

const quota = computed(() =>
  assistantQuotaProvider.value ? assistantQuota : usage,
)
const quotaProvider = computed(
  () => assistantQuotaProvider.value ?? preferences.cliProvider,
)
const quotaAvailable = computed(() =>
  assistantQuotaProvider.value ? connected.value : usageAvailable.value,
)
const quotaLocalModel = computed(() =>
  assistantQuotaProvider.value
    ? assistantLocalConnection.value ||
      isLocalModelUsage(assistantQuota.snapshot)
    : localModel.value,
)
const manualUsage = shallowRef<{
  target: typeof quota.value
  revision: number
}>()
const manuallyRefreshingUsage = computed(
  () =>
    manualUsage.value?.target === quota.value &&
    manualUsage.value.revision === assistantQuotaRevision.value,
)
const remainingUsage = computed(() => {
  const { snapshot } = quota.value
  const provider = quotaProvider.value

  if (quotaLocalModel.value) {
    return { period: '', label: '不限额', color: 'var(--neutral-aa)' }
  }

  if (isApiProvider(provider)) {
    return {
      ...apiUsageRemaining(snapshot),
      color: 'var(--neutral-aa)',
    }
  }

  if (provider === 'deepseek') {
    const balance = snapshot.balances?.[0]

    return {
      period: '余额',
      label: balance
        ? (balance.currency === 'CNY' ? '¥' : '$') +
          formatDecimal(Number(balance.total), 2, 2)
        : '—',
      color:
        snapshot.accountAvailable === false
          ? 'var(--text-warning)'
          : 'var(--neutral-aa)',
    }
  }

  const entry = usageWindows(snapshot, provider)[0]
  const window = entry?.window
  const remaining =
    window?.usedPercent != null
      ? usageRemainingPercent(window.usedPercent, provider)
      : null

  return {
    period: entry?.label || '',
    label: remaining === null ? '—' : remaining + '%',
    color:
      remaining === null
        ? 'var(--neutral-aa)'
        : quotaColor(remaining, theme.name.value),
  }
})

useOutsideDismiss(usageVisible, '.quota-popover, .quota-trigger')
const title = computed(() => conversationTitle(threads.current, '新聊天'))
const currentProjectId = computed(
  () => threads.current?.projectId || projects.currentProjectId,
)
const pluginProjectId = computed(() =>
  !threads.current && currentProjectId.value === 'general-chat'
    ? undefined
    : currentProjectId.value,
)
const knowledgeChanging = ref(false)
const knowledgeCitation = ref<KnowledgeCitation>()
const knowledgeActivityText = computed(() =>
  knowledgeActivityLabel(
    activeKnowledgeActivity.value,
    visibleCitations.value.length,
  ),
)
const unsubscribeKnowledge = transport.subscribe((event) => {
  if (event.type === 'event' && event.action === 'thread.knowledgeRetrieval') {
    const activity = event.payload as KnowledgeRetrievalActivity & {
      threadId: string
    }

    if (activity.threadId === threads.current?.id) {
      knowledgeActivity.value = {
        ...activity,
        previousTurnId: latestTurn.value?.id,
      }
    }
  }
})

watch(
  [() => threads.current?.id, () => preferences.agentContext],
  () => {
    knowledgeActivity.value = undefined

    knowledgeCitation.value = undefined
  },
  { flush: 'sync' },
)

onBeforeUnmount(unsubscribeKnowledge)

watch(
  () => workspace.currentKnowledgeScope.value.length,
  (enabled) => {
    if (!enabled && knowledgeCitation.value?.origin !== 'soul') {
      knowledgeCitation.value = undefined
    }
  },
)

/** 共用手动按钮的向量模型检查和首次检索提示。
 * @param isCurrent 发起检索的连接与会话是否仍有效。
 */
async function ensureKnowledge(isCurrent: () => boolean) {
  const state = await transport.request<KnowledgeEmbeddingState>(
    'knowledge.embeddingStatus',
  )

  if (!isCurrent()) {
    return false
  }

  if (!state.active) {
    openSettings('cli')
    throw new Error('请先下载向量检索模型')
  }

  if (!preferences.knowledgeRetrievalConfirmed) {
    const result = await showDialog({
      title: '启用知识库',
      content:
        '将在电脑上检索资料。使用线上回答模型时，命中的原文摘录会随问题发送给该服务。保密资料请使用本地回答模型。',
      confirmText: '启用',
    })

    if (!result.confirm || !isCurrent()) {
      return false
    }

    preferences.knowledgeRetrievalConfirmed = true
  }

  return isCurrent()
}

/** Enable retrieval for the current conversation when a model is installed. */
async function toggleKnowledge() {
  if (knowledgeChanging.value) {
    return
  }
  const thread = threads.current
  const project = currentProjectId.value
  const context = preferences.agentContext
  const isAssistant = personal.value
  const session = assistant.session.value
  const owner = assistant.owner.value
  const isCurrent = () =>
    connected.value &&
    context === preferences.agentContext &&
    (isAssistant
      ? personal.value &&
        session === assistant.session.value &&
        owner === assistant.owner.value
      : workspaceArea.value === 'chat' &&
        thread?.id === threads.current?.id &&
        project === currentProjectId.value)

  knowledgeChanging.value = true

  try {
    if (isAssistant && assistant.knowledgeEnabled.value) {
      await assistant.setKnowledgeEnabled(false)

      return
    }

    if (!isAssistant && workspace.currentKnowledgeScope.value === 'all') {
      await workspace.setKnowledgeScope([])

      knowledgeActivity.value = undefined

      return
    }

    if (!(await ensureKnowledge(isCurrent))) {
      return
    }

    if (isAssistant) {
      await assistant.setKnowledgeEnabled(true)
    } else {
      await workspace.setKnowledgeScope('all')
    }
  } catch (cause) {
    message.error(cause instanceof Error ? cause.message : '无法切换知识库')
  } finally {
    knowledgeChanging.value = false
  }
}

/** Open a referenced original in the existing knowledge library.
 * @param citation Source selected from the current answer.
 */
function openKnowledgeCitation(citation: KnowledgeCitation) {
  knowledgeCitation.value = citation
}

const currentProject = computed(() => {
  if (currentProjectId.value === assistantWorkProject.id) {
    return assistantWorkspaceLabel(assistant.displayName.value)
  }

  return (
    projects.groups.find((group) => group.id === currentProjectId.value)
      ?.name ||
    currentProjectId.value ||
    '选择一个项目'
  )
})
const omniProjectId = computed(
  () =>
    (omniAssistant.value ? assistantWorkProject.id : currentProjectId.value) ||
    assistantWorkProject.id,
)
const omniAssistantDirectory = computed(() => ({
  ...assistantWorkProject,
  name: assistantSupported.value
    ? assistantWorkspaceLabel(assistant.displayName.value)
    : assistantWorkProject.name,
  avatar: assistantSupported.value ? assistant.avatarImage.value : '',
}))
const omniProjectName = computed(() =>
  omniProjectId.value === assistantWorkProject.id
    ? omniAssistantDirectory.value.name
    : projects.groups.find(({ id }) => id === omniProjectId.value)?.name ||
      omniProjectId.value,
)
const omniProjects = computed(() => [
  omniAssistantDirectory.value,
  ...projects.projectGroups.filter(
    ({ id, path }) => Boolean(path) && id !== 'general-chat',
  ),
])
const omniPath = computed(
  () =>
    projects.groups.find(({ id }) => id === omniProjectId.value)?.path ||
    omniProjectName.value,
)
const omniTasks = computed(() =>
  connected.value && !connecting.value
    ? runningTasks(
        projects.groups,
        threads.current,
        threads.busy &&
          Boolean(threads.current && !projects.hasStopped(threads.current.id)),
        projects.runningProgress,
      )
    : [],
)
const omniCompletedRows = ref(new Map<string, OmniProgressRow>())
const omniProgressRows = computed<OmniProgressRow[]>((previous = []) =>
  omniActive.value && connected.value && !connecting.value
    ? orderProgressRows(previous, [
        ...omniCompletedRows.value.values(),
        ...(assistantSupported.value
          ? assistantProgressRows(assistant.progressSessions.value)
          : []),
        ...omniTasks.value,
      ])
    : [],
)
const omniRunningCount = computed(
  () =>
    omniProgressRows.value.filter(({ status }) => status === 'running').length,
)
const omniAllProgressCompleted = computed(
  () =>
    omniProgressRows.value.length > 0 &&
    omniProgressRows.value.every(({ status }) => status === 'completed'),
)
const omniContext = computed(() => {
  if (!connected.value || connecting.value) {
    return { usage: null, compacting: false }
  }

  return omniAssistant.value
    ? { usage: assistant.context.value, compacting: assistant.compacting.value }
    : {
        usage: threads.current?.context ?? null,
        compacting: threads.compacting,
      }
})
const compactHint = computed(() =>
  threads.compacting
    ? '正在压缩上下文，可添加引导，完成后自动发送'
    : workspace.compactionQueued.value
      ? '压缩上下文已在队列中'
      : !connected.value
        ? '连接电脑后可压缩上下文'
        : !threads.current
          ? '打开会话后可压缩上下文'
          : threads.current.readOnly
            ? '此会话为只读，无法压缩上下文'
            : threads.busy
              ? workspace.canQueueCompaction.value
                ? '点击后加入队列，按队列顺序执行'
                : '当前任务结束后可压缩上下文'
              : '',
)

/** 底栏快捷操作沿用当前页面已有的压缩入口。 */
function compactOmniContext() {
  if (!connected.value || connecting.value || omniKnowledgeOpen.value) {
    return
  }

  if (omniAssistant.value) {
    assistantPage.value?.compactContext()
  } else {
    void workspace.compactContext()
  }
}
const omniNavigationBusy = computed(
  () =>
    threads.opening ||
    composerSending.value ||
    workspace.submitting.value ||
    omniProjectChanging.value ||
    assistant.uploading.value ||
    assistant.saving.value,
)
const omniCompletionNotices = computed(() => [
  ...(assistant.completionNotice.value
    ? [assistant.completionNotice.value]
    : []),
  ...projects.completedConversations,
])

watch(
  [() => preferences.agentContext, () => preferences.agentToken],
  () => {
    omniCompletedRows.value.clear()
  },
  { flush: 'sync' },
)

// 完成提示可以到期或关闭，进展条目由用户打开后再移除。
watch(omniCompletionNotices, (notices, previous) => {
  for (const notice of notices) {
    if (previous.includes(notice)) {
      continue
    }
    const completion = {
      status: 'completed',
      updatedAt: Date.now(),
      progress: '',
    } as const
    const task: OmniProgressRow =
      'session' in notice
        ? { ...completion, id: notice.session, title: notice.title }
        : {
            ...completion,
            id: notice.threadId,
            projectId: notice.projectId,
            title:
              projects.groups.find(({ id }) => id === notice.projectId)?.name ||
              notice.projectId,
            conversation: notice.title,
          }

    omniCompletedRows.value.set(progressRowKey(task), task)
  }
})
const omniMorePosition = ref<Record<string, string>>()
const showOmniMore = computed(
  () =>
    omniActive.value && omniPanel.value === 'more' && !!omniMorePosition.value,
)

/** 收起模型选择器所在的更多设置面板。 */
function dismissOmniMore() {
  if (omniPanel.value === 'more') {
    omniPanel.value = null
  }
}

/** 把底栏坐标转换为更多菜单的视口锚点。
 * @param top 底栏上边缘。
 * @param right 更多按钮右边缘。
 */
function updateOmniMoreAnchor(top = 0, right = 0) {
  if (
    !Number.isFinite(top) ||
    top <= 8 ||
    !Number.isFinite(right) ||
    right <= 0
  ) {
    return false
  }

  omniMorePosition.value = {
    '--omni-more-anchor-right': right + 'px',
    '--omni-more-anchor-bottom': top - 8 + 'px',
  }

  return true
}

// #ifdef H5
/** 使用始终存在的底栏定位，避免依赖刚挂载的菜单和它的容器。 */
function measureOmniMore() {
  const root = workspaceMain.value
  const element = root && ('$el' in root ? root.$el : root)
  const rail = element?.querySelector('.omni-dock-rail')
  const trigger =
    rail?.querySelector<HTMLElement>('.omni-more-trigger') ??
    rail?.querySelector<HTMLElement>('.omni-overflow-trigger')
  const bounds = trigger?.getBoundingClientRect()

  if (bounds && trigger) {
    const right = bounds.left + (bounds.width + trigger.offsetWidth) / 2

    return updateOmniMoreAnchor(rail?.getBoundingClientRect().top, right)
  }

  return false
}
// #endif

watch(
  [omniActive, omniPanel, viewportStyle],
  ([active, panel], _previous, onCleanup) => {
    if (!active || panel !== 'more') {
      omniMorePosition.value = undefined

      return
    }

    // #ifdef H5
    if (!measureOmniMore()) {
      omniMorePosition.value = {}
    }
    // #endif

    // #ifndef H5
    let current = true
    // App 先拿到锚点再显示，否则会先按普通布局绘制一帧。
    const fallback = setTimeout(() => {
      current = false

      omniMorePosition.value = {}
    }, 150)

    onCleanup(() => {
      current = false

      clearTimeout(fallback)
    })

    // App 的逻辑层通过视图查询读取底栏坐标，首页和会话共用同一锚点。
    try {
      const query = uni.createSelectorQuery()

      query.select('.omni-dock-rail').boundingClientRect()

      query.select('.omni-more-trigger').boundingClientRect()

      query.select('.omni-overflow-trigger').boundingClientRect()

      query.exec((results) => {
        if (!current) {
          return
        }
        const [rail, trigger, overflow] = (results ?? []) as (
          { top: number; right: number } | undefined
        )[]

        if (
          updateOmniMoreAnchor(rail?.top, trigger?.right ?? overflow?.right)
        ) {
          clearTimeout(fallback)
        }
      })
    } catch {
      // 无法查询时仍可在底栏上方使用更多菜单。
    }
    // #endif
  },
  { flush: 'post' },
)

// #ifdef H5
watch(
  [
    workspaceMain,
    omniActive,
    omniStarting,
    omniAssistant,
    omniLogin,
    assistantPage,
    composer,
    () => assistantPage.value?.composer,
    () => assistantPage.value?.logFrame,
  ],
  ([root, active], _previous, onCleanup) => {
    if (!root || !active || typeof ResizeObserver === 'undefined') {
      return
    }
    const element = '$el' in root ? root.$el : root
    const header = element.querySelector('.omni-header')
    const composers = Array.from(element.querySelectorAll('.composer-wrap'))
    const dock = element.querySelector('.omni-dock')
    const dockRail = dock?.querySelector('.omni-dock-rail')
    const stream = element.querySelector('.chat-stream, .assistant .center')
    const logFrame = assistantPage.value?.logFrame
    const assistantLog =
      logFrame && ('$el' in logFrame ? logFrame.$el : logFrame)
    const composerContent = element.querySelector(
      '.single-screen-composer-content',
    )

    if (!header) {
      return
    }
    const measure = () => {
      const workspaceBounds = element.getBoundingClientRect()
      const offset = workspaceBounds.top
      const headerBounds = header.getBoundingClientRect()
      const top = headerBounds.bottom - offset + 8
      const input = composers.find(
        (composer) =>
          composer.classList.contains('single-screen-composer') &&
          composer.getClientRects().length,
      )
      const bottom = (input || dock)?.getBoundingClientRect().top ?? 0
      const dockTop = dock?.getBoundingClientRect().top

      element.style.setProperty('--omni-notice-top', top + 'px')

      element.style.setProperty(
        '--omni-header-height',
        headerBounds.height + 'px',
      )

      if (dockTop !== undefined) {
        element.style.setProperty(
          '--omni-panel-available-height',
          Math.max(0, dockTop - headerBounds.bottom - 12) + 'px',
        )
      }

      element.style.setProperty(
        '--omni-notice-height',
        Math.max(0, bottom - offset - top - 8) + 'px',
      )

      if (omniPanel.value === 'more') {
        measureOmniMore()
      }

      if (assistantLog) {
        const overlap =
          workspaceBounds.bottom - assistantLog.getBoundingClientRect().bottom

        assistantLog.style.setProperty(
          '--omni-log-overlap',
          Math.max(0, overlap) + 'px',
        )
      }
    }
    const observer = new ResizeObserver(measure)

    for (const target of [
      element,
      header,
      ...composers,
      dock,
      dockRail,
      stream,
      composerContent,
      assistantLog,
    ]) {
      if (target) {
        observer.observe(target)
      }
    }

    const dockOrderObserver = dockRail ? new MutationObserver(measure) : null

    if (dockRail) {
      dockOrderObserver?.observe(dockRail, { childList: true })
    }

    onCleanup(() => {
      observer.disconnect()

      dockOrderObserver?.disconnect()

      element.style.removeProperty('--omni-header-height')

      element.style.removeProperty('--omni-panel-available-height')

      assistantLog?.style.removeProperty('--omni-log-overlap')
    })
  },
  { flush: 'post' },
)
// #endif

const omniHeaderStyle = ref<Record<string, string>>()

// #ifdef APP-PLUS
let omniLayoutPending = false
let omniLayoutDirty = false
let omniLayoutDisposed = false

/** 从页面测量当前会话，为输入区和底栏预留同等高度的滚动空间。 */
function measureAppOmniLayout() {
  if (omniLayoutDisposed || !omniActive.value) {
    return
  }

  if (omniLayoutPending) {
    omniLayoutDirty = true

    return
  }

  omniLayoutPending = true

  omniLayoutDirty = false
  const query = uni.createSelectorQuery()
  const assistantLog = personal.value
  const logSelector = assistantLog
    ? '.assistant .log-frame'
    : '.single-screen-chat .chat-scroll-frame'

  query.select('.workspace-main.omni-workspace').boundingClientRect()

  query.select('.omni-header').boundingClientRect()

  query.select(logSelector).boundingClientRect()

  query.select('.omni-dock').boundingClientRect()

  query.exec((results) => {
    omniLayoutPending = false
    const [workspace, header, log, dock] = (results ?? []) as ({
      top: number
      bottom: number
      height: number
    } | null)[]

    if (omniLayoutDisposed || !omniActive.value) {
      return
    }

    if (assistantLog === personal.value && workspace && header) {
      const overlap = log?.height
        ? Math.max(0, workspace.bottom - log.bottom)
        : 0
      const style = {
        '--omni-header-height': header.height + 'px',
        '--omni-notice-top': header.bottom - workspace.top + 12 + 'px',
        '--omni-log-overlap': overlap + 'px',
        ...(dock && {
          '--omni-panel-available-height':
            Math.max(0, dock.top - header.bottom - 12) + 'px',
        }),
      }

      if (
        Object.entries(style).some(
          ([key, value]) => omniHeaderStyle.value?.[key] !== value,
        )
      ) {
        omniHeaderStyle.value = style
      }
    }

    if (omniLayoutDirty) {
      measureAppOmniLayout()
    }
  })
}

onMounted(measureAppOmniLayout)

onBeforeUnmount(() => {
  omniLayoutDisposed = true
})
// #endif

watch(
  [omniCompletionNotices, () => preferences.completionNotificationsEnabled],
  ([notices, enabled], _previous, onCleanup) => {
    if (!enabled) {
      for (const notice of notices) {
        dismissOmniCompletion(notice)
      }

      return
    }

    if (!notices.length) {
      return
    }
    const deadline = Math.min(...notices.map(({ expiresAt }) => expiresAt))
    const timer = setTimeout(
      () => {
        for (const notice of notices) {
          if (notice.expiresAt <= Date.now()) {
            dismissOmniCompletion(notice)
          }
        }
      },
      Math.max(0, deadline - Date.now()),
    )

    onCleanup(() => clearTimeout(timer))
  },
)
const omniThreadStatus = computed(() => {
  const thread = threads.current

  return thread &&
    omniTasks.value.some(
      ({ id, projectId }) => id === thread.id && projectId === thread.projectId,
    )
    ? latestTurn.value
      ? '运行中'
      : '待开始'
    : undefined
})
const runningMemoryThread = computed(() =>
  omniActive.value &&
  !omniKnowledgeOpen.value &&
  !personal.value &&
  omniThreadStatus.value === '运行中' &&
  resourceMonitorEnabled.value &&
  readResourceProcesses.value
    ? threads.current?.id
    : undefined,
)
const runningSessionMemory = ref('')

watch(
  [runningMemoryThread, () => computerMemory.snapshot.value?.updatedAt],
  ([thread, updatedAt], previous, onCleanup) => {
    const previousThread = previous?.[0]

    if (!thread || thread !== previousThread || updatedAt === undefined) {
      runningSessionMemory.value = ''
    }

    if (!thread || updatedAt === undefined) {
      return
    }
    let active = true

    onCleanup(() => {
      active = false
    })

    void computerMemory.readProcesses().catch(() => null).then((sample) => {
      if (!active) {
        return
      }
      const bytes = sample?.sessions?.find(({ threadId }) => threadId === thread)?.memory?.rssBytes

      runningSessionMemory.value =
        typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0
          ? memorySize(bytes)
          : ''
    })
  },
  { immediate: true },
)
const omniNeedsAccess = computed(
  () => connected.value && workspace.authentication.visible.value,
)
const omniAccessHint = computed(() => {
  if (!omniActive.value || !connected.value || connecting.value) {
    return ''
  }

  if (omniAssistant.value) {
    return (
      assistant.modelAccessHint.value ||
      (omniNeedsAccess.value && !assistant.pickerModels.value.length
        ? '暂无可用模型，请先登录或配置接入'
        : '')
    )
  }

  return omniNeedsAccess.value ? '请先登录或配置接入' : ''
})

const omniCliDownloads = useCliUpdates(
  {
    visible: () =>
      omniActive.value
        ? omniPanel.value === 'models'
        : cliSwitchOpen.value &&
          (mode.value !== 'compact' || sidebarVisible.value),
    connected: () =>
      connected.value &&
      !connecting.value &&
      workspace.supports('api.connections'),
    followCatalog: true,
    checkOnOpen: false,
  },
  transport,
)

watch(
  [cliSwitchOpen, () => omniPanel.value === 'models'],
  ([brand, models]) => {
    if (!brand && !models) {
      cliAccessError.value = ''
    }
  },
)

watch(
  () => workspace.authentication.state.value?.state,
  (state) => {
    if (state === 'authenticated' && assistantSupported.value) {
      void assistant.catalog(true)
    }
  },
)
const omniFeatureDraftUnavailable = computed(
  () =>
    appLock.locked ||
    omniStarting.value ||
    omniProjectChanging.value ||
    (omniAssistant.value
      ? assistant.saving.value || assistant.uploading.value
      : threads.current?.archived ||
        threads.current?.readOnly ||
        composerSending.value ||
        workspace.submitting.value ||
        (composerInputDisabled.value && !omniNeedsAccess.value)),
)
const omniCanSwitch = computed(
  () =>
    connected.value &&
    !connecting.value &&
    !threads.current?.archived &&
    (workspace.unifiedWorkspace.value
      ? workspace.canSwitchExecution.value
      : canSwitchCli.value),
)
const omniSpeechAvailable = computed(
  () => connected.value && Boolean(speechConfiguration.state.value?.configured),
)
const omniInThread = computed(() =>
  omniAssistant.value
    ? assistant.sessions.value.some(({ id }) => id === assistant.session.value)
    : Boolean(threads.current),
)
const assistantNewThreadUnavailable = computed(
  () =>
    !connected.value ||
    connecting.value ||
    omniProjectChanging.value ||
    assistant.saving.value ||
    assistant.uploading.value ||
    assistant.attachments.picking.value ||
    Boolean(workspaceControl.running.value),
)
const omniNewThreadUnavailable = computed(() =>
  omniAssistant.value
    ? assistantNewThreadUnavailable.value
    : !projectSelectionAvailable.value ||
      omniProjectChanging.value ||
      workspace.submitting.value,
)
const omniNewAssistantUnavailable = computed(
  () =>
    omniNewThreadUnavailable.value ||
    (assistantSupported.value && assistantNewThreadUnavailable.value),
)
const omniNewChatUnavailable = computed(
  () =>
    omniNewThreadUnavailable.value ||
    !projectSelectionAvailable.value ||
    workspace.submitting.value,
)
const omniProjectUnavailable = computed(
  () =>
    omniNewThreadUnavailable.value ||
    (omniAssistant.value && !assistant.state.value),
)

/** 点击会话或输入区时收起 App 的临时进展面板。 */
function dismissOmniProgressOnContentClick() {
  // #ifdef APP-PLUS
  closeOmniFloatingPanel('progress')
  // #endif
}

/** App 的面板、输入区或底栏变化后，按当前布局更新聊天留白。 */
function syncAppChatLayout() {
  // #ifdef APP-PLUS
  measureAppOmniLayout()

  if (omniActive.value && !personal.value && workspaceArea.value === 'chat') {
    chatStream.value?.syncLayout?.()
  }
  // #endif
}

// #ifdef APP-PLUS
onUpdated(syncAppChatLayout)
// #endif

/** 只切换工作区呈现，输入框和会话实例继续共用。
 * @param enabled 是否进入小R全能模式。
 */
function setOmniMode(enabled: boolean) {
  if (enabled === omniActive.value) {
    return
  }
  const returningToAssistant = omniAssistant.value

  closeSidebar()

  dismissComposerMenus()

  usageVisible.value = false

  omniPanel.value = null

  omniTemporaryPanel.value = null

  omniLogin.value = false

  if (enabled) {
    basicArea = workspaceArea.value
    const conversationArea =
      basicArea === 'knowledge' ? knowledgeReturnArea : basicArea

    workspaceArea.value = 'chat'

    omniProjectChat.value =
      conversationArea === 'chat' && Boolean(threads.current)
  } else if (returningToAssistant) {
    workspaceArea.value = 'assistant'
  } else if (omniProjectChat.value && basicArea === 'assistant') {
    workspaceArea.value = 'chat'
  } else {
    workspaceArea.value = basicArea
  }

  saveOmniMode(enabled)

  omniAutoSelectionPending.value = enabled

  recordActivity('ui.workspace_mode_changed', {
    mode: enabled ? 'omni' : 'basic',
    area: workspaceArea.value,
    connected: connected.value,
    connecting: connecting.value,
    threadId: threads.current?.id,
  })
}

watch(
  () => preferences.agentContext,
  () => {
    omniPanel.value = null

    omniTemporaryPanel.value = null

    omniLogin.value = false

    omniProjectChat.value = false

    omniAutoSelectionPending.value = omniActive.value
  },
)

const guidedAccessContexts = new Set<string>()

watch(
  [
    omniActive,
    omniAccessHint,
    () => assistant.loading.value,
    () => Boolean(assistant.state.value),
    () => preferences.agentContext,
  ],
  ([active, accessHint, loading, assistantReady, context]) => {
    if (!active || !workspace.authentication.visible.value) {
      omniLogin.value = false
    }

    if (
      active &&
      accessHint &&
      !guidedAccessContexts.has(context) &&
      (!assistantSupported.value || (assistantReady && !loading))
    ) {
      guidedAccessContexts.add(context)

      openOmniAccess()
    }
  },
  { immediate: true },
)

watch(omniPanel, (panel, previous) => {
  if (previous === 'more' && panel !== 'more') {
    dismissComposerMenus()
  }

  if (panel === 'more' && omniKnowledgeOpen.value) {
    workspaceArea.value = 'chat'
  }
})

watch(
  () =>
    omniActive.value &&
    omniHistoryOpen.value &&
    assistantSupported.value &&
    connected.value &&
    !connecting.value,
  (visible) => {
    if (visible) {
      void assistant.loadHistory()
    }
  },
  { immediate: true },
)

/** 将项目草稿移入空的小R输入框，原附件在副本可读后再释放。 */
async function moveProjectDraftToAssistant() {
  const files = [...attachments.files.value]
  const projectId = currentProjectId.value
  const context = preferences.agentContext
  const session = assistant.session.value
  const copies = await Promise.allSettled(
    files.map(({ source }) => copyDraftAttachment(source)),
  )
  const valid =
    omniActive.value &&
    context === preferences.agentContext &&
    projectId === currentProjectId.value &&
    session === assistant.session.value &&
    files.length === attachments.files.value.length &&
    files.every((file, index) => file === attachments.files.value[index]) &&
    !assistant.draft.value &&
    !assistant.attachments.files.value.length &&
    !threads.current

  if (!valid || copies.some(({ status }) => status === 'rejected')) {
    for (const copy of copies) {
      if (copy.status === 'fulfilled') {
        copy.value.dispose()
      }
    }

    if (valid) {
      message.error('附件暂时无法移入小R，已保留项目草稿，请重试。')
    }

    return false
  }

  assistant.draft.value = draft.value

  draft.value = ''

  assistant.attachments.add(
    copies.flatMap((copy) => (copy.status === 'fulfilled' ? [copy.value] : [])),
  )

  attachments.clear()

  return true
}

/** 打开所选项目的新会话草稿，保留原会话和未发送内容。
 * @param projectId 选中的已保存项目。
 */
async function chooseOmniProject(projectId: string) {
  if (appLock.locked || omniProjectUnavailable.value) {
    return
  }

  if (!omniProjects.value.some(({ id }) => id === projectId)) {
    return
  }

  const inThread = omniInThread.value

  omniAutoSelectionPending.value = false

  if (assistantSupported.value && projectId === assistantWorkProject.id) {
    if (inThread) {
      assistant.newSession()
    } else if (
      !threads.current &&
      !assistant.draft.value &&
      !assistant.attachments.files.value.length
    ) {
      omniProjectChanging.value = true

      try {
        if (!(await moveProjectDraftToAssistant())) {
          return
        }
      } finally {
        omniProjectChanging.value = false
      }
    }

    workspaceArea.value = 'chat'

    omniProjectChat.value = false

    omniPanel.value = null

    return
  }

  const switchingFromAssistant = omniAssistant.value
  const context = preferences.agentContext
  const session = assistant.session.value

  if (switchingFromAssistant && workspace.authentication.visible.value) {
    workspaceArea.value = 'chat'

    omniLogin.value = true

    omniPanel.value = null

    return
  }

  omniProjectChanging.value = true

  try {
    if (
      await workspace.newThread(
        projectId === assistantWorkProject.id ? null : projectId,
        false,
        !inThread && !switchingFromAssistant && !threads.current,
      )
    ) {
      if (!omniActive.value || context !== preferences.agentContext) {
        return
      }

      if (
        !inThread &&
        switchingFromAssistant &&
        session === assistant.session.value &&
        !draft.value &&
        !attachments.files.value.length
      ) {
        draft.value = assistant.draft.value

        assistant.draft.value = ''

        attachments.restore(assistant.attachments.take())
      }

      workspaceArea.value = 'chat'

      omniProjectChat.value = true

      omniPanel.value = null
    }
  } finally {
    omniProjectChanging.value = false
  }
}

/** 打开新会话草稿，保留离开会话的草稿。
 * @param destination 当前目录、小R默认目录或独立聊天。
 */
async function newOmniThread(destination: 'current' | 'assistant' | 'chat') {
  const independent = destination === 'chat'
  const projectId =
    destination === 'current' && !omniAssistant.value
      ? currentProjectId.value || null
      : null
  const unavailable = independent
    ? omniNewChatUnavailable
    : projectId
      ? omniNewThreadUnavailable
      : omniNewAssistantUnavailable

  if (appLock.locked || unavailable.value) {
    return
  }

  omniAutoSelectionPending.value = false

  if (!independent && !projectId && assistantSupported.value) {
    workspaceArea.value = 'chat'

    omniProjectChat.value = false

    omniLogin.value = false

    omniPanel.value = null

    assistant.newSession()

    await nextTick()

    await omniComposer.value?.focusInput()

    return
  }

  const context = preferences.agentContext

  omniProjectChanging.value = true

  try {
    if (
      !(await workspace.newThread(independent ? undefined : projectId)) ||
      !omniActive.value ||
      context !== preferences.agentContext
    ) {
      return
    }

    workspaceArea.value = 'chat'

    omniProjectChat.value = independent || Boolean(projectId)

    omniLogin.value = false

    omniPanel.value = null
  } finally {
    omniProjectChanging.value = false
  }

  await nextTick()

  await composer.value?.focusInput()
}

/** 显示已有接入的授权流程，最终授权仍由原面板发起。
 * @param provider 用户选中的接入。
 */
async function loginOmniProvider(provider: CliProvider) {
  await openCliLogin(provider)

  if (
    omniActive.value &&
    provider === preferences.cliProvider &&
    workspace.authentication.visible.value
  ) {
    workspaceArea.value = 'chat'

    omniPanel.value = null

    omniLogin.value = true
  }
}

/** 用户在接入菜单明确选择后，同步小R本次会话的模型选择。
 * @param provider 用户点击的接入。
 */
async function selectOmniProvider(provider: CliProvider) {
  if (!omniAssistant.value) {
    await switchCli(provider)

    return
  }
  const owner = assistant.owner.value
  const session = assistant.session.value

  await assistant.catalog(true)

  if (
    !omniAssistant.value ||
    owner !== assistant.owner.value ||
    session !== assistant.session.value
  ) {
    return
  }
  const choices = assistant.pickerModels.value.filter(
    ({ source }) => source === provider,
  )
  const selected =
    choices.find(({ id }) => id === assistant.fallback.value.id) || choices[0]

  if (selected) {
    assistant.updateModel({ id: selected.id, effort: selected.defaultEffort })
  } else {
    if (!isApiProvider(provider)) {
      await loginOmniProvider(provider)
    } else {
      message.warning('该接入暂无可用模型，请先配置接入')

      openOmniAccess()
    }
  }
}

/** 显示统一的接入选择，保留当前草稿和登录流程。 */
function openOmniAccess() {
  if (!omniActive.value) {
    apiConnections.open()

    return
  }

  dismissComposerMenus()

  omniTemporaryPanel.value = null

  omniPanel.value = 'models'
}

/** 关闭登录页；查看登录状态时统一打开模型与接入。 */
function toggleOmniLogin() {
  if (omniLogin.value) {
    omniLogin.value = false
  } else {
    openOmniAccess()
  }
}

/** 打开已有语音输入，尚未配置时使用正式设置弹窗。 */
async function openOmniSpeech() {
  if (omniSpeechAvailable.value) {
    if (omniKnowledgeOpen.value) {
      workspaceArea.value = 'chat'

      await nextTick()
    }

    void omniComposer.value?.toggleSpeech()
  } else if (connected.value) {
    configuration.value = 'speech'
  }
}

/** 目录选择成功后显示项目输入框，桌面选目录和目录弹窗共用。 */
function showPickedProject() {
  workspaceArea.value = 'chat'

  if (omniActive.value) {
    omniAutoSelectionPending.value = false

    omniProjectChat.value = true

    omniLogin.value = false

    omniPanel.value = null
  }
}

/** 有会话运行时在工作区内选择项目，避免切走系统焦点。 */
function openProjectSession() {
  if (!connected.value) {
    connectionVisible.value = true

    return
  }

  const running =
    threads.busy ||
    projects.runningIds.length > 0 ||
    projects.groups.some((group) =>
      group.threads.some((thread) => thread.running),
    )

  projectPicker.open(!running)
}

/** 浏览项目列表时，将尚未打开会话的工作区切换到所点项目的草稿。
 * @param projectId 侧栏点击的项目。
 */
function toggleSidebarProject(projectId: string) {
  if (projectId === assistantWorkProject.id) {
    void projects.toggle(projectId)

    return
  }

  if (personal.value) {
    workspaceArea.value = 'chat'
  }

  projects.toggle(projectId)

  if (
    !threads.current &&
    projectId !== 'general-chat' &&
    projectId !== projects.currentProjectId
  ) {
    void workspace.newThread(projectId, true)
  }
}

/** 输入框提交成功后置底一次，切换会话后忽略旧提交。
 * @param steer 是否立即引导当前任务。
 */
async function sendMessage(steer = false) {
  if (omniAccessHint.value) {
    openOmniAccess()

    return
  }

  const threadId = await workspace.send(steer)

  await nextTick()

  if (threadId && threads.current?.id === threadId && !threads.opening) {
    chatStream.value?.scrollToBottom()
  }
}

/** 回填引导内容后聚焦主输入框。
 * @param id 要重新编辑的队列条目标识。
 */
async function editQueuedPrompt(id: string) {
  if (workspace.editQueuedPrompt(id)) {
    await composer.value?.restoreInput()
  }
}

/** 取回电脑队列后聚焦主输入框。
 * @param id 待编辑的电脑队列条目标识。
 */
async function editRemotePrompt(id: string) {
  if (await workspace.editRemotePrompt(id)) {
    await composer.value?.restoreInput()
  }
}

/** 开关紧凑形态下的侧栏抽屉。 */
function toggleSidebar() {
  dismissComposerMenus()

  if (mode.value === 'compact') {
    usageVisible.value = false

    settingsVisible.value = false

    sidebarVisible.value = !sidebarVisible.value
  } else {
    sidebar.toggle()
  }
}

/** 即时保存额度提醒开关，存储失败时保留明确反馈。
 * @param enabled 用户选择的额度提醒状态。
 */
function toggleCodexUsageWarning(enabled: boolean) {
  preferences.codexUsageWarningEnabled = enabled

  if (preferencesStorageError.value) {
    message.error(preferencesStorageError.value)
  }
}

/** Persist the workspace display preference as soon as it changes.
 * @param enabled Whether to request and display mixed answers by default.
 */
function toggleMixedAnswer(enabled: boolean) {
  preferences.mixedAnswerEnabled = enabled

  if (preferencesStorageError.value) {
    message.error(preferencesStorageError.value)
  }
}

/** 即时保存简要答复开关。
 * @param enabled 是否在后续答复中使用简要提示词。
 */
function toggleConciseAnswer(enabled: boolean) {
  const previous = preferences.conciseAnswerEnabled

  preferences.$patch({ conciseAnswerEnabled: enabled })

  const error = preferencesStorageError.value

  if (error) {
    preferences.$patch({ conciseAnswerEnabled: previous })

    message.error(error)
  }
}

/** 保存小R侧栏开关，关闭时回到项目会话。
 * @param visible 是否显示小R入口和会话列表。
 */
function toggleAssistant(visible: boolean) {
  preferences.assistantVisible = visible

  if (!visible && personal.value) {
    workspaceArea.value = 'chat'
  }

  if (preferencesStorageError.value) {
    message.error(preferencesStorageError.value)
  }
}

/** 将设置统一交给 Pinia 偏好 Store 持久化。
 * @param settings 已通过设置面板校验的用户偏好。
 * @param automatic 即时保存时保留面板并省略成功提示。
 * @param categories 要保存的智能体配置。
 * @param base 打开设置时的智能体配置。
 */
async function saveSettings(
  settings: RemoteUserSettings,
  automatic = false,
  categories?: PromptCategories,
  base?: PromptCategories,
) {
  if (settingsSaving.value) {
    return
  }

  if (
    categories &&
    base &&
    JSON.stringify(categories) !== JSON.stringify(base)
  ) {
    settingsSaving.value = true

    try {
      categories = await sharedPrompts.save(categories, base)
    } catch (error) {
      message.error(error instanceof Error ? error.message : '智能体保存失败')

      return
    } finally {
      settingsSaving.value = false
    }
  } else {
    categories = undefined
  }

  preferences.$patch((state) => {
    state.userSettings = {
      ...settings,
      customInstructions: activePromptInstructions(
        categories ?? state.promptCategories,
      ),
    }

    if (categories) {
      state.promptCategories = categories
    }
  })

  if (preferencesStorageError.value) {
    message.error(preferencesStorageError.value)

    return
  }

  recordActivity('ui.settings_saved', { settings })

  if (automatic) {
    return categories
  }

  settingsVisible.value = false

  message.success('设置已保存')
}

/** 即时保存默认智能体，使用已保存的邮件设置。
 * @param categories 本次需要持久化的智能体配置。
 * @param base 提交所基于的智能体配置。
 */
function saveDefaultPrompt(
  categories: PromptCategories,
  base: PromptCategories,
) {
  return saveSettings(preferences.userSettings, true, categories, base)
}

/** 收起抽屉，关闭动画期间立即释放交互。 */
function closeSidebar() {
  projectSidebar.value?.dismissMenus()

  sidebarVisible.value = false
}

/** 打开知识库页面，窄屏下同时收起导航。
 * @param page 左侧导航选中的页面。
 */
function openKnowledgePage(page: KnowledgePage) {
  if (workspaceArea.value !== 'knowledge') {
    knowledgeReturnArea = workspaceArea.value
  }

  workspaceArea.value = 'knowledge'

  knowledgePage.value = page

  if (omniActive.value) {
    omniPanel.value = null
  }

  closeSidebar()
}

/** 结束卸载提示，直接进入可导出完整知识库的首页。 */
function openKnowledgeExport() {
  uninstallReminderVisible.value = false

  settingsVisible.value = false

  openKnowledgePage('overview')
}

/** 用户跳过导出后，从本次点击打开原卸载入口。 */
function continueUninstall() {
  uninstallReminderVisible.value = false

  void settingsPanel.value?.openUninstall()
}

/** 打开侧栏选中的对话，也可新建对话。
 * @param id 当前电脑上的助手会话标识，省略时新建。
 * @param viewCompletion 是否从已完成入口打开。
 */
function openAssistant(id?: string, viewCompletion = false) {
  if (
    !preferences.assistantVisible &&
    !(id && preferences.assistantWorkspaceVisible)
  ) {
    return
  }

  if (!id) {
    assistant.newSession()
  } else {
    assistant.openSession(id, viewCompletion)
  }

  workspaceArea.value = 'assistant'

  closeSidebar()
}

/** 在项目会话和当前知识库页面之间切换。 */
function toggleKnowledgeArea() {
  if (workspaceArea.value === 'knowledge') {
    workspaceArea.value = omniActive.value ? 'chat' : knowledgeReturnArea

    closeSidebar()
  } else {
    openKnowledgePage(knowledgePage.value)
  }
}

/** 打开新会话并显示会话区。
 * @param projectId 新会话所属项目，留空则进入独立聊天。
 */
function createWorkspaceThread(projectId?: string) {
  workspaceArea.value = 'chat'

  return workspace.newThread(projectId)
}

/** 从侧栏打开会话，恢复失败时在当前界面显示原因。
 * @param projectId 会话所属项目。
 * @param threadId 选中的会话。
 * @param archived 是否打开归档会话。
 */
async function openSidebarThread(
  projectId: string,
  threadId: string,
  archived?: boolean,
) {
  workspaceArea.value = 'chat'

  const opened = await workspace.selectThread(projectId, threadId, archived)

  if (!opened && threads.error) {
    message.error(threads.error)
  }

  return opened
}

/** 从全能模式列表打开原项目会话，读取失败时保留列表。
 * @param projectId 会话所属项目。
 * @param threadId 选中的会话。
 */
async function openOmniThread(projectId: string, threadId: string) {
  if (omniNavigationBusy.value || !connected.value) {
    return false
  }

  omniAutoSelectionPending.value = false

  if (
    omniProjectChat.value &&
    threads.current?.id === threadId &&
    threads.current.projectId === projectId
  ) {
    workspaceArea.value = 'chat'

    return true
  }
  const panel = omniPanel.value
  const opened = await openSidebarThread(projectId, threadId)

  if (opened && omniActive.value) {
    omniProjectChat.value = true

    if (omniPanel.value === panel) {
      omniPanel.value = null
    }
  }

  return opened
}

/** 打开浮动面板，保留已经固定的面板。
 * @param panel 要打开的面板。
 */
function showOmniFloatingPanel(panel: OmniTemporaryPanel) {
  omniPanel.value = null

  const alreadyOpen =
    panel === 'features' ? omniFeaturesOpen.value : omniPanelPins[panel]

  omniTemporaryPanel.value = alreadyOpen ? null : panel
}

/** 双击切换固定状态，取消固定后可以点击别处收起。
 * @param panel 要固定或取消固定的面板。
 */
function toggleOmniFloatingPanelPin(panel: OmniFloatingPanel) {
  omniPanel.value = null
  const wasPinned = omniPanelPins[panel]

  omniTemporaryPanel.value = wasPinned ? panel : null

  saveOmniPanelPin(panel, !wasPinned)
}

/** 只收起指定的临时面板。
 * @param panel 要收起的面板。
 */
function closeOmniFloatingPanel(panel: OmniTemporaryPanel) {
  if (omniTemporaryPanel.value === panel) {
    omniTemporaryPanel.value = null
  }
}

/** 将选中的功能提示词追加到当前可编辑的草稿。
 * @param prompt 功能清单提供的自然语言模板。
 * @param id 选中的功能标识。
 */
async function insertFeaturePrompt(prompt: string, id: string) {
  if (!omniFeaturesOpen.value || omniFeatureDraftUnavailable.value) {
    return
  }
  const needsAssistant = isManagementFeature(id)

  if (needsAssistant && !workspace.supports(workspaceManagementCapability)) {
    return
  }
  const target = needsAssistant || personal.value ? assistant.draft : draft

  target.value = target.value.trim() ? target.value + '\n\n' + prompt : prompt

  if (omniActive.value) {
    workspaceArea.value = 'chat'

    if (needsAssistant) {
      omniAutoSelectionPending.value = false

      omniProjectChat.value = false
    }
  } else if (needsAssistant) {
    workspaceArea.value = 'assistant'
  }

  closeOmniFloatingPanel('features')

  await nextTick()

  if (omniActive.value) {
    await omniComposer.value?.focusInput()
  } else if (personal.value) {
    await assistantPage.value?.composer?.focusInput()
  } else {
    await composer.value?.focusInput()
  }
}

/** 从收起的功能打开独立面板。
 * @param entry 选中的功能。
 */
function openCollapsedFeature(
  entry: 'mcp' | 'features' | 'tools' | 'settings',
) {
  collapsedFeaturesOpen.value = false

  if (entry === 'tools') {
    pluginOutlet.value?.toggle()

    return
  }

  if (entry === 'settings') {
    toggleSettings()

    return
  }

  if (entry === 'features') {
    showOmniFloatingPanel('features')

    return
  }

  closeOmniFloatingPanel('features')

  mcpOutlet.value?.toggle()
}

/** 收起入口菜单并打开定时任务面板。 */
function openTaskSchedules() {
  collapsedFeaturesOpen.value = false

  omniPanel.value = null

  omniTemporaryPanel.value = null

  schedulesOpen.value = true
}

/** 从执行记录打开小 R 工作目录里的任务会话。
 * @param threadId 本次执行对应的会话。
 */
async function openScheduledRun(threadId: string) {
  if (await openSidebarThread(assistantWorkProject.id, threadId)) {
    schedulesOpen.value = false

    if (omniActive.value) {
      omniProjectChat.value = true
    }
  }
}

/** 关闭历史会话面板并取消固定。 */
function dismissOmniHistory() {
  closeOmniFloatingPanel('history')

  if (omniPanelPins.history) {
    saveOmniPanelPin('history', false)
  }
}

/** 打开历史项目会话，成功后收起临时面板。
 * @param projectId 历史会话所属项目。
 * @param threadId 选中的历史会话。
 */
async function openOmniHistoryThread(projectId: string, threadId: string) {
  if (await openOmniThread(projectId, threadId)) {
    closeOmniFloatingPanel('history')
  }
}

/** 打开小R历史会话，成功后收起临时面板。
 * @param id 选中的小R会话。
 */
async function openOmniHistoryAssistant(id: string) {
  if (await openOmniAssistantSession(id)) {
    closeOmniFloatingPanel('history')
  }
}

/** 打开用户点选的进展会话。
 * @param task 进展条目，带项目编号时为普通会话。
 */
async function openOmniProgress(task: OmniProgressRow) {
  const completed = task.status === 'completed'
  const opened = task.projectId
    ? await openOmniThread(task.projectId, task.id)
    : await openOmniAssistantSession(task.id, completed)

  if (opened && completed) {
    const key = progressRowKey(task)

    if (omniCompletedRows.value.get(key) === task) {
      omniCompletedRows.value.delete(key)
    }
  }
}

/** 从完成提示进入原会话，读取失败时仍可重试。
 * @param notice 本轮完成的会话。
 */
async function openOmniCompletion(notice: OmniCompletionNotice) {
  const opened =
    'session' in notice
      ? await openOmniAssistantSession(notice.session, true)
      : await openOmniThread(notice.projectId, notice.threadId)

  if (opened) {
    dismissOmniCompletion(notice)
  }
}

/** 关闭对应会话的完成提示。
 * @param notice 用户关闭或已到期的提示。
 */
function dismissOmniCompletion(notice: OmniCompletionNotice) {
  if ('session' in notice) {
    assistant.dismissCompletionNotice(notice.revision)
  } else {
    projects.dismissCompletion(notice.threadId)
  }
}

/** 在全能模式内继续已有的小R聊天。
 * @param id 选中的小R会话。
 * @param viewCompletion 是否从完成提示打开。
 */
function openOmniAssistantSession(id: string, viewCompletion = false) {
  omniAutoSelectionPending.value = false

  workspaceArea.value = 'chat'

  omniProjectChat.value = false

  omniLogin.value = false

  omniPanel.value = null

  return assistant.openSession(id, viewCompletion)
}

// 每次进入全能模式时等待会话快照，只在空闲的首页自动打开一次。
watchEffect(
  () => {
    if (!omniAutoSelectionPending.value || !omniActive.value) {
      return
    }

    if (
      workspaceArea.value !== 'chat' ||
      omniProjectChat.value ||
      omniInThread.value ||
      draft.value.trim() ||
      attachments.files.value.length ||
      (omniAssistant.value &&
        (assistant.draft.value.trim() ||
          assistant.attachments.files.value.length))
    ) {
      omniAutoSelectionPending.value = false

      return
    }

    if (
      !connected.value ||
      connecting.value ||
      initialConnectionPending.value ||
      workspace.sidebarLoading.value ||
      projects.refreshing ||
      projects.error ||
      (assistantSupported.value &&
        !assistant.state.value &&
        !assistant.error.value) ||
      omniNavigationBusy.value ||
      omniNeedsAccess.value ||
      appLock.locked
    ) {
      return
    }

    omniAutoSelectionPending.value = false
    const task = omniProgressRows.value.find(
      ({ status }) => status === 'running',
    )

    if (task) {
      openOmniProgress(task)
    }
  },
  { flush: 'post' },
)

/** 顶部操作直接接管交互，不让输入区的关闭遮罩残留。 */
function dismissComposerMenus() {
  composer.value?.dismissMenus()

  assistantPage.value?.composer?.dismissMenus()
}

watch(mode, () => {
  closeSidebar()

  usageVisible.value = false

  if (!dialogNotice.value?.progress) {
    settingsVisible.value = false
  }

  dismissComposerMenus()
})

/** 开关额度面板，同时关闭设置面板。 */
function toggleQuota() {
  dismissComposerMenus()

  if (omniActive.value) {
    omniPanel.value = null
  }

  usageVisible.value = !usageVisible.value

  settingsVisible.value = false
}

/** 开关设置面板，同时关闭额度面板。 */
function toggleSettings() {
  dismissComposerMenus()

  settingsSection.value = 'appearance'

  settingsVisible.value = !settingsVisible.value

  usageVisible.value = false
}

/** 保存三屏右栏的显示偏好，并沿用设置保存的错误反馈。
 * @param key 右栏显示模块或折叠状态。
 * @param value 切换后的显示状态。
 */
function setRightPanel(
  key: keyof WorkspaceRightPanelPreferences,
  value: boolean,
) {
  preferences.rightPanel[key] = value

  if (preferencesStorageError.value) {
    message.error(preferencesStorageError.value)
  }
}

/** 切换右栏卡片。空间不足时仅临时打开所点卡片。
 * @param section 要切换的卡片。
 * @param collapsed 切换后的折叠状态。
 */
function toggleRightPanelSection(
  section: RightPanelSection,
  collapsed: boolean,
) {
  if (rightPanelAutoCollapsed.value) {
    rightPanelPreview.value = collapsed ? null : section

    return
  }

  if (section === 'knowledgeCollapsed') {
    knowledgeCollapsed.value = collapsed
  } else {
    setRightPanel(section, collapsed)
  }
}

/** 从工作区打开指定的设置页，并关闭额度面板。
 * @param section 入口对应的设置分类。
 */
function openSettings(section: SettingsSection) {
  if (section === 'storage' && !storageMigrationAvailable.value) {
    throw new Error('当前电脑入口不支持存储迁移')
  }

  dismissComposerMenus()

  settingsSection.value = section

  settingsVisible.value = true

  usageVisible.value = false
}

/** 进入已有的 CLI 设置，让用户按需确认重启代理。 */
function openCliTools() {
  cliSwitchOpen.value = false

  omniPanel.value = null

  openSettings('cli')
}

/** 关闭待处理会话列表并忽略尚未返回的查询结果。 */
function closePendingConversations() {
  pendingRevision++

  pendingDialog.value = false

  pendingLoading.value = false
}

/** 按工作台原有流程打开会话，失败时保留列表供重试。
 * @param conversation 要打开的待处理会话。
 */
async function selectPendingConversation(
  conversation: DesktopPetPendingConversation,
) {
  if (pendingOpening.value) {
    return
  }

  pendingOpening.value = true

  try {
    if (await workspace.selectThread(conversation.projectId, conversation.id)) {
      closePendingConversations()
    } else {
      message.error(threads.error || '无法打开会话，请重试')
    }
  } finally {
    pendingOpening.value = false
  }
}

/** 读取最新的待处理会话，只有一条时直接打开。 */
async function loadPendingConversations() {
  const revision = ++pendingRevision

  pendingDialog.value = true

  pendingLoading.value = true

  pendingError.value = ''

  try {
    const result = await transport.request<DesktopPetPendingConversation[]>(
      'device.desktopPetPending',
    )

    if (revision !== pendingRevision) {
      return
    }

    pendingConversations.value = result

    if (result.length === 1) {
      await selectPendingConversation(result[0])
    }
  } catch {
    if (revision === pendingRevision) {
      pendingError.value = '待处理会话加载失败'
    }
  } finally {
    if (revision === pendingRevision) {
      pendingLoading.value = false
    }
  }
}

// #ifdef H5
watch(
  [connected, connecting],
  ([online, authenticating]) => {
    if (!online || authenticating || !desktopPetDestination) {
      return
    }

    const destination = desktopPetDestination
    const url = new URL(window.location.href)
    const [route, query] = url.hash.slice(1).split('?')
    const parameters = new URLSearchParams(query)

    desktopPetDestination = null

    if (parameters.has('desktopPet')) {
      parameters.delete('desktopPet')

      url.hash = route + (parameters.size ? '?' + parameters : '')

      window.history.replaceState(window.history.state, '', url)
    }

    if (destination === 'settings') {
      openSettings('desktopPet')
    }

    if (destination === 'pending') {
      void loadPendingConversations()
    }
  },
  { immediate: true },
)
// #endif

onBeforeUnmount(closePendingConversations)

/** 为当前会话或新聊天选择下一次发送使用的提示词。
 * @param categoryId 选中的分类标识，空串跟随默认。
 */
async function selectSessionPrompt(categoryId: string) {
  if (personal.value) {
    if (!assistantPromptDisabled.value) {
      assistant.updateModel({ agentId: categoryId })

      rightPanelPreview.value = null
    }

    return
  }

  if (sessionPromptDisabled.value) {
    return
  }

  try {
    await workspace.selectPromptCategory(categoryId)
  } catch (error) {
    message.error(error instanceof Error ? error.message : '智能体切换失败')

    return
  }

  rightPanelPreview.value = null

  if (preferencesStorageError.value) {
    message.error(preferencesStorageError.value)
  }
}

/** 保存电脑配置后刷新设置状态并关闭当前弹窗，不提交其他偏好草稿。 */
function configurationSaved() {
  const speech = configuration.value === 'speech'

  configurationRevision.value++

  configuration.value = null

  message.success(
    speech ? '语音配置已保存，下次识别生效' : '邮箱配置及电脑提醒选项已保存',
  )
}

/** 邮箱配置保存后同步温度提醒开关，再执行通用保存反馈。
 * @param enabled 电脑已确认保存的温度提醒状态。
 */
function mailConfigurationSaved(enabled: boolean) {
  computerTemperature.setReminderEnabled(enabled)

  configurationSaved()
}

/** 用户主动刷新项目时显示转圈动画并反馈结果。 */
async function refreshProjects() {
  if (projects.refreshing || manuallyRefreshingProjects.value) {
    return
  }

  manuallyRefreshingProjects.value = true

  try {
    await projects.refresh()
  } finally {
    manuallyRefreshingProjects.value = false
  }

  if (!projects.error) {
    if (projects.groups.some((group) => group.error)) {
      message.warning('部分会话刷新失败，请检查连接后重试')
    } else {
      message.success('项目与会话已刷新')
    }
  }
}

/** 用户主动刷新额度时显示转圈动画并反馈结果。 */
async function refreshUsage() {
  const target = quota.value

  if (
    quotaLocalModel.value ||
    target.loading ||
    target.redeeming ||
    manuallyRefreshingUsage.value
  ) {
    return
  }

  const context = preferences.agentContext
  const provider = quotaProvider.value
  const operation = { target, revision: assistantQuotaRevision.value }

  manualUsage.value = operation

  try {
    await target.refresh(true)
  } finally {
    if (manualUsage.value === operation) {
      manualUsage.value = undefined
    }
  }

  if (
    quotaLocalModel.value ||
    target !== quota.value ||
    operation.revision !== assistantQuotaRevision.value ||
    preferences.agentContext !== context ||
    quotaProvider.value !== provider
  ) {
    return
  }

  if (target.error) {
    message.error('额度读取失败，请检查连接后重试')
  } else {
    message.success('使用额度已刷新')
  }
}

/** 用户确认后使用一次额度重置，失败重试沿用同一次操作标识。 */
async function resetUsage() {
  const target = quota.value
  const provider = quotaProvider.value
  const context = preferences.agentContext
  const token = preferences.agentToken
  const revision = assistantQuotaRevision.value
  const sameAccount = () =>
    connected.value &&
    quota.value === target &&
    quotaProvider.value === provider &&
    preferences.agentContext === context &&
    preferences.agentToken === token &&
    assistantQuotaRevision.value === revision

  if (
    !connected.value ||
    target.loading ||
    target.redeeming ||
    resetConfirming.value
  ) {
    return
  }
  const credit = availableResetCredits(target.snapshot.rateLimitResetCredits)[0]

  if (!target.resetPending) {
    resetConfirming.value = true

    try {
      const result = await showDialog({
        title: '确认重置 Codex 额度',
        content:
          '本次重置资格：' +
          (credit
            ? formatResetExpiry(credit.expiresAt)
            : '有效期未提供，由服务选择') +
          '。\n\n确定消耗 1 次重置资格，立即重置符合条件的 Codex 额度吗？',
        confirmText: '确定消耗',
        cancelText: '取消',
      })

      if (!result.confirm || !sameAccount()) {
        return
      }
    } catch {
      message.error('无法打开重置确认，请重试')

      return
    } finally {
      resetConfirming.value = false
    }
  }
  const outcome = await target.redeemReset(credit?.id ?? null)

  if (!sameAccount()) {
    return
  }

  if (outcome === 'reset' || outcome === 'alreadyRedeemed') {
    message.success('Codex 额度已重置')
  } else if (outcome === 'nothingToReset') {
    message.info('当前没有符合条件的额度可重置')
  } else if (outcome === 'noCredit') {
    message.warning('当前账户没有可用重置次数')
  } else if (target.resetError) {
    message.error('重置结果未确认，请点击重试确认')
  }
}
</script>

<template>
  <AppLockScreen :class="theme.className.value" :style="theme.style?.value" />

  <view
    v-show="!appLock.locked"
    class="workspace"
    :class="[
      mode,
      theme.className.value,
      {
        'sidebar-collapsed': sidebar.collapsed.value,
        'sidebar-resizing': sidebar.resizing.value,
        'workspace-native': workspacePlatform === 'app',
        'omni-active': omniActive,
        'omni-effects': omniActive && preferences.glassEnabled,
        'omni-effects-glass': omniActive && preferences.fullGlassEnabled,
        'omni-effects-crystal':
          omniActive && preferences.workspaceEffect === 'crystal',
      },
    ]"
    :style="[viewportStyle, theme.style?.value]"
    @click="rightPanelPreview = null"
    @keydown.esc="rightPanelPreview = null"
  >
    <view
      v-if="!omniActive && mode === 'compact' && drawer.rendered.value"
      class="sidebar-backdrop"
      :class="{ 'is-visible': drawer.shown.value }"
      @click="closeSidebar"
    />

    <view
      v-show="!omniActive && (mode !== 'compact' || drawer.rendered.value)"
      id="workspace-sidebar"
      class="workspace-sidebar"
      :class="{ 'drawer-open': mode === 'compact' && drawer.shown.value }"
      :aria-hidden="omniActive || !sidebarOpen"
      :inert="omniActive || !sidebarOpen || undefined"
      :style="{
        width:
          (mode !== 'compact' && sidebar.collapsed.value
            ? 0
            : sidebar.width.value) + 'px',
        '--sidebar-width': sidebar.width.value + 'px',
      }"
    >
      <ProjectSidebar
        ref="projectSidebar"
        :groups="projects.projectGroups"
        :assistant-workspace="
          preferences.assistantWorkspaceVisible && assistantSupported
            ? projects.assistantWorkspaceGroup
            : undefined
        "
        :assistant-sessions="
          preferences.assistantVisible ? assistant.sessions.value : undefined
        "
        :assistant-running-session-id="assistant.runningSessionId.value"
        :assistant-completed-session-id="assistant.completedSessionId.value"
        :assistant-history-loading="assistant.historyLoading.value"
        :assistant-history-error="assistant.historyError.value"
        :assistant-name="assistant.displayName.value"
        :assistant-avatar="assistant.avatarImage.value"
        :assistant-session="personal ? assistant.session.value : undefined"
        :assistant-active="personal"
        :compact="mode === 'compact'"
        :current-thread-id="personal ? '' : threads.current?.id || ''"
        :current-project-id="
          threads.current?.projectId || projects.currentProjectId
        "
        :connected="connected"
        :loading="
          workspace.sidebarLoading.value ||
          (manuallyRefreshingProjects && !projects.cached)
        "
        :login-required="workspace.authentication.visible.value"
        :busy="
          connecting ||
          workspace.authentication.visible.value ||
          workspace.creatingChat?.value ||
          projectManagement.removing.value ||
          threads.opening ||
          threads.sending ||
          workspace.remoteQueueSending.value
        "
        :refreshing="projects.refreshing"
        :manually-refreshing="manuallyRefreshingProjects"
        :desktop-history-available="preferences.cliProvider === 'codex'"
        :fetching-desktop-thread-id="workspace.fetchingDesktopThreadId.value"
        :exporting-thread-id="workspace.exportingThreadId.value"
        :status="status"
        :reordering="projectManagement.reordering.value"
        :managing="
          projectManagement.saving.value || projectManagement.removing.value
        "
        :error="projects.error"
        @create="createWorkspaceThread"
        @select="openSidebarThread"
        @select-assistant="openAssistant"
        @load-assistant-history="assistant.loadHistory"
        @fetch-desktop="workspace.fetchDesktopThread"
        @toggle="toggleSidebarProject"
        @load="projects.load"
        @refresh="refreshProjects"
        @connection="connectionVisible = true"
        @close="closeSidebar"
        @collapse="toggleSidebar"
        @manage-project="projectManagement.open"
        @remove-project="projectManagement.remove"
        @reorder="projectManagement.move"
        @manage="workspace.manageThread"
        @export-thread="workspace.exportThread"
      >
        <template #conversation-actions>
          <button
            class="icon-button workspace-knowledge-toggle"
            role="button"
            tabindex="0"
            aria-label="知识库"
            :aria-pressed="workspaceArea === 'knowledge'"
            :data-tooltip="
              workspaceArea === 'knowledge' ? '返回项目' : '知识库'
            "
            hover-class="none"
            @click="toggleKnowledgeArea"
            @keydown.enter.prevent="toggleKnowledgeArea"
            @keydown.space.prevent="toggleKnowledgeArea"
          >
            <AppIcon name="knowledge" :size="18" />
          </button>
        </template>

        <template v-if="workspaceArea === 'knowledge'" #feature>
          <view class="workspace-feature-menu" aria-label="知识库">
            <button
              v-for="(item, key) in knowledgeMenu"
              :key="key"
              class="workspace-feature-link"
              role="button"
              tabindex="0"
              :aria-current="knowledgePage === key ? 'page' : undefined"
              hover-class="none"
              @click="openKnowledgePage(key)"
              @keydown.enter.prevent="openKnowledgePage(key)"
              @keydown.space.prevent="openKnowledgePage(key)"
            >
              <AppIcon :name="item.icon" :size="16" />
              <text>{{ item.label }}</text>
            </button>
          </view>
        </template>

        <template #brand>
          <CliSwitcher
            v-if="cliSwitchVisible && (mode !== 'compact' || sidebarVisible)"
            v-model:open="cliSwitchOpen"
            :cli-states="omniCliDownloads.states.value"
            :cli-checking="omniCliDownloads.checking.value"
            :cli-error="omniCliDownloads.error.value"
            :access-error="cliAccessError"
            :provider="preferences.cliProvider"
            :dormant="workspace.cliDormant.value"
            :providers="workspace.cliProviders.value"
            :connections="apiConnections.chatConnections.value"
            :can-configure="apiConnections.supported.value"
            :busy-providers="runningCliProviders"
            :authentication="workspace.cliAuthentication.value"
            :logout-providers="workspace.cliLogoutProviders.value"
            :logging-out="workspace.loggingOutCli.value"
            :disabled="
              !sidebarOpen ||
              !(workspace.unifiedWorkspace.value
                ? workspace.canSwitchExecution.value
                : canSwitchCli) ||
              (workspace.unifiedWorkspace.value &&
                Boolean(threads.current?.archived)) ||
              projectManagement.reordering.value ||
              projectManagement.removing.value ||
              projectManagement.saving.value
            "
            @select="switchCli"
            @login="openCliLogin"
            @logout="workspace.logoutCli"
            @configure="apiConnections.open"
            @configure-local="apiConnections.openLocal"
            @refresh-activity="workspace.refreshCliActivity"
            @install="omniCliDownloads.update"
            @retry-install="omniCliDownloads.read(true)"
            @manage-cli="openCliTools"
          />

          <text v-else>CodeR</text>
        </template>
      </ProjectSidebar>

      <view v-if="usageAvailable" class="sidebar-usage">
        <AppScrollView scroll-y class="sidebar-usage-scroll">
          <UsagePanel
            compact
            :provider="preferences.cliProvider"
            :local-model="localModel"
            :snapshot="usage.snapshot"
            :loading="usage.loading"
            :manually-refreshing="manuallyRefreshingUsage"
            :error="usage.error"
            :redeeming="usage.redeeming"
            :reset-error="usage.resetError"
            :reset-pending="usage.resetPending"
            :reset-disabled="!connected || resetConfirming"
            @refresh="refreshUsage"
            @reset="resetUsage"
          />
        </AppScrollView>
      </view>
    </view>

    <SidebarResizer
      v-if="!omniActive && mode !== 'compact' && !sidebar.collapsed.value"
      :width="sidebar.width.value"
      @begin="sidebar.begin"
      @move="sidebar.move"
      @finish="sidebar.finish"
      @keydown="sidebar.keydown"
    />

    <view
      ref="workspaceMain"
      class="workspace-main"
      :class="{
        'omni-workspace': omniActive,
        'omni-native': omniActive && workspacePlatform === 'app',
        'omni-glass': omniActive && preferences.fullGlassEnabled,
        'omni-both-panels':
          omniActive &&
          omniProgressOpen &&
          (omniHistoryOpen || omniFeaturesOpen),
      }"
      :style="
        omniActive ? [omniMorePosition, omniHeaderStyle] : rightPanelLayout
      "
    >
      <OmniHeader
        v-if="omniActive"
        :in-knowledge="omniKnowledgeOpen"
        :title="
          omniKnowledgeOpen
            ? undefined
            : omniAssistant
              ? assistantSessionTitle
              : threads.current
                ? title
                : undefined
        "
        :directory="
          !omniKnowledgeOpen && !personal && threads.current
            ? omniPath
            : undefined
        "
        :status="personal || omniKnowledgeOpen ? undefined : omniThreadStatus"
        :session-memory="runningMemoryThread ? runningSessionMemory : ''"
        :liquid-glass="preferences.glassEnabled"
        @open-memory="resourceDetailsSection = 'sessions'"
        @back="omniKnowledgeOpen ? toggleKnowledgeArea() : setOmniMode(false)"
      >
        <template v-if="desktopNetworkVisible" #network="{ stacked, glass }">
          <DesktopNetworkStatus
            :class="{ 'liquid-glass': glass }"
            :traffic="desktopNetworkRates"
            :stacked="stacked"
            @open="resourceDetailsSection = 'network'"
          />
        </template>
        <template #device>
          <button
            class="omni-device-link"
            :class="{
              'omni-device-online': connected && !restartRequired,
              'omni-device-restart': restartRequired,
            }"
            role="button"
            data-omni-keyboard
            tabindex="0"
            hover-class="none"
            :disabled="agentRestart.busy.value"
            :aria-label="
              restartRequired
                ? '重启并连接电脑代理'
                : connected
                  ? '设备已连接，打开连接设置'
                  : '连接电脑'
            "
            @click="openConnectionOrRestart"
          >
            <AppIcon name="network-traffic" :size="14" />
            <text v-if="!connected">连接电脑</text>
            <text v-else-if="restartRequired">
              {{ agentRestart.busy.value ? '重启中…' : '重启并连接' }}
            </text>
          </button>
          <UsageTrigger
            v-if="quotaAvailable"
            omni
            :anchor-id="usagePosition.anchorId"
            :local-model="quotaLocalModel"
            :expanded="usageVisible"
            :remaining="remainingUsage"
            @toggle="toggleQuota"
          />
          <ComputerBattery
            v-if="resourceMonitorEnabled"
            :snapshot="computerBattery.snapshot.value"
            :connected="connected"
            :compact="mode === 'compact'"
          />
          <ComputerTemperature
            v-if="resourceMonitorEnabled"
            :snapshot="computerTemperature.snapshot.value"
            :connected="connected"
            :now="computerTemperature.now.value"
            :compact="mode === 'compact'"
          />
          <ComputerMemory
            v-if="resourceMonitorEnabled"
            :snapshot="computerMemory.snapshot.value"
            :compact="mode === 'compact'"
            @open="resourceDetailsSection = 'sessions'"
          />
        </template>
        <template #notices>
          <OmniCompletion
            v-if="
              preferences.completionNotificationsEnabled &&
              connected &&
              !connecting
            "
            :liquid-glass="preferences.glassEnabled"
            :notices="omniCompletionNotices"
            :busy="omniNavigationBusy"
            @open="openOmniCompletion"
            @dismiss="dismissOmniCompletion"
          />
        </template>
      </OmniHeader>
      <view
        v-if="workspacePlatform !== 'app' || !omniActive"
        v-show="!omniActive"
        class="workspace-header"
        :class="{
          'with-plugins': workspace.supports('plugins'),
        }"
        @click="dismissComposerMenus"
      >
        <button
          hover-class="none"
          class="icon-button menu-toggle"
          :class="{ visible: sidebar.collapsed.value }"
          aria-label="打开项目侧栏"
          aria-controls="workspace-sidebar"
          :aria-expanded="
            mode === 'compact' ? sidebarVisible : !sidebar.collapsed.value
          "
          @click="toggleSidebar"
        >
          <AppIcon :name="mode === 'compact' ? 'menu' : 'sidebar'" :size="20" />
        </button>

        <text
          v-if="personal && mode === 'compact'"
          class="compact-assistant ellipsis"
          >{{ assistant.displayName.value }}</text
        >
        <AssistantMark
          v-else-if="personal"
          style="font-size: 22px"
          :avatar="assistant.avatarImage.value"
        />
        <AppIcon
          v-else-if="mode !== 'compact'"
          class="header-folder"
          name="folder"
          :size="17"
        />

        <view class="header-copy">
          <text class="header-title ellipsis">{{
            personal
              ? assistant.displayName.value
              : workspaceArea === 'chat'
                ? title
                : '知识库'
          }}</text>

          <text
            v-if="personal && assistantSessionTitle"
            class="header-subtitle ellipsis"
            >{{ assistantSessionTitle }}</text
          >
          <text
            v-else-if="workspaceArea === 'chat'"
            class="header-subtitle ellipsis"
            >{{ currentProject }}</text
          >
        </view>

        <view class="header-actions">
          <button
            class="icon-button omni-mode-entry"
            hover-class="none"
            aria-label="开启小R全能模式"
            role="button"
            data-omni-keyboard
            tabindex="0"
            data-tooltip="小R全能模式"
            @click.stop="setOmniMode(true)"
          >
            <AssistantMark class="omni-mode-mark" />
          </button>

          <view class="header-metrics" role="group" aria-label="状态指标">
            <UsageTrigger
              v-if="usageAvailable && !omniActive"
              :anchor-id="usagePosition.anchorId"
              :local-model="localModel"
              :expanded="usageVisible"
              :remaining="remainingUsage"
              @toggle="toggleQuota"
            />

            <ComputerBattery
              v-if="resourceMonitorEnabled"
              :snapshot="computerBattery.snapshot.value"
              :connected="connected"
              :compact="mode === 'compact'"
            />

            <ComputerTemperature
              v-if="resourceMonitorEnabled"
              :snapshot="computerTemperature.snapshot.value"
              :connected="connected"
              :now="computerTemperature.now.value"
              :compact="mode === 'compact'"
            />

            <ComputerMemory
              v-if="resourceMonitorEnabled"
              :snapshot="computerMemory.snapshot.value"
              :compact="mode === 'compact'"
              @open="resourceDetailsSection = 'sessions'"
            />
          </view>

          <button
            hover-class="none"
            class="icon-button"
            :aria-label="
              workspace.creatingChat?.value
                ? '正在新建聊天'
                : projectPicker.nativePicking.value
                  ? '正在选择目录'
                  : '新建项目会话'
            "
            data-tooltip="新建项目会话"
            :disabled="
              connecting ||
              workspace.authentication.visible.value ||
              workspace.creatingChat?.value ||
              projectPicker.nativePicking.value
            "
            :aria-busy="
              workspace.creatingChat?.value || projectPicker.nativePicking.value
            "
            @click="openProjectSession"
          >
            <view
              v-if="
                workspace.creatingChat?.value ||
                projectPicker.nativePicking.value
              "
              class="loading-orbit"
              style="width: 19px; height: 19px"
              aria-hidden="true"
            />

            <AppIcon v-else name="plus" :size="19" />
          </button>

          <button
            :id="collapsedFeaturesPosition.anchorId"
            hover-class="none"
            class="icon-button collapsed-features-trigger"
            aria-label="收起的功能"
            aria-haspopup="true"
            aria-controls="collapsed-feature-menu"
            :aria-expanded="collapsedFeaturesOpen"
            data-tooltip="收起的功能"
            @click="collapsedFeaturesOpen = !collapsedFeaturesOpen"
          >
            <AppIcon name="menu" :size="18" svg />
          </button>
        </view>
      </view>

      <view
        v-if="!omniActive && mode === 'expanded' && rightPanelVisible"
        class="workspace-right-anchor"
        @click.stop
      >
        <WorkspaceRightPanel
          :label="personal ? assistant.displayName.value + '右栏' : undefined"
          :memory-collapsed="
            rightPanelAutoCollapsed
              ? rightPanelPreview !== 'memoryCollapsed'
              : preferences.rightPanel.memoryCollapsed
          "
          :prompts-collapsed="
            rightPanelAutoCollapsed
              ? rightPanelPreview !== 'promptsCollapsed'
              : preferences.rightPanel.promptsCollapsed
          "
          :show-memory="rightPanelMemoryVisible"
          :snapshot="computerMemory.snapshot.value"
          :prompt-choices="
            preferences.rightPanel.prompts ? promptChoices : undefined
          "
          :prompt-category="
            personal
              ? assistant.selectedModel.value?.agentId || ''
              : workspace.currentPromptCategory.value
          "
          :default-prompt-category="preferences.promptCategories.activeId"
          :prompt-disabled="
            personal ? assistantPromptDisabled : sessionPromptDisabled
          "
          :soul-progress="personal ? undefined : soulMemory.progress.value"
          :knowledge-status="personal ? undefined : knowledgeActivityText"
          :citations="personal ? undefined : visibleCitations"
          :knowledge-collapsed="
            rightPanelAutoCollapsed
              ? rightPanelPreview !== 'knowledgeCollapsed'
              : knowledgeCollapsed
          "
          @collapse="toggleRightPanelSection"
          @open-resources="resourceDetailsSection = 'sessions'"
          @open-prompt-settings="openSettings('instructions')"
          @select-prompt="selectSessionPrompt"
          @open-citation="openKnowledgeCitation"
        />
      </view>

      <view
        v-if="!connected && unavailableStorage"
        class="connection-banner"
        role="alert"
      >
        <text class="status-dot" />
        <text>
          找不到 CodeR 数据目录 .coder。{{
            unavailableStorage.status === 'offline'
              ? '请接回原硬盘并恢复原盘符，再启动 CodeR。'
              : '请检查数据目录位置，首次使用可运行 CodeR 初始化。'
          }}
          {{ unavailableStorage.target || unavailableStorage.path }}
        </text>
      </view>
      <view v-else-if="connectionBannerVisible" class="connection-banner">
        <text class="status-dot" />

        <text>{{
          status === 'reconnecting'
            ? '连接中断，正在重新连接电脑…'
            : status === 'connecting'
              ? '正在连接电脑…'
              : '尚未连接电脑'
        }}</text>

        <button
          hover-class="none"
          class="connection-settings"
          @click="connectionVisible = true"
        >
          连接设置
        </button>
      </view>

      <view
        v-if="quotaAvailable && usageVisible"
        class="popover-dismiss"
        :class="{ 'omni-quota-dismiss': omniActive }"
        @click="usageVisible = false"
      />

      <MotionPresence
        :visible="quotaAvailable && usageVisible"
        class="quota-popover"
        :class="{
          'quota-popover--billing': quotaProvider === 'deepseek',
          'omni-quota-popover': omniActive,
          'workspace-surface': omniActive,
        }"
        :style="usagePosition.style.value"
      >
        <view
          v-if="omniActive"
          class="workspace-surface-layer"
          aria-hidden="true"
        />
        <UsagePanel
          :provider="quotaProvider"
          :local-model="quotaLocalModel"
          :snapshot="quota.snapshot"
          :loading="quota.loading"
          :manually-refreshing="manuallyRefreshingUsage"
          :error="quota.error"
          :redeeming="quota.redeeming"
          :reset-error="quota.resetError"
          :reset-pending="quota.resetPending"
          :reset-disabled="!connected || resetConfirming"
          @refresh="refreshUsage"
          @reset="resetUsage"
        />
      </MotionPresence>

      <MotionPresence
        v-if="omniActive"
        :visible="omniStarting && !omniKnowledgeOpen"
        class="omni-startup"
        role="status"
      >
        <view class="omni-startup-content">
          <view
            class="loading-orbit loading-orbit--inline"
            aria-hidden="true"
          />
          <text>正在加载工作区…</text>
        </view>
      </MotionPresence>
      <AssistantPage
        v-if="personal && !omniStarting"
        v-show="!omniKnowledgeOpen"
        ref="assistantPage"
        :key="'assistant-' + assistant.owner.value"
        :single-screen="omniAssistant"
        :access-hint="omniAccessHint"
        :show-single-screen-details="omniAssistant && showOmniMore"
        :screenshot="omniAssistant ? screenshot : undefined"
        :capture-disabled="omniAssistant ? omniCaptureDisabled : undefined"
        :switching-directory="omniAssistant && omniProjectChanging"
        :prompt-choices="promptChoices"
        :prompt-disabled="assistantPromptDisabled"
        :client="assistant"
        :workspace-control="workspaceControl"
        :compact="mode === 'compact'"
        :knowledge-changing="knowledgeChanging"
        :knowledge-turn-supported="
          workspace.supports(assistantKnowledgeTurnCapability)
        "
        :speech-available="
          connected && speechConfiguration.state.value?.configured
        "
        :connections="apiConnections.chatConnections.value"
        :supported="assistantSupported"
        :connected="connected"
        :tools="workspace.supports('plugins')"
        @click="dismissOmniProgressOnContentClick"
        @toggle-knowledge="toggleKnowledge"
        @citation="openKnowledgeCitation"
        @manage-prompts="openSettings('instructions')"
        @tools="pluginOutlet?.toggle()"
        @open-tool="pluginOutlet?.openToolById($event)"
        @change-model="openSettings('assistant')"
        @layout-change="syncAppChatLayout"
        @dismiss-details="dismissOmniMore"
        @access="openOmniAccess"
      >
        <template #directory>
          <OmniDirectory
            :assistant="omniAssistantDirectory"
            :liquid-glass="preferences.glassEnabled"
            :name="omniProjectName"
            :path="omniPath"
            :capture-disabled="omniCaptureDisabled"
            :project-selection-available="
              projectSelectionAvailable && !workspace.submitting.value
            "
            :project-picking="projectPicker.nativePicking.value"
            :needs-access="Boolean(omniAccessHint)"
            @select-project="projectPicker.open(true)"
            @attach="assistant.attachments.pick('file')"
            @access="toggleOmniLogin"
            @directory="
              omniPanel = omniPanel === 'directory' ? null : 'directory'
            "
          />
        </template>
      </AssistantPage>
      <AppSegmentedControl
        v-if="omniKnowledgeOpen"
        class="omni-knowledge-nav"
        label="知识库导航"
        :model-value="knowledgePage"
        :options="omniKnowledgeSections"
        @update:model-value="openKnowledgePage"
      />
      <PersonalKnowledgePage
        v-if="workspaceArea === 'knowledge'"
        :key="preferences.agentContext"
        :page="knowledgePage"
        :model-settings-open="apiConnections.visible.value"
        :connected="connected && (!omniActive || !connecting)"
        :storage-migration-available="storageMigrationAvailable"
        @navigate="openKnowledgePage"
        @models="apiConnections.open"
        @storage="openSettings('storage')"
      />

      <view
        v-if="
          !personal && workspaceArea === 'chat' && threads.current?.readOnly
        "
        class="connection-banner"
      >
        <text>{{
          threads.current.archived
            ? '归档会话 · 只读查看'
            : threads.current.executionError || '会话暂时只读，正在自动恢复'
        }}</text>

        <button
          v-if="!threads.current.archived"
          hover-class="none"
          @click="
            workspace.selectThread(
              threads.current.projectId,
              threads.current.id,
            )
          "
        >
          立即重试
        </button>
      </view>

      <CliLoginPanel
        v-if="
          workspaceArea === 'chat' &&
          (!omniActive || omniLogin) &&
          workspace.authentication.visible.value &&
          workspace.authentication.state.value
        "
        :key="preferences.agentContext"
        :provider="preferences.cliProvider"
        :state="workspace.authentication.state.value"
        :layout="mode"
        :busy="workspace.authentication.busy.value"
        :connected="connected && !connecting"
        @login="workspace.authentication.login"
        @refresh="workspace.authentication.refresh"
        @setup="openSettings('cli')"
      />

      <ChatStream
        v-else-if="omniActive || !workspace.authentication.visible.value"
        v-show="
          !omniStarting &&
          !personal &&
          workspaceArea === 'chat' &&
          (!omniActive || Boolean(threads.current) || threads.opening)
        "
        ref="chatStream"
        :single-screen="omniActive"
        :liquid-glass="preferences.glassEnabled"
        :mixed-answer-enabled="preferences.mixedAnswerEnabled"
        :connections="apiConnections.connections.value"
        :provider="preferences.cliProvider"
        :thread="threads.current"
        :busy="threads.busy"
        :compacting="threads.compacting"
        :automatically-compacting="threads.automaticallyCompacting"
        :opening="threads.opening"
        :older-turns="threads.olderTurns"
        :has-older-history="Boolean(threads.historyCursor)"
        :history-reduced="threads.historyReduced"
        :loading-older="threads.loadingOlder"
        :load-older-history="threads.loadOlderHistory"
        :diff="threads.diff"
        :revision="threads.contentRevision"
        :runtime-error="isUsageLimitError(threads.error) ? threads.error : ''"
        :questions="threads.questions"
        :question-busy="threads.questionBusy"
        :knowledge-disabled="!connected || connecting"
        :knowledge-owner="assistant.owner.value"
        :knowledge-enabled="
          Boolean(workspace.currentKnowledgeScope.value.length)
        "
        :interaction-disabled="
          !connected ||
          connecting ||
          composerSending ||
          (omniActive && omniNeedsAccess) ||
          threads.opening ||
          threads.compacting ||
          threads.interrupting ||
          projectManagement.removing.value ||
          Boolean(threads.current?.readOnly)
        "
        @click="dismissOmniProgressOnContentClick"
        @answer="threads.answer"
        @choose="workspace.sendChoice"
        @queue-choice="workspace.queueChoice"
        @open-citation="openKnowledgeCitation"
      >
        <template v-if="omniActive && composer?.showSteerAll" #trailing-action>
          <QueueSteerAllButton
            :disabled="composer?.steerAllDisabled ?? true"
            :sending="workspace.steeringAllPrompts.value"
            @send="workspace.steerAllQueuedPrompts"
          />
        </template>
      </ChatStream>

      <ApprovalCard
        v-for="approval in approvals.queue"
        v-show="!personal && workspaceArea === 'chat'"
        :key="approval.id"
        :approval="approval"
        :busy="Boolean(threads.approvalBusy)"
        @decide="threads.approve"
      />

      <view
        v-if="
          !personal &&
          workspaceArea === 'chat' &&
          activeKnowledgeActivity &&
          knowledgeActivityText &&
          (omniActive || mode !== 'expanded')
        "
        class="chat-knowledge-activity"
        role="status"
      >
        <text>{{ knowledgeActivityText }}</text>
        <view
          v-if="activeKnowledgeActivity?.citations?.length"
          class="chat-knowledge-citations"
        >
          <button
            v-for="citation in activeKnowledgeActivity.citations"
            :key="citation.number"
            class="text-button"
            hover-class="none"
            @click="openKnowledgeCitation(citation)"
          >
            [{{ citation.number }}] {{ citation.title }}
          </button>
        </view>
      </view>
      <OmniGreeting
        v-if="
          omniActive &&
          !omniStarting &&
          !omniKnowledgeOpen &&
          !personal &&
          !threads.current &&
          !threads.opening &&
          !omniLogin
        "
        :title="
          assistantSupported && omniProjectChat
            ? omniProjectName
            : '你好，我是' + assistant.displayName.value
        "
      >
        <OmniProjectIcon v-if="assistantSupported && omniProjectChat" />
        <AssistantMark v-else animated />
      </OmniGreeting>
      <ComposerBar
        v-show="
          !omniStarting &&
          !personal &&
          workspaceArea === 'chat' &&
          (omniActive || !workspace.authentication.visible.value)
        "
        ref="composer"
        v-model="draft"
        :single-screen="omniActive"
        :access-hint="omniAccessHint"
        :liquid-glass="preferences.glassEnabled"
        :show-single-screen-details="
          showOmniMore && !personal && workspaceArea === 'chat'
        "
        :placeholder="
          omniAccessHint
            ? '可以先写下想做的事…'
            : omniActive
              ? threads.current
                ? '给这个任务补充要求…'
                : currentProjectId === 'general-chat'
                  ? undefined
                  : assistantSupported && omniProjectChat
                    ? '发条消息给项目会话…'
                    : '和' + assistant.displayName.value + '聊聊，或交代一件事…'
              : undefined
        "
        :screenshot="screenshot"
        :queued-prompts="promptQueue.current.value"
        :queue-sending="promptQueue.sending.value"
        :steering-all="workspace.steeringAllPrompts.value"
        :queue-available="workspace.supports('promptQueue.enqueue')"
        :remote-prompts="threads.promptQueue?.entries || []"
        :remote-queue-sending="workspace.remoteQueueSending.value"
        :new-thread-sending="workspace.newThreadSending.value"
        :can-send-in-new-thread="
          workspace.cliCapabilities.value.includes(
            'promptQueue.sendInNewThread',
          )
        "
        :can-steer="
          workspace.supports('turn.steer') &&
          Boolean(threads.activeTurnId) &&
          !threads.compacting &&
          !threads.interrupting
        "
        :attachments="attachments.files.value"
        :capture-disabled="omniActive ? omniCaptureDisabled : undefined"
        :speech-disabled="composerSpeechDisabled"
        :attachment-error="attachments.error.value"
        :attachment-loading="attachmentLoading"
        :project-selection-available="projectSelectionAvailable"
        :project-picking="projectPicker.nativePicking.value"
        :busy="threads.busy"
        :disabled="composerDisabled || (omniActive && omniProjectChanging)"
        :draft-editable="
          (!composerInputDisabled || (omniActive && omniNeedsAccess)) &&
          !threads.current?.archived
        "
        :sending="composerSending || workspace.submitting.value"
        :stop-available="Boolean(threads.activeTurnId)"
        :stopping="threads.interrupting"
        :models="models"
        :model-catalog="
          workspace.unifiedWorkspace.value ? workspace.modelCatalog.value : []
        "
        :model-catalog-error="workspace.modelCatalogError.value"
        :model-catalog-loading="workspace.modelCatalogLoading.value"
        :connections="apiConnections.chatConnections.value"
        :prompt-choices="promptChoices"
        :knowledge-scope-icon-only="mode === 'compact'"
        :knowledge-scope-label="
          workspace.knowledgeScopeAvailable.value
            ? workspace.currentKnowledgeScope.value === 'all'
              ? '已启用'
              : '未启用'
            : undefined
        "
        :knowledge-scope-enabled="
          workspace.currentKnowledgeScope.value === 'all'
        "
        :knowledge-scope-disabled="
          !connected ||
          (omniActive && composerDisabled) ||
          knowledgeChanging ||
          composerSending ||
          threads.opening ||
          threads.current?.readOnly ||
          threads.current?.archived
        "
        :prompt-category="workspace.currentPromptCategory.value"
        :default-prompt-category="preferences.promptCategories.activeId"
        :prompt-disabled="sessionPromptDisabled"
        :execution-locked="
          workspace.unifiedWorkspace.value &&
          !workspace.canSwitchExecution.value
        "
        :permission-mode="
          omniActive && !threads.current
            ? undefined
            : threads.current?.permissionMode || 'full'
        "
        :permission-available="workspace.supports('thread.permission')"
        :permission-ask-available="workspace.supports('thread.permission.ask')"
        :permission-busy="threads.permissionBusy"
        :permission-disabled="
          !threads.current || threads.opening || threads.current.readOnly
        "
        :provider="preferences.cliProvider"
        :model="model"
        :effort="effort"
        :fast="fast"
        :context="threads.current?.context || null"
        :context-available="workspace.supports('thread.context')"
        :compact-available="workspace.supports('thread.compact')"
        :can-compact="workspace.canCompact.value"
        :compacting="threads.compacting"
        :compact-hint="compactHint"
        :history="inputHistory"
        :skills="skillCatalog.skills.value"
        :skills-available="workspace.supports('skill.list')"
        :skills-loading="skillCatalog.loading.value"
        :skills-error="skillCatalog.error.value"
        :speech-available="
          connected && speechConfiguration.state.value?.configured
        "
        :speech-context="
          preferences.cliProvider +
          ':' +
          preferences.agentUrl +
          ':' +
          projects.currentProjectId +
          ':' +
          (threads.current?.id || '')
        "
        @click="dismissOmniProgressOnContentClick"
        @layout-change="syncAppChatLayout"
        @dismiss-details="dismissOmniMore"
        @model="workspace.selectModel"
        @catalog-model="workspace.selectCatalogModel"
        @refresh-model-catalog="workspace.refreshModelCatalog"
        @select-prompt="selectSessionPrompt"
        @manage-prompts="openSettings('instructions')"
        @permission="threads.setPermission"
        @effort="effort = $event"
        @fast="fast = $event"
        @reset-model-settings="workspace.resetModelSettings"
        @send="sendMessage()"
        @access="openOmniAccess"
        @steer="sendMessage(true)"
        @send-queued="promptQueue.dispatch"
        @steer-all-queued="workspace.steerAllQueuedPrompts"
        @remove-queued="promptQueue.remove"
        @edit-queued="editQueuedPrompt"
        @move-queued="promptQueue.move"
        @send-in-new-thread="workspace.sendPromptInNewThread"
        @move-remote="workspace.moveRemotePrompt"
        @retry-remote="workspace.updateRemotePrompt($event, 'retry')"
        @remove-remote="workspace.updateRemotePrompt($event, 'remove')"
        @steer-remote="workspace.updateRemotePrompt($event, 'steer')"
        @edit-remote="editRemotePrompt"
        @pick-attachment="attachments.pick"
        @choose-knowledge-scope="toggleKnowledge"
        @select-project="projectPicker.open(true)"
        @remove-attachment="attachments.remove"
        @add-files="attachments.addBrowser"
        @convert-text="workspace.convertLongText"
        @stop="threads.stop"
        @compact="workspace.compactContext"
        @load-skills="skillCatalog.refresh"
      />
      <OmniDirectory
        v-if="omniActive && !omniStarting && !omniKnowledgeOpen && !personal"
        :liquid-glass="preferences.glassEnabled"
        :assistant="
          omniProjectId === assistantWorkProject.id
            ? omniAssistantDirectory
            : undefined
        "
        :name="omniProjectName"
        :path="omniPath"
        :capture-disabled="omniCaptureDisabled"
        :project-selection-available="
          projectSelectionAvailable && !workspace.submitting.value
        "
        :project-picking="projectPicker.nativePicking.value"
        :needs-access="Boolean(omniAccessHint)"
        :login="omniLogin"
        @click="dismissOmniProgressOnContentClick"
        @select-project="projectPicker.open(true)"
        @attach="attachments.pick('file')"
        @directory="omniPanel = omniPanel === 'directory' ? null : 'directory'"
        @access="toggleOmniLogin"
      />
      <OmniDock
        v-if="omniActive"
        v-model="omniPanel"
        :narrow="mode === 'compact'"
        :liquid-glass="preferences.glassEnabled"
        :projects="omniProjects"
        :projects-loading="connecting || projects.refreshing"
        :projects-error="connected ? projects.error : undefined"
        :assistant-name="assistant.displayName.value"
        :assistant-directory="omniAssistantDirectory"
        :project-id="omniProjectId"
        :directory="omniPath"
        :directory-name="omniProjectName"
        :in-thread="omniInThread"
        :project-disabled="omniProjectUnavailable"
        :project-changing="omniProjectChanging"
        :new-disabled="omniNewThreadUnavailable"
        :new-chat-disabled="omniNewChatUnavailable"
        :show-new-assistant="omniProjectId !== assistantWorkProject.id"
        :new-assistant-disabled="omniNewAssistantUnavailable"
        :tools-disabled="!pluginOutlet || pluginOutlet.busy"
        :mcp-disabled="!mcpOutlet || mcpOutlet.busy"
        :knowledge-open="omniKnowledgeOpen"
        :knowledge-scope-enabled="
          connected &&
          !connecting &&
          (omniAssistant
            ? !!assistant.state.value?.knowledgeSessions &&
              assistant.knowledgeEnabled.value
            : workspace.knowledgeScopeAvailable.value &&
              workspace.currentKnowledgeScope.value === 'all')
        "
        :speech-disabled="
          !connected ||
          (omniSpeechAvailable &&
            !omniComposer?.listening &&
            omniCaptureDisabled)
        "
        :listening="omniComposer?.listening || false"
        :connected="connected && !connecting"
        :provider="omniModelStatus.provider"
        :effort="omniModelStatus.effort"
        :model-loading="workspace.cliLoading.value"
        :access-required="Boolean(omniAccessHint)"
        :cli-states="omniCliDownloads.states.value"
        :cli-checking="omniCliDownloads.checking.value"
        :cli-error="omniCliDownloads.error.value"
        :access-error="cliAccessError"
        :effort-levels="omniModelStatus.levels"
        :fast="omniModelStatus.fast"
        :providers="workspace.cliProviders.value"
        :dormant="workspace.cliDormant.value"
        :connections="apiConnections.chatConnections.value"
        :busy-providers="runningCliProviders"
        :logout-providers="workspace.cliLogoutProviders.value"
        :logging-out="workspace.loggingOutCli.value"
        :authentication="
          workspace.authentication.state.value
            ? {
                ...workspace.cliAuthentication.value,
                [preferences.cliProvider]:
                  workspace.authentication.state.value.state,
              }
            : workspace.cliAuthentication.value
        "
        :can-switch="omniCanSwitch"
        :can-configure="apiConnections.supported.value"
        :running-count="omniRunningCount"
        :all-progress-completed="omniAllProgressCompleted"
        :progress-open="omniProgressOpen"
        :history-open="omniHistoryOpen"
        :features-open="omniFeaturesOpen"
        :panel-pins="omniPanelPins"
        :context="omniContext.usage"
        :compacting="omniContext.compacting"
        :compact-available="
          omniAssistant
            ? !!assistant.context.value
            : workspace.supports('thread.compact')
        "
        :can-compact="
          connected &&
          !connecting &&
          !omniKnowledgeOpen &&
          (omniAssistant
            ? !!assistantPage?.canCompact
            : workspace.canCompact.value)
        "
        :compact-hint="omniAssistant ? undefined : compactHint"
        @compact="compactOmniContext"
        @new="newOmniThread('current')"
        @new-chat="newOmniThread('chat')"
        @new-assistant="newOmniThread('assistant')"
        @project="chooseOmniProject"
        @reload-projects="projects.refresh(false)"
        @tools="pluginOutlet?.toggle()"
        @mcp="openCollapsedFeature('mcp')"
        @schedules="openTaskSchedules"
        @knowledge="toggleKnowledgeArea"
        @speech="openOmniSpeech"
        @select="selectOmniProvider"
        @login="loginOmniProvider"
        @install-cli="omniCliDownloads.update"
        @retry-cli="omniCliDownloads.read(true)"
        @manage-cli="openCliTools"
        @logout="workspace.logoutCli"
        @refresh-activity="workspace.refreshCliActivity"
        @settings="openSettings('appearance')"
        @configure="$event ? apiConnections.openLocal() : apiConnections.open()"
        @open-floating-panel="showOmniFloatingPanel"
        @pin-floating-panel="toggleOmniFloatingPanelPin"
        @dismiss-floating-panel="omniTemporaryPanel = null"
      />
      <!-- #ifndef H5 -->
      <view
        v-if="
          omniActive &&
          omniTemporaryPanel &&
          (workspacePlatform !== 'app' || omniTemporaryPanel !== 'progress')
        "
        class="omni-floating-dismiss"
        @click="omniTemporaryPanel = null"
      />
      <!-- #endif -->
      <view v-if="omniActive" class="omni-overlays">
        <view class="omni-side-panels">
          <OmniProgress
            :open="omniProgressOpen"
            :tasks="omniProgressRows"
            :project-id="personal ? undefined : threads.current?.projectId"
            :thread-id="
              personal ? assistant.session.value : threads.current?.id
            "
            :busy="omniNavigationBusy"
            @select="openOmniProgress"
          />
          <OmniHistory
            :open="omniHistoryOpen"
            :groups="projects.groups"
            :project-id="omniProjectId"
            :thread-id="personal ? undefined : threads.current?.id"
            :assistant-sessions="
              assistantSupported ? assistant.sessions.value : undefined
            "
            :assistant-session-id="
              personal ? assistant.session.value : undefined
            "
            :assistant-history-loading="assistant.historyLoading.value"
            :assistant-history-error="assistant.historyError.value"
            :assistant-directory="omniAssistantDirectory"
            :assistant-name="assistant.displayName.value"
            :connected="connected && !connecting"
            :refreshing="projects.refreshing"
            :busy="
              threads.opening ||
              composerSending ||
              workspace.submitting.value ||
              omniProjectChanging
            "
            @close="dismissOmniHistory"
            @load="projects.load"
            @select="openOmniHistoryThread"
            @select-assistant="openOmniHistoryAssistant"
            @reload-assistant="assistant.loadHistory(true)"
          />
          <OmniFeatures
            :open="omniFeaturesOpen"
            :disabled="omniFeatureDraftUnavailable"
            :management-available="
              workspace.supports(workspaceManagementCapability)
            "
            @close="closeOmniFloatingPanel('features')"
            @select="insertFeaturePrompt"
          />
        </view>
      </view>
    </view>

    <ConnectionDialog
      :visible="connectionVisible && !workspace.relaySecret.visible.value"
      :loading="connecting"
      :error="connectionError"
      :connected="connected"
      :restart-required="restartRequired"
      :restart-busy="agentRestart.busy.value"
      :restart-note="agentRestart.note.value"
      :restart-error="agentRestart.error.value"
      @connect="workspace.connect"
      @restart="agentRestart.restart"
      @close="connectionVisible = false"
    />

    <RelaySecretDialog :state="workspace.relaySecret" />

    <PluginOutlet
      v-if="workspace.supports('plugins')"
      ref="pluginOutlet"
      :key="personal ? 'personal-' + assistant.owner.value : 'project'"
      :excluded="[mcpPluginId]"
      :connected="connected && !connecting"
      :agent-key="preferences.agentContext"
      :personal="personal"
      :assistant-name="assistant.displayName.value"
      :project-id="personal ? undefined : pluginProjectId"
      :project-name="personal ? undefined : currentProject"
      :thread-id="personal ? undefined : threads.current?.id"
      :thread-name="!personal && threads.current ? title : undefined"
      :draft="personal ? '' : draft"
      :draft-attachments="personal ? [] : attachments.files.value"
      :settings="
        personal
          ? undefined
          : preferences.settingsForThread(
              threads.current?.id || '',
              threads.current?.agentId,
            )
      "
      :disabled="
        !personal &&
        (!pluginProjectId ||
          !!threads.current?.readOnly ||
          !!threads.current?.archived ||
          threads.opening)
      "
      :prepare-thread="personal ? undefined : workspace.preparePluginThread"
      :request="(action, payload) => transport.request(action, payload)"
      :subscribe="(listener) => transport.subscribe(listener)"
    />

    <PluginOutlet
      v-if="workspace.supports('plugins')"
      ref="mcpOutlet"
      :dedicated="mcpPluginId"
      dedicated-title="MCP 连接"
      :connected="connected && !connecting"
      :agent-key="preferences.agentContext"
      :personal="personal"
      :assistant-name="assistant.displayName.value"
      :project-id="personal ? undefined : pluginProjectId"
      :project-name="personal ? undefined : currentProject"
      :thread-id="personal ? undefined : threads.current?.id"
      :thread-name="!personal && threads.current ? title : undefined"
      :settings="
        personal
          ? undefined
          : preferences.settingsForThread(
              threads.current?.id || '',
              threads.current?.agentId,
            )
      "
      :disabled="
        !personal &&
        (!!threads.current?.readOnly ||
          !!threads.current?.archived ||
          threads.opening)
      "
      :request="(action, payload) => transport.request(action, payload)"
      :subscribe="(listener) => transport.subscribe(listener)"
    />

    <TaskSchedules
      ref="taskSchedules"
      :open="schedulesOpen"
      :available="
        workspace.cliCapabilities.value.includes(taskSchedulesCapability)
      "
      :connected="connected && !connecting"
      :agent-key="preferences.agentContext"
      :blocked-provider="omniNeedsAccess ? preferences.cliProvider : undefined"
      :effect="preferences.workspaceEffect"
      :request="(action, payload) => transport.request(action, payload)"
      @close="schedulesOpen = false"
      @open-run="openScheduledRun"
    />

    <template v-if="collapsedFeaturesOpen && !omniActive">
      <view
        class="collapsed-feature-dismiss"
        aria-hidden="true"
        @click.stop="collapsedFeaturesOpen = false"
      />
      <view
        id="collapsed-feature-menu"
        class="collapsed-feature-menu workspace-surface"
        :style="{ ...collapsedFeaturesPosition.style.value, zIndex: '110' }"
        role="region"
        aria-label="收起的功能"
        @click.stop
      >
        <view class="collapsed-feature-actions">
          <button
            v-if="workspace.supports('plugins')"
            class="workspace-surface-control"
            :disabled="!pluginOutlet || pluginOutlet.busy"
            @click="openCollapsedFeature('tools')"
          >
            <AppIcon name="plugin" :size="18" svg /> 工具
          </button>
          <button
            class="workspace-surface-control"
            @click="openCollapsedFeature('settings')"
          >
            <AppIcon name="settings" :size="18" svg /> 设置
          </button>
          <button
            class="workspace-surface-control"
            :disabled="!mcpOutlet || mcpOutlet.busy"
            @click="openCollapsedFeature('mcp')"
          >
            <AppIcon name="link" :size="18" svg /> MCP 连接
          </button>
          <button
            class="workspace-surface-control"
            @click="openCollapsedFeature('features')"
          >
            <AppIcon name="file" :size="18" svg /> 功能清单
          </button>
          <button
            class="workspace-surface-control"
            @click="openTaskSchedules"
          >
            <AppIcon name="calendar" :size="18" svg /> 定时任务
          </button>
        </view>
      </view>
    </template>

    <view
      v-if="!omniActive && omniFeaturesOpen"
      class="omni-overlays traditional-features-overlay"
    >
      <view class="omni-side-panels">
        <OmniFeatures
          :open="true"
          :disabled="omniFeatureDraftUnavailable"
          :management-available="
            workspace.supports(workspaceManagementCapability)
          "
          @close="closeOmniFloatingPanel('features')"
          @select="insertFeaturePrompt"
        />
      </view>
    </view>

    <ApiConnectionsDialog
      :state="apiConnections"
      :active-provider="preferences.cliProvider"
      :connected="connected && !connecting"
      :stacked="workspacePlatform === 'app' && mode === 'compact'"
      @use="switchCli"
    />

    <LocalModelsDialog
      :state="apiConnections"
      :active-provider="preferences.cliProvider"
      :stacked="mode === 'compact'"
      @use="switchCli"
    />

    <ManagementDialog
      action="project"
      :target="projectManagement.selected.value"
      :loading="projectManagement.saving.value"
      :error="projectManagement.error.value"
      @close="projectManagement.selected.value = null"
      @submit="projectManagement.save"
    />

    <ManagementDialog
      :target="managedThread"
      :action="managementAction"
      :loading="managementLoading"
      :error="managementError"
      @close="managedThread = null"
      @submit="workspace.saveThread"
    />

    <ProjectDialog
      :visible="projectPicker.visible.value"
      :adding="projectPicker.adding.value"
      :projects="projects.projectGroups"
      :current-project-id="projects.currentProjectId"
      :name="projectPicker.name.value"
      :path="projectPicker.path.value"
      :page="projectPicker.page.value"
      :browsing="projectPicker.browsing.value"
      :saving="projectPicker.saving.value"
      :switching-blocked="projectPicker.switchingBlocked.value"
      :error="projectPicker.error.value"
      @close="projectPicker.close"
      @add="projectPicker.startAdding"
      @back="projectPicker.adding.value = false"
      @select="projectPicker.select"
      @browse="projectPicker.browse"
      @create="projectPicker.create"
      @save="projectPicker.save"
      @update:name="projectPicker.name.value = $event"
      @update:path="projectPicker.path.value = $event"
    />

    <AppFormDialog
      :visible="settingsVisible"
      class="settings-dialog"
      title="设置"
      :busy="settingsSaving || Boolean(dialogNotice?.progress)"
      :inert="uninstallReminderVisible || undefined"
      :scroll-body="false"
      :escape-enabled="
        !configuration &&
        !dialogNotice &&
        !uninstallReminderVisible &&
        !dockerUninstallVisible &&
        !skillManagement.mode.value
      "
      @close="settingsVisible = false"
    >
      <UserSettingsPanel
        ref="settingsPanel"
        :assistant-name="assistant.displayName.value"
        :assistant-avatar="assistant.avatarImage.value"
        :desktop-mode-available="workspace.supports('device.desktopMode')"
        :storage-migration-available="storageMigrationAvailable"
        :settings="preferences.userSettings"
        :battery="computerBattery.snapshot.value"
        :prompt-categories="preferences.promptCategories"
        :saving="settingsSaving"
        :save-default-prompt="saveDefaultPrompt"
        :visible="settingsVisible"
        :initial-section="settingsSection"
        :connected="connected"
        :screenshot="screenshot"
        :resource-monitor="memoryAvailable ? computerMemory : undefined"
        :right-panel="preferences.rightPanel"
        :mixed-answer-enabled="preferences.mixedAnswerEnabled"
        :concise-answer-enabled="preferences.conciseAnswerEnabled"
        :skill-management="skillManagement"
        :configuration-revision="configurationRevision"
        :codex-usage-warning-enabled="preferences.codexUsageWarningEnabled"
        :assistant-visible="preferences.assistantVisible"
        :assistant-workspace-visible="preferences.assistantWorkspaceVisible"
        @toggle-codex-usage-warning="toggleCodexUsageWarning"
        @toggle-mixed-answer="toggleMixedAnswer"
        @toggle-concise-answer="toggleConciseAnswer"
        @toggle-assistant="toggleAssistant"
        @toggle-assistant-workspace="
          preferences.assistantWorkspaceVisible = $event
        "
        @update-right-panel="setRightPanel"
        @save="saveSettings"
        @configure-speech="configuration = 'speech'"
        @configure-mail="configuration = 'mail'"
        @request-uninstall="uninstallReminderVisible = true"
        @open-docker-uninstall="dockerUninstallVisible = true"
        ><template #assistant
          ><AssistantSettings
            v-if="assistantSupported"
            :key="assistant.owner.value"
            :client="assistant"
          /><text v-else>请连接支持助手的电脑代理</text></template
        ></UserSettingsPanel
      >
    </AppFormDialog>

    <AppFormDialog
      :visible="settingsVisible && uninstallReminderVisible"
      title="卸载前请导出知识库"
      @close="uninstallReminderVisible = false"
    >
      <text>请先导出个人知识库，以便以后恢复资料。</text>

      <template #footer>
        <view class="uninstall-reminder-actions">
          <button
            class="secondary-button"
            hover-class="none"
            @click="continueUninstall"
          >
            确认卸载
          </button>

          <button
            class="primary-button"
            hover-class="none"
            @click="openKnowledgeExport"
          >
            去导出
          </button>
        </view>
      </template>
    </AppFormDialog>

    <SkillEditorDialog v-if="skillEditorOpened" :management="skillManagement" />

    <!-- #ifdef H5 -->
    <DockerUninstallDialog
      :visible="dockerUninstallVisible"
      @close="dockerUninstallVisible = false"
    />
    <!-- #endif -->

    <SpeechConfigurationDialog
      ref="speechConfigurationDialog"
      :visible="configuration === 'speech'"
      :connected="connected"
      @close="configuration = null"
      @saved="configurationSaved"
    />

    <MailConfigurationDialog
      ref="mailConfigurationDialog"
      :visible="configuration === 'mail'"
      :connected="connected"
      @close="configuration = null"
      @saved="mailConfigurationSaved"
    />

    <SoulMemoryNotice
      :visible="soulMemory.noticeVisible.value"
      :status="soulMemory.notice.value"
      @close="soulMemory.dismiss"
    />

    <MessageToast />

    <WebPageReader
      v-if="webPage.visible.value"
      :visible="webPage.visible.value"
      :loading="webPage.loading.value"
      :error="webPage.error.value"
      :url="webPage.url.value"
      :page="webPage.page.value"
      :file="Boolean(webPage.file.value || webPage.articleFile.value)"
      :hide-address="Boolean(webPage.articleFile.value)"
      :image="webPage.image.value"
      :can-reveal="webPage.canReveal.value"
      :revealing="webPage.revealing.value"
      :can-open-original="Boolean(webPage.downloadableOriginal.value)"
      :opening-original="webPage.openingOriginal.value"
      :pdf-preview="webPage.pdfPreview.value"
      @close="webPage.close"
      @retry="webPage.retry"
      @reveal="webPage.reveal"
      @image-error="webPage.onImageError"
      @open-original="webPage.openOriginal"
    />

    <!-- #ifdef APP-PLUS -->
    <!-- #endif -->

    <ComputerResourceDetails
      v-if="resourceMonitorEnabled"
      :visible="resourceDetailsSection !== null"
      :initial-section="resourceDetailsSection ?? 'sessions'"
      :snapshot="computerMemory.snapshot.value"
      :read-processes="readResourceProcesses"
      @close="resourceDetailsSection = null"
    />

    <DesktopPetPendingDialog
      :visible="pendingDialog"
      :loading="pendingLoading"
      :opening="pendingOpening"
      :error="pendingError"
      :conversations="pendingConversations"
      @close="closePendingConversations"
      @retry="loadPendingConversations"
      @select="selectPendingConversation"
    />

    <KnowledgeCitationDialog
      v-if="knowledgeCitation"
      :citation="knowledgeCitation"
      :connected="connected"
      :context-key="preferences.agentContext"
      @close="knowledgeCitation = undefined"
    />
    <!-- #ifdef APP-PLUS -->
    <AttachmentPreview
      :source="attachmentPreview?.source || ''"
      :name="attachmentPreview?.name || ''"
      fullscreen
      @close="attachmentPreview?.close()"
    />
    <!-- #endif -->
    <AppDialog />
  </view>
</template>

<style scoped lang="scss">
.chat-knowledge-activity {
  padding: 4px 16px;
  font-size: 12px;
}
.chat-knowledge-citations {
  display: flex;
  gap: 8px;
  overflow-x: auto;
}
.chat-knowledge-citations button {
  margin: 0;
  padding: 2px 0;
  background: transparent;
  color: inherit;
  font-size: inherit;
  white-space: nowrap;
}
.settings-dialog {
  --app-form-dialog-width: 820px;
  --app-form-dialog-height: 680px;
  --app-form-dialog-body-flex: 1;
  --app-form-dialog-body-padding: 0;
}

.uninstall-reminder-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.compact-assistant {
  min-width: 0;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
}
.workspace-right-anchor {
  position: relative;
  flex: 0 0 0;
  z-index: 30;
}

.workspace-header {
  container: workspace-header / inline-size;
}

.workspace .new-conversation-actions .workspace-knowledge-toggle {
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  margin: 0;
  padding: 0;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
}

.workspace
  .new-conversation-actions
  .workspace-knowledge-toggle[aria-pressed='true'] {
  border-color: var(--neutral-88);
  background: var(--theme-option-hover);
}

.workspace
  .new-conversation-actions
  .workspace-knowledge-toggle:not(:disabled):is(:hover, :active) {
  background: var(--theme-option-hover);
}

.workspace-feature-menu {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
  padding: 0 10px;
}

.workspace-feature-link {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  margin: 2px 0;
  padding: 0 12px;
  color: var(--neutral-bf);
  background: var(--transparent);
  border-radius: var(--radius-8);
  text-align: left;
  font-size: 14px;
}

.workspace-feature-link[aria-current='page'] {
  color: var(--neutral-ff);
  font-weight: 600;
}

.workspace-feature-menu .workspace-feature-link:is(:hover, :focus) {
  background: var(--transparent);
}
.workspace-header.with-plugins {
  height: auto;
}
.collapsed-feature-dismiss {
  position: fixed;
  inset: 0;
  z-index: 109;
}
.collapsed-feature-menu {
  z-index: 110;
  padding: 8px;
  box-sizing: border-box;
  overflow-y: auto;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-12);
  background: var(--surface-panel);
  box-shadow: 0 8px 28px var(--neutral-18);
}
.collapsed-feature-actions {
  display: grid;
  gap: 8px;
}
.collapsed-feature-actions > button {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  width: 100%;
  padding: 10px 12px;
  font-size: 14px;
}
.header-actions {
  justify-content: flex-end;
}
</style>
