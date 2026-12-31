import { mixedAnswerVersion } from '@coder/protocol/mixedAnswer'
import { storeToRefs } from 'pinia'
import { useWorkspaceStore } from '../store/workspace'
import { usePreferencesStore } from '../store/preferences'
import { message as notify } from '../services/message'
import { onShow, onHide } from '@dcloudio/uni-app'
import {
  applicationVisible,
  applicationLocked,
  pageVisible,
} from '../services/platform'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  ref,
  watch,
} from 'vue'
import { useProjectStore } from '../store/project'
import { useThreadStore } from '../store/thread'
import { useUsageStore } from '../store/usage'
import { isLocalModelUsage, listModels } from '../services/usage'
import { transport } from '../services/transport'
import { useRelaySecret } from './useRelaySecret'
import {
  connectWithRelaySetup,
  relayDirectAddresses,
} from '../services/relayConnection'
import { createTurnCompletionNotifier } from '../services/turnNotifications'
import { createTurnTitleNotifier } from '../services/turnTitle'
import { useCodexStream } from './useCodexStream'
import {
  defaultConversationKnowledgeScope,
  turnKnowledgeScopeCapability,
} from '@coder/protocol/personalKnowledge'
import { chatKnowledgeOptions } from '../services/turn'
import type {
  RemoteConversation,
  RemoteMessage,
  RemoteUsage,
  RemoteProject,
  RemoteAttachment,
  RemotePromptQueue,
  RemoteQueuedPrompt,
  RemoteExecution,
  RemoteCliAuthentication,
} from '../types/protocol'
import { ensureChatProject, type UnarchivedThread } from '../services/project'
import { assistantWorkProject } from '../../../../packages/feature-catalog/src/workspace'
import { useThreadActions } from './useThreadActions'
import { useSkills } from './useSkills'
import { useProjectPicker } from './useProjectPicker'
import { useAttachments, attachmentDraft } from './useAttachments'
import {
  canSteerQueuedPrompt,
  usePromptQueue,
  type QueuedPrompt,
} from './usePromptQueue'
import { useRemotePromptDrafts } from './useRemotePromptDrafts'
import { useComposerDrafts } from './useComposerDrafts'
import { composerContext } from '../services/composerDrafts'
import { isUsageLimitError } from '../services/usageLimitError'
import { isModelLimit } from '@coder/protocol/modelLimit'
import {
  isCliReadinessError,
  workspaceErrorText,
} from '../services/workspaceErrors'
import { restoreRemoteAttachments } from '../services/remoteDraftAttachments'
import {
  createLongTextAttachment,
  isLongText,
} from '../services/longTextAttachment'
import { splitComposerDraft } from '../services/composerDraft'
import { useModelSettings } from './useModelSettings'
import { modelSelectionEffort } from '../services/modelSettings'
import {
  isApiProvider,
  isCodexProvider,
  imagePromptCommand,
  type ApiConnectionsSnapshot,
} from '@coder/protocol/apiConnections'
import { useCliAuthentication } from './useCliAuthentication'
import { useCliCatalog } from './useCliCatalog'
import { useCodexUsageWarning } from './useCodexUsageWarning'
import {
  cliLabel,
  isCliProvider,
  type CliProvider,
} from '../services/cliProfiles'
import {
  sharedFiles,
  sharedText,
  sharedError,
  takeSharedFiles,
} from '../services/incomingShares'

const cliSwitchUnavailableMessage =
  '当前电脑代理未启用 CLI 切换，请更新并重启电脑代理后重新连接'

interface CliDeviceStatus {
  online?: boolean
  initializing?: boolean
  dormant?: boolean
  message?: string
  cliProvider?: CliProvider
  cliProviders?: CliProvider[]
  capabilities?: string[]
  pendingPromptIds?: unknown
  workspaceWarnings?: Partial<Record<CliProvider, string>>
}

/** 协调连接、项目、会话和额度，提供页面所需的业务状态。
 * @param skipAutoSelection 当前入口是否会指定要打开的会话。
 * @param isLocalConnection 当前电脑的接入目录是否将指定接入标记为本地。
 * @param omniMode 当前是否使用全能模式的默认工作目录。
 * @param onPickerProjectSelected 目录选择器成功切换项目草稿后的页面回调。
 */
export function useWorkspace(
  skipAutoSelection = false,
  isLocalConnection: (provider: CliProvider) => boolean = () => false,
  omniMode?: () => boolean,
  onPickerProjectSelected?: () => void,
) {
  const workspaceState = useWorkspaceStore()
  const {
    connecting,
    connectionError,
    connectionVisible,
    switchingCli,
    executionLoading,
    cliCapabilities,
    cliProviders,
    cliRunningProviders,
    workspaceWarnings,
    sidebarVisible,
    draft,
    managedThread,
    managementAction,
    managementLoading,
    managementError,
    fetchingDesktopThreadId,
    submitting,
    submittedHistory,
    foreground,
    restoringConnection,
    cliInitializing,
    remoteQueueSending,
  } = storeToRefs(workspaceState)
  const preferences = usePreferencesStore()
  const initialConnectionPending = ref(
    Boolean(preferences.agentUrl && preferences.agentToken),
  )
  const relaySecret = useRelaySecret()
  const projects = useProjectStore()
  const threads = useThreadStore()
  const draftPromptCategories = ref(new Map<string, string>())
  const draftPromptContext = computed(() =>
    composerContext(preferences.agentContext, projects.currentProjectId),
  )
  const currentPromptCategory = computed(() => {
    if (threads.current) {
      return preferences.threadPromptCategory(
        threads.current.id,
        threads.current.agentId,
      )
    }
    const choice = draftPromptCategories.value.get(draftPromptContext.value)

    return choice &&
      preferences.promptCategories.categories.some(({ id }) => id === choice)
      ? choice
      : ''
  })
  const usage = useUsageStore()
  const turnTitle = createTurnTitleNotifier()
  const turnNotifications = createTurnCompletionNotifier(turnTitle.notify)
  const attachments = useAttachments(true)

  if (omniMode) {
    watch(
      omniMode,
      (required) =>
        projects.setAutomaticSelection(
          !required,
          Boolean(
            threads.current || draft.value || attachments.files.value.length,
          ),
        ),
      { immediate: true, flush: 'sync' },
    )
  }

  const modelSettings = useModelSettings(() => threads.current?.id || '')
  const { models, model, effort, fast, selectModel, resetModelSettings } =
    modelSettings
  let executionSequence = 0
  let applyingExecution = false
  let executionSaveTimer: ReturnType<typeof setTimeout> | undefined
  const sourceCapabilities = ref<string[] | null>(null)
  const sourceProvider = computed(() => {
    const thread = threads.current
    const turns = thread?.turns

    return (
      thread?.sourceProvider ||
      turns?.[turns.length - 1]?.execution?.provider ||
      preferences.cliProvider
    )
  })
  const nextCliProvider = computed(() => {
    const available = cliProviders.value
    const index = available.indexOf(preferences.cliProvider)

    return available[(index + 1) % available.length] || preferences.cliProvider
  })
  const cliSwitchLabel = computed(
    () =>
      '当前 ' +
      cliLabel(preferences.cliProvider) +
      '，切换到 ' +
      cliLabel(nextCliProvider.value),
  )
  const cliOffline = ref(false)
  const cliDormant = ref(false)
  const connected = computed(() => transport.status.value === 'connected')
  const localModel = computed(
    () =>
      isApiProvider(preferences.cliProvider) &&
      (isLocalConnection(preferences.cliProvider) ||
        isLocalModelUsage(usage.snapshot)),
  )
  let cliOfflineError = ''
  const usageAvailable = computed(
    () =>
      (connected.value && localModel.value) ||
      (!cliOffline.value &&
        !cliDormant.value &&
        !authentication.visible.value &&
        (isCodexProvider(preferences.cliProvider) ||
          cliCapabilities.value.includes('usage.read'))),
  )
  let apiUsageContext = ''

  watch(
    [
      () => preferences.agentContext,
      () => preferences.cliProvider,
      () => threads.current?.id,
    ],
    () => {
      apiUsageContext = ''
    },
    { flush: 'sync' },
  )

  /** 进入会话或切换接入时读取额度，避免重复同步触发额外的 API Key 查询。 */
  function refreshEntryUsage() {
    if (!usageAvailable.value || localModel.value) {
      return
    }

    if (isApiProvider(preferences.cliProvider)) {
      const thread = threads.current

      if (
        !thread ||
        (thread.execution &&
          thread.execution.provider !== preferences.cliProvider)
      ) {
        return
      }
      const key = preferences.agentContext + '\n' + thread.id

      if (apiUsageContext === key) {
        return
      }

      apiUsageContext = key

      restartQuotaTimer()
    }

    return usage.refresh(true)
  }

  let composerRevision = 0
  const cliRestartAvailable = computed(
    () =>
      connected.value &&
      cliOffline.value &&
      !authentication.visible.value &&
      isCodexProvider(preferences.cliProvider) &&
      cliCapabilities.value.includes('device.restart'),
  )
  const workspaceWarning = computed(() => {
    const warning = workspaceWarnings.value[preferences.cliProvider]

    if (
      typeof warning !== 'string' ||
      authentication.visible.value ||
      (authentication.state.value?.state === 'authenticated' &&
        isCliReadinessError(warning))
    ) {
      return ''
    }
    const text = workspaceErrorText(warning)

    return text ? cliLabel(preferences.cliProvider) + '：' + text : ''
  })
  const runningCliProviders = computed(() => {
    const running = new Set(cliRunningProviders.value)
    const candidates = new Map(
      projects.groups.flatMap((group) =>
        group.threads.map((thread) => [thread.id, thread] as const),
      ),
    )

    if (threads.current) {
      // 当前详情比列表摘要更新，同一会话只参与一次归属统计。
      candidates.set(threads.current.id, threads.current)
    }

    for (const thread of candidates.values()) {
      if (thread.running || projects.runningIds.includes(thread.id)) {
        const provider =
          thread.turns
            .slice()
            .reverse()
            .find((turn) => ['starting', 'inProgress'].includes(turn.status))
            ?.execution?.provider ||
          thread.sourceProvider ||
          thread.execution?.provider ||
          (!preferences.unifiedWorkspace ? preferences.cliProvider : undefined)

        if (provider) {
          running.add(provider)
        }
      }
    }

    return [...running]
  })
  const projectSwitchBlocked = computed(
    () => threads.opening || threads.sending || remoteQueueSending.value,
  )
  const projectPicker = useProjectPicker({
    context: () => preferences.agentContext,
    currentPath: () =>
      projects.groups.find((group) => group.id === projects.currentProjectId)
        ?.path || '',
    disabled: () => !connected.value,
    switchingBlocked: () => projectSwitchBlocked.value,
    added: (project) => projects.add(project),
    selected: async (projectId) => {
      const context = preferences.agentContext
      const moveDraft = omniMode?.() && !threads.current ? 'if-empty' : false

      if (
        (await newThread(projectId, false, moveDraft)) &&
        context === preferences.agentContext &&
        projects.currentProjectId === projectId
      ) {
        onPickerProjectSelected?.()
      }
    },
  })
  const skillCatalog = useSkills(() => projects.currentProjectId, connected)
  const inputHistory = computed(() => {
    const prompts = (threads.current?.turns.slice(-100) || []).flatMap((turn) =>
      turn.items
        .filter((item) => item.type === 'userMessage')
        .map((item) => item.text),
    )

    return prompts.length ? prompts.slice(-100) : submittedHistory.value
  })
  const authentication = useCliAuthentication({
    context: () => preferences.agentContext,
    provider: () => preferences.cliProvider,
    supported: () => cliCapabilities.value.includes('auth.status'),
    active: () => connected.value && foreground.value && pageVisible(),
    request: (action) => transport.request(action),
    models: () => transport.request('model.list'),
    authenticated: () => {
      usage.reset()

      if (isCliReadinessError(threads.error)) {
        threads.error = ''
      }

      if (isCliReadinessError(connectionError.value)) {
        connectionError.value = ''
      }

      void synchronize(false, true)
    },
  })
  const visibleThreadError = computed(() =>
    workspaceErrorText(threads.error, authentication.state.value),
  )

  useCodexUsageWarning(
    () =>
      connected.value &&
      foreground.value &&
      applicationVisible.value &&
      !applicationLocked.value &&
      usageAvailable.value,
  )
  const visibleConnectionError = computed(
    () =>
      (cliOffline.value && !authentication.visible.value
        ? connectionError.value
        : workspaceErrorText(
            connectionError.value,
            authentication.state.value,
          )) || workspaceWarning.value,
  )

  /** 将 CLI 退出事件转换为可执行的恢复提示，保留其他故障原文。
   * @param message 电脑端返回的故障原因。
   */
  function cliOfflineMessage(message = '') {
    if (new RegExp('^Codex 进程已退出').test(message)) {
      return 'Codex 进程已退出，请重启电脑代理'
    }

    return (
      message ||
      (isCodexProvider(preferences.cliProvider)
        ? 'Codex 未运行，请重启电脑代理'
        : cliLabel(preferences.cliProvider) + ' 暂不可用，请检查电脑端')
    )
  }

  /** 记录当前 CLI 离线提示，供恢复在线时只清除这条临时错误。
   * @param message 电脑端返回的离线原因。
   */
  function reportCliOffline(message = '') {
    cliOfflineError = cliOfflineMessage(message)

    connectionError.value = cliOfflineError
  }

  /** CLI 恢复在线后清除离线提示，保留其他操作失败。 */
  function clearCliOfflineError() {
    if (cliOfflineError && connectionError.value === cliOfflineError) {
      connectionError.value = ''
    }

    cliOfflineError = ''
  }

  // 当前接入报告需要登录时重新核实授权；其他接入的检查不打断当前工作区。
  watch(
    () => workspaceWarnings.value[preferences.cliProvider],
    (warning) => {
      if (
        typeof warning === 'string' &&
        isCliReadinessError(warning) &&
        authentication.state.value?.state === 'authenticated' &&
        connected.value
      ) {
        void authentication.refresh()
      }
    },
  )

  let snapshotLoading = false
  let readTimer: ReturnType<typeof setInterval> | undefined
  let quotaTimer: ReturnType<typeof setInterval> | undefined

  /** 按接入类型轮询额度，API Key 每五分钟读取一次。 */
  function restartQuotaTimer() {
    clearInterval(quotaTimer)

    if (!connected.value || localModel.value) {
      return
    }
    const api = isApiProvider(preferences.cliProvider)

    quotaTimer = setInterval(
      () => {
        if (
          !connecting.value &&
          usageAvailable.value &&
          (!api || Boolean(threads.current)) &&
          connected.value &&
          foreground.value &&
          pageVisible()
        ) {
          void usage.refresh()
        }
      },
      api ? 300000 : 60000,
    )
  }

  watch([() => preferences.cliProvider, localModel], restartQuotaTimer, {
    flush: 'sync',
  })

  let connectionAttempt = 0
  let connectionRevision = 0
  const cliCatalog = useCliCatalog({
    context: () => ({
      revision: connectionRevision,
      connected: connected.value,
      active: foreground.value && pageVisible(),
      capabilities: cliCapabilities.value,
      providers: cliProviders.value,
      provider: preferences.cliProvider,
      authentication: authentication.state.value,
    }),
    runningProviders: cliRunningProviders,
    request: (action) => transport.request(action),
    refreshAuthentication: () => authentication.refresh(),
  })
  const {
    authentication: cliAuthentication,
    models: modelCatalog,
    error: modelCatalogError,
    loading: modelCatalogLoading,
    refreshModels: refreshModelCatalog,
    refreshActivity: refreshCliActivity,
    invalidate: invalidateModelCatalog,
  } = cliCatalog

  // 总目录刷新后同步当前接入；切换过程由执行配置恢复逻辑更新模型。
  watch(modelCatalog, (entries) => {
    const current = entries.find(
      (entry) => entry.provider === preferences.cliProvider,
    )

    if (
      !switchingCli.value &&
      !applyingExecution &&
      current &&
      !current.error &&
      current.models.length &&
      (!current.authentication || current.authentication === 'authenticated')
    ) {
      modelSettings.setModels(current.models)
    }
  })

  const loggingOutCli = ref<CliProvider | null>(null)

  /** 退出指定内置账号，不切换当前接入或删除聊天历史。
   * @param provider 品牌菜单中选择退出的接入。
   */
  async function logoutCli(provider: CliProvider) {
    if (!connected.value || loggingOutCli.value || isApiProvider(provider)) {
      return
    }

    if (runningCliProviders.value.includes(provider)) {
      notify.warning('请先结束 ' + cliLabel(provider) + ' 任务再退出登录')

      return
    }

    const revision = connectionRevision

    loggingOutCli.value = provider

    try {
      const state = await transport.request<RemoteCliAuthentication>(
        'device.logoutCli',
        { provider },
      )

      if (revision !== connectionRevision) {
        return
      }

      if (state?.state !== 'required') {
        throw new Error('退出未完成，请重新检查登录状态')
      }

      applyCliAuthentication(provider, state)

      notify.success('已退出 ' + cliLabel(provider))
    } catch (cause) {
      if (revision === connectionRevision) {
        notify.error(
          cause instanceof Error ? cause.message : '退出失败，请重试',
        )
      }
    } finally {
      loggingOutCli.value = null
    }
  }

  /** 同步账号退出事件，清理当前账号的模型和额度缓存。
   * @param provider 状态变化的接入。
   * @param state 后端确认的授权状态。
   */
  function applyCliAuthentication(
    provider: CliProvider,
    state: RemoteCliAuthentication,
  ) {
    cliCatalog.updateAuthentication(provider, state)

    if (provider === preferences.cliProvider) {
      connectionRevision++

      executionSequence++

      executionLoading.value = false

      applyingExecution = false

      clearSynchronization()

      authentication.reset()

      authentication.state.value = state

      usage.reset()

      modelSettings.clearModels()

      skillCatalog.invalidate()
    }
  }
  const synchronizingRevision = ref<number | null>(null)

  if (omniMode) {
    watch(
      () =>
        omniMode() &&
        isApiProvider(preferences.cliProvider) &&
        connected.value &&
        !connecting.value &&
        !restoringConnection.value &&
        !cliInitializing.value &&
        !executionLoading.value &&
        foreground.value &&
        applicationVisible.value &&
        !applicationLocked.value &&
        !threads.current &&
        !threads.opening &&
        usageAvailable.value &&
        !localModel.value &&
        !usage.snapshot.fetchedAt
          ? preferences.modelContext
          : '',
      (context) => {
        if (context) {
          // 会话尚未打开时补齐首页额度，复用自动查询的去重和失败处理。
          void usage.refresh()
        }
      },
      { immediate: true, flush: 'post' },
    )
  }

  let cliStatusStale = false
  let synchronizationTimer: ReturnType<typeof setTimeout> | undefined
  let synchronizationCooldownRevision = -1
  let synchronizationQueued = false
  let queuedPreserveError = false
  const catalogChangeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let initializationTimer: ReturnType<typeof setTimeout> | undefined
  const cliLoading = computed(
    () =>
      connected.value &&
      (switchingCli.value ||
        connecting.value ||
        cliInitializing.value ||
        restoringConnection.value ||
        executionLoading.value),
  )
  const sidebarLoading = computed(
    () =>
      connected.value &&
      !projects.cached &&
      ((connecting.value && !(switchingCli.value && unifiedWorkspace.value)) ||
        cliInitializing.value ||
        ((restoringConnection.value || projects.refreshing) &&
          !projects.groups.length)),
  )
  const canSwitchCli = computed(
    () =>
      !connecting.value &&
      !executionLoading.value &&
      !submitting.value &&
      !threads.opening &&
      !threads.sending &&
      !threads.steering &&
      !threads.interrupting &&
      (!threads.compacting || unifiedWorkspace.value) &&
      !threads.questionBusy &&
      !threads.approvalBusy &&
      !usage.redeeming &&
      !attachments.picking.value &&
      !attachments.uploading.value &&
      !promptQueue.sending.value &&
      !remoteQueueSending.value &&
      !managementLoading.value,
  )
  const unifiedWorkspace = computed(() =>
    cliCapabilities.value.includes('workspace.unified'),
  )
  const knowledgeScopeAvailable = computed(
    () =>
      unifiedWorkspace.value &&
      cliCapabilities.value.includes('thread.knowledgeScope'),
  )
  const currentKnowledgeScope = computed(
    () =>
      (threads.current
        ? chatKnowledgeOptions().knowledgeScope
        : preferences.chatKnowledgeScope) ??
      threads.current?.knowledgeScope ??
      defaultConversationKnowledgeScope,
  )
  const canSwitchExecution = computed(() => canSwitchCli.value)

  watch(
    [
      sourceProvider,
      () => preferences.cliProvider,
      () => threads.current?.id,
      unifiedWorkspace,
    ],
    async (_values, _previous, onCleanup) => {
      let active = true

      onCleanup(() => {
        active = false
      })

      sourceCapabilities.value = null
      const thread = threads.current
      const provider = sourceProvider.value
      const connection = connectionRevision

      if (
        !unifiedWorkspace.value ||
        !thread ||
        provider === preferences.cliProvider
      ) {
        return
      }

      try {
        const status = await transport.request<CliDeviceStatus>(
          'thread.capabilities',
          { projectId: thread.projectId, threadId: thread.id },
        )

        if (
          active &&
          connection === connectionRevision &&
          threads.current?.id === thread.id &&
          sourceProvider.value === provider
        ) {
          sourceCapabilities.value = status.capabilities || []
        }
      } catch {
        // 来源离线时继续保留下一轮选择；实际任务操作仍由后端校验。
      }
    },
  )
  const autoSelectionPending = ref(!skipAutoSelection)

  const remotePromptDrafts = useRemotePromptDrafts()
  const newThreadSending = ref(new Set<string>())
  // 普通排队先等电脑确认接收，避免新的会话订阅使上传或提交失效。
  let queueHandoff: Promise<boolean> | undefined
  const steeringAllPrompts = ref(false)
  const promptQueue = usePromptQueue({
    context: () =>
      threads.current
        ? composerContext(
            preferences.agentContext,
            threads.current.projectId,
            threads.current.id,
          )
        : '',
    ready: (entry, steer) =>
      connected.value &&
      foreground.value &&
      applicationVisible.value &&
      !applicationLocked.value &&
      pageVisible() &&
      !connecting.value &&
      !threads.opening &&
      !threads.sending &&
      !submitting.value &&
      !executionLoading.value &&
      !threads.steering &&
      !remoteQueueSending.value &&
      (!steeringAllPrompts.value || steer === true) &&
      (!threads.compacting || (!steer && canQueueDuringCompaction(entry))) &&
      !threads.interrupting &&
      !attachments.uploading.value &&
      !restoringConnection.value &&
      !authentication.visible.value &&
      !threads.current?.readOnly,
    busy: () => threads.busy,
    completed: () =>
      threads.current?.turns[threads.current.turns.length - 1]?.status ===
      'completed',
    submitWhileBusy: () => Boolean(threads.promptQueue),
    canDispatch: (entry, steer) =>
      steer ||
      !unifiedWorkspace.value ||
      !entry.provider ||
      entry.provider === sourceProvider.value ||
      (!threads.busy &&
        !threads.promptQueue?.entries.some(
          (item) => !item.movingToNewThread && !item.executionTarget,
        )),
    canAutoSend: (entry) => {
      const turns = threads.current?.turns

      if (
        unifiedWorkspace.value &&
        entry?.provider &&
        entry.provider !== sourceProvider.value
      ) {
        const last = turns?.[turns.length - 1]

        return (
          last?.status === 'completed' ||
          (entry.provider === preferences.cliProvider &&
            changedAfterModelLimit(threads.current?.execution))
        )
      }

      return (
        Boolean(threads.promptQueue) ||
        turns?.[turns.length - 1]?.status === 'completed'
      )
    },
    canResumeAfterCompaction: () =>
      !threads.compacting &&
      !threads.error &&
      !['failed', 'interrupted'].includes(
        threads.current?.turns[threads.current.turns.length - 1]?.status || '',
      ),
    dispatch: async (entry, steer) => {
      const submission = dispatchQueuedPrompt(entry, steer)

      if (steer) {
        return submission
      }

      queueHandoff = submission

      try {
        return await submission
      } finally {
        queueHandoff = undefined
      }
    },
    retain: (entry, steer) =>
      !steer &&
      remotePromptDrafts.retain(
        entry,
        threads.promptQueue?.entries.find((remote) => remote.id === entry.id),
      ),
  })

  const composerDrafts = useComposerDrafts({
    text: draft,
    attachments,
    queue: promptQueue.entries,
    remoteQueue: remotePromptDrafts.entries,
    context: () =>
      composerContext(
        preferences.agentContext,
        threads.current?.projectId || projects.currentProjectId,
        threads.current?.id || '',
      ),
  })

  watch(
    [
      () => threads.promptQueue,
      promptQueue.sending,
      remoteQueueSending,
      steeringAllPrompts,
      () => newThreadSending.value.size,
    ],
    () => {
      const queue = threads.promptQueue

      if (
        !queue ||
        promptQueue.sending.value ||
        remoteQueueSending.value ||
        steeringAllPrompts.value ||
        !threads.current
      ) {
        return
      }

      const context = composerContext(
        preferences.agentContext,
        threads.current.projectId,
        threads.current.id,
      )

      remotePromptDrafts.synchronize(
        context,
        queue.entries.map((entry) => entry.id),
      )

      for (const entry of promptQueue.entries.value) {
        if (
          entry.context === context &&
          !newThreadSending.value.has(entry.id) &&
          queue.acceptedIds.includes(entry.id)
        ) {
          const remote = queue.entries.find((item) => item.id === entry.id)

          if (remotePromptDrafts.retain(entry, remote)) {
            promptQueue.take(entry.id)
          } else {
            promptQueue.remove(entry.id)
          }
        }
      }
    },
    { flush: 'post' },
  )

  const stream = useCodexStream((messages) => {
    for (const message of messages) {
      threads.applyEvent(message)
    }
  })

  watch(
    () => {
      const thread = threads.current
      const lastTurn = thread?.turns[thread.turns.length - 1]

      return [thread?.id, lastTurn?.id, lastTurn?.status]
    },
    () => {
      void turnNotifications
        .observe(threads.current)
        .catch(reportNotificationError)
    },
    { immediate: true, flush: 'post' },
  )

  /** 独立报告手机通知错误，不中断会话状态与引导队列。
   * @param error 通知权限或原生发布错误。
   */
  function reportNotificationError(error: unknown) {
    notify.warning(
      error instanceof Error ? error.message : '手机系统通知发送失败',
    )
  }

  /** 将实时事件交给通知服务，使用当前列表中的会话名称。
   * @param event 任务开始、完成或状态事件。
   */
  function notifyTurn(event: RemoteMessage) {
    const payload = event.payload as { threadId: string }
    const name =
      threads.current?.id === payload.threadId
        ? threads.current.name
        : projects.groups
            .flatMap((group) => group.threads)
            .find((thread) => thread.id === payload.threadId)?.name || ''

    void turnNotifications.handle(event, name).catch(reportNotificationError)
  }

  /** 连接或恢复前台时先确认 CLI，再补齐额度与会话状态。
   * @param preserveError 是否保留 CLI 切换失败等操作错误。
   * @param immediate 登录完成或主动切换后立即恢复，不等待自动同步冷却。
   */
  async function synchronize(preserveError = false, immediate = false) {
    const ticket = connectionRevision

    if (synchronizingRevision.value === ticket) {
      if (cliStatusStale) {
        synchronizationQueued = true
      }

      return
    }

    if (
      !immediate &&
      synchronizationCooldownRevision === ticket &&
      synchronizationTimer !== undefined
    ) {
      synchronizationQueued = true

      queuedPreserveError ||= preserveError

      return
    }

    clearTimeout(synchronizationTimer)

    synchronizationTimer = undefined

    synchronizationQueued = false

    queuedPreserveError = false

    synchronizingRevision.value = ticket

    clearTimeout(initializationTimer)
    let usageRequest = Promise.resolve()
    let cliStatusRequest: Promise<CliDeviceStatus | undefined> | undefined
    let cliStatus: CliDeviceStatus | undefined
    let projectRequest: Promise<void> | undefined
    let retrySynchronization = false

    try {
      if (
        cliStatusStale ||
        cliOffline.value ||
        cliInitializing.value ||
        preferences.cliProvider !== 'codex' ||
        !cliProviders.value.length
      ) {
        cliStatusStale = false

        cliStatusRequest = restoreCli()

        cliStatus = await cliStatusRequest

        if (ticket !== connectionRevision) {
          return
        }
      }

      // 兼容旧代理的初始化提示；新代理通过独立状态区分初始化与故障。
      if (unifiedWorkspace.value) {
        projectRequest = projects.refresh(false)
      }

      cliInitializing.value =
        cliStatus?.initializing === true ||
        (cliStatus?.initializing === undefined &&
          cliStatus?.online === false &&
          new RegExp('CLI 正在初始化').test(cliStatus.message || ''))

      if (cliInitializing.value) {
        return
      }

      if (cliCapabilities.value.includes('auth.status')) {
        const state = await authentication.refresh()

        if (ticket !== connectionRevision) {
          return
        }

        if (state?.state !== 'authenticated') {
          // 统一会话的订阅不依赖当前 CLI 登录，重连后仍须恢复才能切换执行接入。
          if (unifiedWorkspace.value && threads.current) {
            await threads.refresh()
          }

          return
        }

        if (!cliCapabilities.value.includes('thread.read')) {
          cliStatus = await restoreCli()

          if (ticket !== connectionRevision) {
            return
          }
        }
      }

      if (authentication.visible.value) {
        return
      }

      if (cliStatus?.online === false && !cliStatus.dormant) {
        const reason = cliOfflineMessage(cliStatus.message)

        reportCliOffline(cliStatus.message)

        if (!unifiedWorkspace.value) {
          throw new Error(reason)
        }
      }

      if (usageAvailable.value && !isApiProvider(preferences.cliProvider)) {
        usageRequest = usage.refresh()
      }

      const metadataRequests = Promise.allSettled([
        cliStatusRequest,
        projectRequest || projects.refresh(false),
        usageRequest,
        synchronizeRemotePromptDrafts(ticket, cliStatusRequest),
        cliOffline.value || cliDormant.value
          ? undefined
          : listModels().then((result) => {
              if (ticket !== connectionRevision) {
                return
              }

              modelSettings.setModels(result)
            }),
      ])

      await threads.refresh()

      if (ticket !== connectionRevision) {
        return
      }

      if (unifiedWorkspace.value && threads.current?.execution) {
        await refreshExecution(threads.current.execution)
      }

      if (isApiProvider(preferences.cliProvider)) {
        void refreshEntryUsage()
      }

      restoringConnection.value = false
      const results = await metadataRequests

      if (cliStatusRequest && results[0].status === 'rejected') {
        throw results[0].reason
      }

      if (
        ticket === connectionRevision &&
        !preserveError &&
        !cliOffline.value
      ) {
        connectionError.value = ''
      }
    } catch (cause) {
      if (ticket === connectionRevision) {
        cliInitializing.value = false

        cliStatusStale ||= Boolean(cliStatusRequest && !cliStatus)

        retrySynchronization = connected.value

        connectionError.value =
          cause instanceof Error ? cause.message : '同步失败'
      }
    } finally {
      if (
        ticket === connectionRevision &&
        synchronizingRevision.value === ticket
      ) {
        synchronizingRevision.value = null

        restoringConnection.value = false

        synchronizationCooldownRevision = ticket

        synchronizationTimer = setTimeout(() => {
          synchronizationTimer = undefined
          const queued = synchronizationQueued
          const preserve = queuedPreserveError

          synchronizationQueued = false

          queuedPreserveError = false

          if (
            queued &&
            ticket === connectionRevision &&
            connected.value &&
            foreground.value &&
            pageVisible()
          ) {
            void synchronize(preserve)
          }
        }, 2000)

        if (
          (cliInitializing.value || retrySynchronization) &&
          connected.value &&
          foreground.value &&
          pageVisible()
        ) {
          initializationTimer = setTimeout(() => {
            if (
              ticket === connectionRevision &&
              (cliInitializing.value || retrySynchronization) &&
              connected.value &&
              foreground.value &&
              pageVisible()
            ) {
              void synchronize()
            }
          }, 3000)
        }
      }
    }
  }

  /** 重连或返回前台后确认后台会话的待发送标识，释放离线期间已发送的缓存。
   * @param ticket 当前连接版本，避免旧电脑的响应影响新连接。
   * @param statusRequest 可复用的同轮状态查询，避免重复读取设备状态。
   */
  async function synchronizeRemotePromptDrafts(
    ticket: number,
    statusRequest?: Promise<CliDeviceStatus | undefined>,
  ) {
    const agent = preferences.agentContext
    const contexts = remotePromptDrafts.contexts(agent)
    const cachedIds = new Set(
      remotePromptDrafts.entries.value.map((entry) => entry.id),
    )

    if (!contexts.length) {
      return
    }
    const status = statusRequest
      ? await statusRequest
      : await transport.request<CliDeviceStatus>('device.status')

    if (
      !status ||
      ticket !== connectionRevision ||
      agent !== preferences.agentContext ||
      promptQueue.sending.value ||
      remoteQueueSending.value ||
      !Array.isArray(status.pendingPromptIds) ||
      !status.pendingPromptIds.every((id) => typeof id === 'string')
    ) {
      return
    }

    // 查询期间新入队的附件不属于本次快照，留给后续队列事件确认。
    const remainingIds = [
      ...status.pendingPromptIds,
      ...remotePromptDrafts.entries.value
        .filter((entry) => !cachedIds.has(entry.id))
        .map((entry) => entry.id),
    ]

    for (const context of contexts) {
      remotePromptDrafts.synchronize(context, remainingIds)
    }
  }

  // 基础模式只自动打开运行中的项目会话，全能模式由会话进展入口处理。
  watch(
    () => {
      if (
        !autoSelectionPending.value ||
        omniMode?.() ||
        !connected.value ||
        connecting.value ||
        restoringConnection.value ||
        threads.current ||
        threads.opening ||
        threads.sending ||
        remoteQueueSending.value ||
        draft.value.trim() ||
        attachments.files.value.length
      ) {
        return null
      }
      const group = projects.groups.find((item) =>
        item.threads.some((thread) => thread.running),
      )
      const thread = group?.threads.find((item) => item.running)

      return group && thread
        ? { projectId: group.id, threadId: thread.id }
        : null
    },
    (selection) => {
      if (selection) {
        void selectThread(selection.projectId, selection.threadId)
      }
    },
    { immediate: true },
  )

  /**
   * 分流连接、额度和会话事件。
   * @param message 规范化远程消息。
   */
  function handleEvent(message: RemoteMessage) {
    if (message.action === 'settings.skillsChanged') {
      skillCatalog.invalidate()

      return
    }

    if (message.action === 'cli.catalogChanged') {
      invalidateModelCatalog()

      const payload = message.payload as { providers?: unknown } | null

      if (Array.isArray(payload?.providers)) {
        cliProviders.value = [
          ...new Set(payload.providers.filter(isCliProvider)),
        ]
      }

      return
    }

    if (
      switchingCli.value &&
      !unifiedWorkspace.value &&
      !message.action.startsWith('transport.')
    ) {
      return
    }

    if (message.action === 'promptQueue.changed') {
      const payload = message.payload as {
        projectId?: string
        threadId?: string
        ids?: unknown
      }

      if (
        payload.projectId &&
        payload.threadId &&
        Array.isArray(payload.ids) &&
        payload.ids.every((id) => typeof id === 'string') &&
        !(
          (remoteQueueSending.value || promptQueue.sending.value) &&
          threads.current?.id === payload.threadId
        )
      ) {
        remotePromptDrafts.synchronize(
          composerContext(
            preferences.agentContext,
            payload.projectId,
            payload.threadId,
          ),
          payload.ids,
        )
      }

      return
    }

    if (message.action === 'notification.email') {
      const payload = message.payload as { status?: string }

      if (payload.status === 'failed') {
        notify.error('邮件发送失败，请检查电脑端发信配置或授权码')
      }

      return
    }

    if (message.action === 'workspace.sourceOffline') {
      const value = message.payload as {
        provider?: CliProvider
        message?: string
      } | null

      if (value && isCliProvider(value.provider)) {
        workspaceWarnings.value[value.provider] =
          value.message || '接入已离线，请检查电脑代理'
      }

      return
    }

    if (message.action === 'workspace.warnings') {
      workspaceWarnings.value = (message.payload || {}) as Partial<
        Record<CliProvider, string>
      >

      return
    }

    if (message.action === 'auth.changed') {
      const payload = message.payload as {
        provider?: CliProvider
        authentication?: RemoteCliAuthentication
      }

      if (
        payload &&
        isCliProvider(payload.provider) &&
        payload.authentication?.state === 'required' &&
        loggingOutCli.value !== payload.provider
      ) {
        applyCliAuthentication(payload.provider, payload.authentication)
      }

      return
    }

    if (message.action === 'transport.resumed') {
      if (connected.value && foreground.value && pageVisible()) {
        stream.flush()

        void synchronize()
      }

      return
    }

    if (message.action === 'thread.progress') {
      projects.updateRunningProgress(
        message.payload as Parameters<typeof projects.updateRunningProgress>[0],
      )

      return
    }

    if (message.action === 'thread.status') {
      const payload = message.payload as Parameters<
        typeof projects.applyStatus
      >[0]

      projects.applyStatus(payload, threads.current?.id || '')

      threads.applyEvent(message)

      notifyTurn(message)

      return
    }

    if (message.action === 'projects.changed') {
      if (!cliInitializing.value) {
        scheduleCatalogChange('projects')
      }

      return
    }

    if (message.action === 'skills.changed') {
      scheduleCatalogChange('skills')

      return
    }

    if (message.action === 'transport.connected') {
      cliProviders.value = []

      connectionVisible.value = false

      restoringConnection.value = true

      if (!connecting.value) {
        void synchronize()
      }

      clearInterval(quotaTimer)

      clearInterval(readTimer)

      readTimer = setInterval(async () => {
        if (
          connected.value &&
          !connecting.value &&
          !executionLoading.value &&
          !cliInitializing.value &&
          !authentication.visible.value &&
          synchronizingRevision.value !== connectionRevision &&
          foreground.value &&
          pageVisible() &&
          ((threads.current?.readOnly && !threads.current.archived) ||
            (threads.busy &&
              !stream.recentOutput(threads.current?.id || ''))) &&
          !snapshotLoading
        ) {
          snapshotLoading = true

          try {
            if (threads.current?.readOnly) {
              await threads.refreshReadOnly()
            } else {
              stream.flush()

              await threads.refresh()
            }
          } finally {
            snapshotLoading = false
          }
        }
      }, 10000)

      restartQuotaTimer()

      return
    }

    if (message.action === 'transport.disconnected') {
      clearSynchronization()

      invalidateModelCatalog()

      cliInitializing.value = false

      clearTimeout(initializationTimer)

      projectPicker.visible.value = false

      restoringConnection.value = true

      connectionRevision++

      authentication.reset()

      clearInterval(quotaTimer)

      clearInterval(readTimer)

      stream.dispose()

      return
    }

    if (message.action === 'device.offline') {
      cliOffline.value = true

      cliDormant.value = false

      cliInitializing.value = false

      clearTimeout(initializationTimer)

      projects.clearRunning()

      reportCliOffline(
        (message.payload as { message?: string } | null)?.message,
      )

      return
    }

    if (message.action === 'device.online') {
      // 离线状态只包含设备能力，CLI 上线后重新获取登录等能力。
      cliStatusStale = true

      cliOffline.value = false

      cliDormant.value = false

      clearCliOfflineError()

      const value = message.payload as {
        cliProvider?: CliProvider
        removedProvider?: string
        updatedProvider?: string
      } | null

      if (
        value?.removedProvider === preferences.cliProvider &&
        isCliProvider(value.cliProvider)
      ) {
        if (!unifiedWorkspace.value) {
          resetCliState()
        }

        preferences.activateCli(value.cliProvider)

        cliProviders.value = []

        cliCapabilities.value = []

        restoringConnection.value = true

        if (!unifiedWorkspace.value) {
          composerDrafts.select(
            composerContext(preferences.agentContext, '', ''),
          )
        }
      } else if (
        value?.updatedProvider === preferences.cliProvider &&
        isApiProvider(value.updatedProvider)
      ) {
        // 原接入配置已更新：保留会话和草稿，丢弃旧目录并重建订阅。
        connectionRevision++

        cliInitializing.value = false

        clearTimeout(initializationTimer)

        modelSettings.clearModels()

        usage.reset()

        skillCatalog.invalidate()

        restoringConnection.value = true
      }

      if (transport.status.value === 'connected' && !connecting.value) {
        void synchronize(false, cliInitializing.value)
      }

      return
    }

    if (message.action === 'api.connections.changed') {
      invalidateModelCatalog()

      const connections = (message.payload as ApiConnectionsSnapshot)
        ?.connections

      if (Array.isArray(connections)) {
        const ids = new Set(connections.map((value) => value.id))

        cliProviders.value = cliProviders.value.filter(
          (provider) => !isApiProvider(provider) || ids.has(provider),
        )
      }

      return
    }

    if (message.action === 'thread.execution' && unifiedWorkspace.value) {
      const value = message.payload as {
        threadId: string
        execution: RemoteExecution
        executionRevision: number
        readOnly?: boolean
      }

      if (
        threads.current?.id === value.threadId &&
        value.executionRevision >= (threads.current.executionRevision || 0)
      ) {
        const preserveSelection =
          !switchingCli.value &&
          !applyingExecution &&
          Boolean(changedExecution(threads.current))

        threads.invalidateSnapshot(value.threadId)

        if (
          !threads.busy &&
          (threads.current.execution?.provider !== value.execution.provider ||
            threads.current.execution?.model !== value.execution.model)
        ) {
          threads.current.context = null
        }

        threads.current.execution = value.execution

        threads.current.executionRevision = value.executionRevision

        if (typeof value.readOnly === 'boolean') {
          threads.current.readOnly = value.readOnly
        }

        delete threads.current.executionError

        adaptLocalQueue(value.execution)

        if (!switchingCli.value && !applyingExecution && !preserveSelection) {
          void refreshExecution(value.execution).catch((cause) => {
            connectionError.value =
              cause instanceof Error ? cause.message : '执行配置同步失败'
          })
        }
      }

      return
    }

    if (message.action === 'workspace.error') {
      const value = message.payload as { threadId: string; message: string }

      if (threads.current?.id === value.threadId) {
        threads.error = value.message
      }

      return
    }

    if (message.action === 'usage.updated') {
      if (usageAvailable.value && !localModel.value) {
        usage.update(message.payload as RemoteUsage)
      }

      return
    }

    if (message.action === 'thread.unarchived') {
      const result = message.payload as UnarchivedThread

      projects.applyUnarchived(result)

      if (
        threads.current?.id === result.thread.id &&
        threads.current.archived
      ) {
        threads.invalidateSnapshot(result.thread.id)

        void selectThread(result.thread.projectId, result.thread.id)
      }

      return
    }

    if (
      message.action === 'thread.renamed' ||
      message.action === 'thread.archived'
    ) {
      const payload = message.payload as { threadId: string; name?: string }

      if (message.action === 'thread.archived') {
        projects.remove(payload.threadId)

        if (threads.current?.id === payload.threadId) {
          threads.reset()
        }
      } else {
        for (const group of projects.groups) {
          const thread = group.threads.find(
            (item) => item.id === payload.threadId,
          )

          if (thread) {
            thread.name = payload.name || thread.name
          }
        }

        if (threads.current?.id === payload.threadId) {
          threads.invalidateSnapshot(payload.threadId)

          threads.current.name = payload.name || threads.current.name
        }
      }

      return
    }

    if (message.action === 'turn.delta') {
      threads.invalidateSnapshot(
        (message.payload as { threadId: string }).threadId,
      )

      stream.push(message)
    } else {
      stream.flush()

      threads.applyEvent(message)
    }

    if (
      message.action === 'turn.started' ||
      message.action === 'turn.completed'
    ) {
      notifyTurn(message)

      const payload = message.payload as {
        threadId: string
        turn: { id: string; status: string }
      }

      projects.applyStatus(
        {
          threadId: payload.threadId,
          turnId: payload.turn.id,
          status: payload.turn.status,
          running: message.action === 'turn.started',
        },
        threads.current?.id || '',
      )
    }

    if (message.action === 'turn.completed') {
      if (cliRunningProviders.value.length) {
        void refreshCliActivity(true)
      }

      if (usageAvailable.value && !isApiProvider(preferences.cliProvider)) {
        void usage.refresh()
      }
    }
  }

  const unsubscribe = transport.subscribe(handleEvent)

  /** 连接成功且项目准备好后，把分享内容放进可编辑的输入框。 */
  function receiveShares() {
    if (
      !connected.value ||
      connecting.value ||
      projects.refreshing ||
      cliInitializing.value ||
      restoringConnection.value ||
      attachments.uploading.value ||
      threads.opening ||
      threads.sending
    ) {
      return
    }

    if (!sharedFiles.value.length && !sharedText.value) {
      sharedError.value = ''

      return
    }

    if (!projects.currentProjectId) {
      if (!projects.refreshing && !projectPicker.visible.value) {
        projectPicker.open()
      }

      return
    }

    if (threads.current?.readOnly) {
      void newThread(projects.currentProjectId)
    }

    if (sharedText.value) {
      draft.value = [draft.value, sharedText.value].filter(Boolean).join('\n')

      sharedText.value = ''
    }
    const files = takeSharedFiles()

    if (files.length) {
      attachments.add(files)
    }

    sharedError.value = ''

    sidebarVisible.value = false
  }

  watch(
    [
      connected,
      connecting,
      sharedFiles,
      sharedText,
      sharedError,
      () => projects.currentProjectId,
      () => projects.refreshing,
      restoringConnection,
      cliInitializing,
      attachments.uploading,
      () => threads.opening,
      () => threads.sending,
    ],
    receiveShares,
    { immediate: true },
  )

  /** 清除当前 CLI 的内存状态，保留另一套 CLI 的电脑任务和本地草稿。 */
  function resetCliState() {
    clearSynchronization()

    cliOffline.value = false

    cliDormant.value = false

    cliOfflineError = ''

    workspaceWarnings.value = {}

    cliInitializing.value = false

    clearTimeout(initializationTimer)

    authentication.reset()

    turnNotifications.reset()

    turnTitle.reset()

    composerRevision++

    connectionRevision++

    autoSelectionPending.value = !skipAutoSelection

    projects.reset()

    cliRunningProviders.value = []

    cliCatalog.reset()

    threads.reset()

    usage.reset()

    stream.dispose()

    modelSettings.clearModels()

    skillCatalog.invalidate()

    submittedHistory.value = []

    managedThread.value = null
  }

  /** 恢复当前 CLI 的服务端选择，同一条 WebSocket 连接不重复登录。 */
  async function restoreCli() {
    let provider = preferences.cliProvider
    const revision = connectionRevision
    let status = await transport.request<CliDeviceStatus>('device.status')

    if (
      revision !== connectionRevision ||
      provider !== preferences.cliProvider
    ) {
      return
    }

    if (
      status.cliProviders?.length &&
      isCliProvider(status.cliProvider) &&
      status.cliProviders.includes(status.cliProvider) &&
      !status.cliProviders.includes(provider) &&
      status.cliProvider !== provider
    ) {
      provider = status.cliProvider

      preferences.activateCli(provider)

      composerDrafts.select(composerContext(preferences.agentContext, '', ''))
    }

    if ((status.cliProvider || 'codex') !== provider) {
      if (!status.capabilities?.includes('device.switchCli')) {
        throw new Error(cliSwitchUnavailableMessage)
      }

      status = await transport.request('device.switchCli', {
        cliProvider: provider,
        activate: false,
      })
    }

    if (
      revision === connectionRevision &&
      provider === preferences.cliProvider
    ) {
      cliDormant.value = status.dormant === true

      cliOffline.value = status.online === false && !cliDormant.value

      if (!cliOffline.value) {
        clearCliOfflineError()
      }

      if ((cliOffline.value || cliDormant.value) && models.value.length) {
        modelSettings.clearModels()
      }

      cliCapabilities.value = Array.isArray(status.capabilities)
        ? status.capabilities
        : []

      workspaceWarnings.value = status.workspaceWarnings || {}

      preferences.unifiedWorkspace =
        cliCapabilities.value.includes('workspace.unified')

      cliProviders.value = Array.isArray(status.cliProviders)
        ? [...new Set(status.cliProviders.filter(isCliProvider))]
        : status.capabilities?.includes('device.switchCli')
          ? ['codex']
          : [provider]
    }

    return status
  }

  /** 连接电脑统一入口，一个地址和口令用于两套 CLI。
   * @param url 电脑代理的 WebSocket 地址。
   * @param token 电脑显示的共用连接口令。
   */
  async function connect(url: string, token: string) {
    relaySecret.cancel()

    const ticket = ++connectionAttempt
    const directAddresses = relayDirectAddresses(
      token,
      preferences.connectionHistory,
      {
        url: preferences.agentUrl,
        token: preferences.agentToken,
      },
    )
    let authenticated = false

    connecting.value = true

    connectionError.value = ''

    clearInterval(quotaTimer)

    resetCliState()

    cliCapabilities.value = []

    cliProviders.value = []

    preferences.$patch({ agentUrl: url.trim(), agentToken: token.trim() })

    composerDrafts.select(composerContext(preferences.agentContext, '', ''))

    try {
      await connectWithRelaySetup({
        url: url.trim(),
        token: token.trim(),
        directAddresses,
        connection: transport,
        active: () => ticket === connectionAttempt,
        configureSecret: relaySecret.open,
        authenticated: () => {
          if (ticket === connectionAttempt) {
            authenticated = true

            preferences.rememberConnection(url, token)
          }
        },
      })

      authenticated = true

      if (ticket !== connectionAttempt) {
        return
      }

      await restoreCli()

      if (ticket !== connectionAttempt) {
        return
      }

      connectionVisible.value = false

      void synchronize()
    } catch (cause) {
      if (ticket === connectionAttempt) {
        connectionError.value =
          cause instanceof Error ? cause.message : '连接失败'

        if (!authenticated) {
          transport.disconnect()
        }
      }
    } finally {
      if (ticket === connectionAttempt) {
        connecting.value = false

        if (authenticated && !cliProviders.value.length && connected.value) {
          void synchronize(false, true)
        }
      }
    }
  }

  /** 查询当前代理支持的动作，Codex 保持原有功能兼容。
   * @param action 远程动作或能力名称。
   */
  function supports(action: string) {
    if (action === 'skill.list' && unifiedWorkspace.value) {
      return true
    }

    if (
      unifiedWorkspace.value &&
      sourceProvider.value !== preferences.cliProvider &&
      (action.startsWith('promptQueue.') ||
        [
          'turn.steer',
          'thread.compact',
          'thread.context',
          'input.response',
        ].includes(action))
    ) {
      return (
        (action !== 'promptQueue.compact' &&
          isCodexProvider(sourceProvider.value)) ||
        Boolean(sourceCapabilities.value?.includes(action))
      )
    }

    return (
      (action !== 'promptQueue.compact' &&
        isCodexProvider(preferences.cliProvider)) ||
      cliCapabilities.value.includes(action)
    )
  }

  /** 直接选择目录中的模型，跨接入时在同一次执行配置提交中指定模型。
   * @param provider 模型所属接入。
   * @param id 接入真实返回的模型标识，省略时启动所选接入。
   */
  async function selectCatalogModel(provider: CliProvider, id?: string) {
    if (!id) {
      await switchCli(provider)

      return
    }

    if (provider === preferences.cliProvider) {
      selectModel(id)

      return
    }

    const entry = modelCatalog.value.find(
      (entry) => entry.provider === provider,
    )

    if (
      !entry?.models.some((model) => model.id === id) ||
      (entry.authentication && entry.authentication !== 'authenticated')
    ) {
      return
    }

    await switchCli(provider, id)
  }

  /** 原子恢复执行目录，清除旧接入额度，隔离迟到的目录和额度结果。
   * @param execution 电脑端保存的当前会话执行选择。
   */
  async function refreshExecution(execution: RemoteExecution) {
    const sequence = ++executionSequence
    const connection = connectionRevision
    const threadId = threads.current?.id

    applyingExecution = true

    executionLoading.value = true

    clearTimeout(executionSaveTimer)

    const legacy = threads.current?.legacySource

    if (legacy) {
      const agent =
        preferences.agentUrl +
        (legacy.provider === 'codex' ? '' : '#' + legacy.provider)

      composerDrafts.migrate?.(
        composerContext(
          preferences.agentContext,
          threads.current!.projectId,
          threadId,
        ),
        composerContext(agent, legacy.projectId, legacy.threadId),
      )

      if (!execution.model && legacy.provider === execution.provider) {
        const saved = preferences.threadModelSettings[agent]?.[legacy.threadId]

        if (saved) {
          execution = {
            provider: execution.provider,
            model: saved.modelId,
            effort: saved.effort,
            fast: saved.fast,
          }
        }
      }
    }

    try {
      if (
        execution.provider === preferences.cliProvider &&
        !cliDormant.value &&
        models.value.length &&
        !authentication.visible.value
      ) {
        modelSettings.restoreExecution(execution)

        if (isApiProvider(preferences.cliProvider)) {
          void refreshEntryUsage()
        }

        return false
      }

      if (
        !isApiProvider(execution.provider) ||
        execution.provider !== preferences.cliProvider
      ) {
        usage.reset()
      }

      modelSettings.clearModels()

      skillCatalog.invalidate()

      authentication.reset()

      preferences.activateCli(execution.provider)

      const status = await transport.request<CliDeviceStatus>('device.status')

      if (
        sequence !== executionSequence ||
        connection !== connectionRevision ||
        threadId !== threads.current?.id ||
        execution.provider !== preferences.cliProvider
      ) {
        return
      }

      cliCapabilities.value = status.capabilities || []

      cliDormant.value = status.dormant === true

      if (cliDormant.value) {
        cliOffline.value = false

        return false
      }

      cliOffline.value = status.online === false

      if (!cliOffline.value) {
        clearCliOfflineError()
      }

      workspaceWarnings.value = status.workspaceWarnings || {}

      if (cliCapabilities.value.includes('auth.status')) {
        const state = await authentication.refresh()

        if (state?.state !== 'authenticated') {
          return
        }
      }

      if (cliOffline.value) {
        reportCliOffline(status.message)

        return false
      }

      const catalog = await listModels()

      if (
        sequence !== executionSequence ||
        connection !== connectionRevision ||
        threadId !== threads.current?.id ||
        execution.provider !== preferences.cliProvider
      ) {
        return
      }

      cliCapabilities.value = status.capabilities || []

      preferences.unifiedWorkspace =
        cliCapabilities.value.includes('workspace.unified')

      modelSettings.setModels(catalog)

      modelSettings.restoreExecution(execution)

      void refreshEntryUsage()

      return true
    } finally {
      if (sequence === executionSequence) {
        applyingExecution = false

        executionLoading.value = false
      }
    }
  }

  /** 读取当前接入尚未同步的选择，恢复目录及切换接入时不生成旧配置写入。
   * @param thread 当前会话及电脑已确认的执行配置。
   */
  function changedExecution(thread: RemoteConversation) {
    if (
      !models.value.length ||
      thread.execution?.provider !== preferences.cliProvider
    ) {
      return
    }
    const execution: RemoteExecution = {
      provider: preferences.cliProvider,
      model: model.value,
      effort: effort.value,
      fast: fast.value,
    }

    return thread.execution.model === execution.model &&
      (thread.execution.effort || '') === execution.effort &&
      (thread.execution.fast === true) === execution.fast
      ? undefined
      : execution
  }

  /** 保存当前接入的完整选择，切换前复用同一提交以免丢失防抖中的修改。
   * @param thread 要保存配置的当前会话。
   * @param execution 本次确认的模型、档位和 Fast 快照。
   */
  async function persistExecution(
    thread: RemoteConversation,
    execution: RemoteExecution,
  ) {
    applyingExecution = true

    executionLoading.value = true
    const sequence = ++executionSequence
    const connection = connectionRevision

    threads.invalidateSnapshot(thread.id)

    try {
      const selected = await transport.request<RemoteConversation>(
        'thread.execution',
        {
          projectId: thread.projectId,
          threadId: thread.id,
          execution,
          executionRevision: thread.executionRevision || 0,
        },
      )

      if (
        threads.current?.id !== thread.id ||
        sequence !== executionSequence ||
        connection !== connectionRevision
      ) {
        return false
      }

      threads.current.execution = selected.execution

      threads.current.executionRevision = selected.executionRevision

      threads.current.readOnly = selected.readOnly

      if (selected.sourceProvider) {
        threads.current.sourceProvider = selected.sourceProvider
      }

      delete threads.current.executionError

      if (selected.executionError) {
        threads.error = selected.executionError
      }

      adaptLocalQueue(selected.execution)

      if (!isApiProvider(preferences.cliProvider)) {
        usage.reset()

        if (usageAvailable.value && !switchingCli.value) {
          void usage.refresh(true)
        }
      }

      return true
    } catch (cause) {
      if (sequence !== executionSequence || connection !== connectionRevision) {
        return false
      }

      threads.error =
        cause instanceof Error ? cause.message : '执行配置保存失败'

      if (
        threads.current?.id === thread.id &&
        thread.execution &&
        model.value === execution.model &&
        effort.value === (execution.effort || '') &&
        fast.value === (execution.fast === true)
      ) {
        modelSettings.restoreExecution(thread.execution)
      }

      return false
    } finally {
      if (sequence === executionSequence) {
        applyingExecution = false

        executionLoading.value = false

        if (
          connection === connectionRevision &&
          threads.current?.id === thread.id
        ) {
          queueExecutionSave()
        }
      }
    }
  }

  /** 合并连续选择，保存期间的新选择在当前请求结束后继续提交。 */
  function queueExecutionSave() {
    clearTimeout(executionSaveTimer)

    if (
      !unifiedWorkspace.value ||
      applyingExecution ||
      switchingCli.value ||
      !threads.current
    ) {
      return
    }
    const thread = threads.current
    const execution = changedExecution(thread)
    const connection = connectionRevision

    if (!execution) {
      return
    }

    executionSaveTimer = setTimeout(() => {
      if (
        threads.current?.id !== thread.id ||
        connection !== connectionRevision ||
        !connected.value ||
        applyingExecution ||
        switchingCli.value
      ) {
        return
      }

      void persistExecution(thread, execution)
    }, 180)
  }

  watch([model, effort, fast], queueExecutionSave, { flush: 'sync' })

  onScopeDispose(() => {
    relaySecret.cancel()

    executionSequence++

    clearTimeout(executionSaveTimer)
  })

  /** 使用共用连接切换 CLI，不重新认证；失败时保留原会话和输入。
   * @param target 用户直接选择的 CLI，未指定时沿用顺序切换。
   * @param modelId 直接选择的目标模型，未指定时恢复该接入原有设置。
   */
  async function switchCli(target?: CliProvider, modelId?: string) {
    if (target === preferences.cliProvider && !cliDormant.value) {
      return
    }

    if (!canSwitchExecution.value) {
      return
    }

    if (!connected.value) {
      connectionVisible.value = true

      return
    }

    if (unifiedWorkspace.value && target) {
      const ticket = connectionRevision
      const selected = modelCatalog.value
        .find((entry) => entry.provider === target)
        ?.models.find((model) => model.id === modelId)
      const strength = modelSelectionEffort(selected)
      const modelSelection = modelId
        ? { model: modelId, ...(strength ? { effort: strength } : {}) }
        : {}

      switchingCli.value = true

      connecting.value = true

      connectionError.value = ''

      clearTimeout(executionSaveTimer)

      try {
        const current = threads.current

        if (current) {
          threads.invalidateSnapshot(current.id)

          const pending = changedExecution(current)

          if (pending && !(await persistExecution(current, pending))) {
            return
          }

          if (
            ticket !== connectionRevision ||
            threads.current?.id !== current.id
          ) {
            return
          }

          const selected = await transport.request<RemoteConversation>(
            'thread.execution',
            {
              projectId: current.projectId,
              threadId: current.id,
              execution: {
                provider: target,
                ...modelSelection,
              },
              executionRevision: current.executionRevision || 0,
            },
          )

          if (
            ticket !== connectionRevision ||
            threads.current?.id !== current.id
          ) {
            return
          }

          current.execution = selected.execution

          current.executionRevision = selected.executionRevision

          current.context = selected.context

          current.readOnly = selected.readOnly

          if (selected.sourceProvider) {
            current.sourceProvider = selected.sourceProvider
          }

          delete current.executionError

          threads.error = selected.executionError || ''

          adaptLocalQueue(selected.execution)

          await refreshExecution(selected.execution!)
        } else {
          await transport.request('device.switchCli', { cliProvider: target })

          if (ticket !== connectionRevision) {
            return
          }

          await refreshExecution({
            provider: target,
            ...modelSelection,
          })
        }
      } catch (cause) {
        if (ticket === connectionRevision) {
          connectionError.value =
            cause instanceof Error ? cause.message : '执行方式切换失败'
        }
      } finally {
        if (ticket === connectionRevision) {
          switchingCli.value = false

          connecting.value = false
        }
      }

      return
    }

    let ticket = connectionRevision
    let switched = false

    connecting.value = true

    switchingCli.value = true

    connectionError.value = ''

    try {
      const currentStatus = await transport.request<{
        capabilities?: string[]
        cliProviders?: CliProvider[]
      }>('device.status')

      if (ticket !== connectionRevision) {
        return
      }

      if (!currentStatus.capabilities?.includes('device.switchCli')) {
        cliProviders.value = [preferences.cliProvider]

        throw new Error(cliSwitchUnavailableMessage)
      }

      const available = Array.isArray(currentStatus.cliProviders)
        ? [...new Set(currentStatus.cliProviders.filter(isCliProvider))]
        : (['codex'] as CliProvider[])
      const provider =
        target ||
        available[
          (available.indexOf(preferences.cliProvider) + 1) % available.length
        ]

      cliProviders.value = available

      if (
        !provider ||
        !available.includes(provider) ||
        provider === preferences.cliProvider
      ) {
        throw new Error('当前电脑入口没有其他可切换的 CLI')
      }

      const status = await transport.request<{
        cliProvider?: CliProvider
        capabilities?: string[]
      }>('device.switchCli', { cliProvider: provider })

      if (ticket !== connectionRevision) {
        return
      }

      if (status.cliProvider !== provider) {
        throw new Error('电脑代理没有完成 CLI 切换，请更新并重启电脑代理')
      }

      resetCliState()

      ticket = connectionRevision

      restoringConnection.value = true

      preferences.activateCli(provider)

      cliProviders.value = available

      switched = true

      cliCapabilities.value = Array.isArray(status.capabilities)
        ? status.capabilities
        : []

      composerDrafts.select(composerContext(preferences.agentContext, '', ''))
    } catch (cause) {
      if (ticket === connectionRevision) {
        connectionError.value =
          cause instanceof Error ? cause.message : 'CLI 切换失败'
      }
    } finally {
      if (ticket === connectionRevision) {
        switchingCli.value = false

        connecting.value = false

        if (connected.value) {
          void synchronize(!switched, true)
        }
      }
    }
  }

  /** 移除代理刚拒绝的入口，并同步当前连接的可用列表。
   * @param provider 代理已拒绝切换的入口。
   */
  async function refreshCliProvidersAfterRejection(provider: CliProvider) {
    const ticket = connectionRevision
    const remaining = cliProviders.value.filter((item) => item !== provider)

    cliProviders.value = remaining

    const snapshot = cliProviders.value
    const status = await transport
      .request<CliDeviceStatus>('device.status')
      .catch(() => undefined)

    if (
      ticket === connectionRevision &&
      cliProviders.value === snapshot &&
      Array.isArray(status?.cliProviders)
    ) {
      cliProviders.value = [
        ...new Set(status.cliProviders.filter(isCliProvider)),
      ]
    }
  }

  const creatingChat = ref(false)

  /** 更新当前会话或项目新聊天的提示词选择。
   * @param categoryId 选中的分类标识，空串表示跟随默认。
   */
  async function selectPromptCategory(categoryId: string) {
    const thread = threads.current

    if (
      thread &&
      unifiedWorkspace.value &&
      cliCapabilities.value.includes('thread.agent')
    ) {
      const previous = thread.agentId
      const { agentId } = await transport.request<{ agentId: string }>(
        'thread.agent',
        {
          threadId: thread.id,
          projectId: thread.projectId,
          agentId: categoryId,
        },
      )

      if (threads.current === thread && thread.agentId === previous) {
        thread.agentId = agentId
      }
    } else if (thread) {
      preferences.setThreadPromptCategory(thread.id, categoryId)
    } else if (categoryId) {
      draftPromptCategories.value.set(draftPromptContext.value, categoryId)
    } else {
      draftPromptCategories.value.delete(draftPromptContext.value)
    }
  }

  /** 保存当前电脑的知识库偏好，旧电脑端同时保存当前会话的范围。
   * @param scope 手动开关选择的整库或关闭状态。
   */
  async function setKnowledgeScope(scope: 'all' | []) {
    if (!knowledgeScopeAvailable.value || !connected.value || threads.opening) {
      throw new Error('当前会话不可修改知识库范围')
    }
    const thread = threads.current
    const connection = connectionRevision

    if (
      thread &&
      !cliCapabilities.value.includes(turnKnowledgeScopeCapability)
    ) {
      const result = await transport.request<
        Pick<RemoteConversation, 'knowledgeScope'>
      >('thread.knowledgeScope', {
        projectId: thread.projectId,
        threadId: thread.id,
        scope,
      })

      if (connection !== connectionRevision || !connected.value) {
        throw new Error('连接已变化，请重新设置知识库')
      }

      if (threads.current === thread) {
        thread.knowledgeScope = result.knowledgeScope
      }
    }

    preferences.setChatKnowledgeEnabled(scope === 'all')
  }

  /** 创建会话时一并提交草稿的提示词，创建失败可用原选择重试。
   * @param projectId 新会话所属的项目标识。
   */
  async function createDraftThread(projectId: string) {
    const context = draftPromptContext.value
    const scope = knowledgeScopeAvailable.value
      ? preferences.chatKnowledgeScope
      : undefined
    const thread = await threads.create(
      projectId,
      currentPromptCategory.value,
      scope,
    )

    if (thread) {
      draftPromptCategories.value.delete(context)
    }
  }

  /**
   * 创建独立聊天，或进入指定项目的新会话草稿。
   * @param projectId 项目标识。null 表示使用全能模式默认目录，省略时创建独立聊天。
   * @param keepSidebar 是否保留项目侧栏用于继续浏览。
   * @param moveDraft 是否移动草稿。if-empty 在目标无法接收草稿时保留两边的草稿并切换目录。
   */
  async function newThread(
    projectId?: string | null,
    keepSidebar = false,
    moveDraft: boolean | 'if-empty' = false,
  ) {
    const independentChat = projectId !== null && !projectId

    if (
      connecting.value ||
      (!independentChat && authentication.visible.value) ||
      creatingChat.value
    ) {
      return
    }

    autoSelectionPending.value = false

    if (!connected.value) {
      connectionVisible.value = true

      return
    }

    if (projectSwitchBlocked.value) {
      return
    }

    const previousContext = preferences.agentContext
    const previousRevision = composerRevision

    if (queueHandoff) {
      await queueHandoff.catch(() => false)
    }

    if (
      (moveDraft || projectId === null) &&
      (!connected.value ||
        authentication.visible.value ||
        projectSwitchBlocked.value ||
        previousContext !== preferences.agentContext ||
        previousRevision !== composerRevision ||
        (moveDraft &&
          (threads.current ||
            (projectId !== null &&
              !projects.groups.some(({ id }) => id === projectId)))))
    ) {
      return
    }

    if (independentChat) {
      const context = preferences.agentContext
      const provider = preferences.cliProvider
      const revision = composerRevision

      creatingChat.value = true

      try {
        const project = await transport.request<RemoteProject>('project.chat')

        if (
          !connected.value ||
          revision !== composerRevision ||
          context !== preferences.agentContext ||
          provider !== preferences.cliProvider
        ) {
          return
        }

        projects.add(project)

        projectId = project.id
      } catch (cause) {
        notify.error(cause instanceof Error ? cause.message : '无法创建聊天')

        return
      } finally {
        creatingChat.value = false
      }
    }

    const nextProjectId = projectId ?? ''
    const nextDraft = composerContext(preferences.agentContext, nextProjectId)
    const transfer = Boolean(
      moveDraft && (draft.value || attachments.files.value.length),
    )
    const canTransfer = !transfer || composerDrafts.canTransferTo(nextDraft)

    if (!canTransfer && moveDraft === true) {
      notify.warning(
        '无法移入草稿。请确认目标目录没有未发送的内容，并检查草稿存储。',
      )

      return
    }

    projects.selectProject(nextProjectId)

    composerRevision++

    threads.reset()

    composerDrafts.select(nextDraft, transfer && canTransfer)

    if (!keepSidebar) {
      sidebarVisible.value = false
    }

    return true
  }

  /** 为项目草稿创建工具使用的会话，并将输入框草稿转入该会话。
   * @param projectId 打开工具时所在的项目。
   */
  async function preparePluginThread(projectId: string) {
    if (
      !projectId ||
      projectId === 'general-chat' ||
      projects.currentProjectId !== projectId
    ) {
      throw new Error('请先选择项目目录')
    }

    if (
      !connected.value ||
      connecting.value ||
      restoringConnection.value ||
      applicationLocked.value ||
      threads.current ||
      threads.opening ||
      threads.sending ||
      submitting.value
    ) {
      throw new Error('当前无法创建工具会话，请重试')
    }
    const composer = composerRevision
    const connection = connectionRevision

    await composerDrafts.promote(async () => {
      await createDraftThread(projectId)

      if (
        composer !== composerRevision ||
        connection !== connectionRevision ||
        projectId !== projects.currentProjectId ||
        !connected.value ||
        applicationLocked.value
      ) {
        throw new Error('项目或连接已切换，请重新打开工具')
      }
      const thread = threads.current

      if (
        thread?.projectId !== projectId ||
        thread.readOnly ||
        thread.archived
      ) {
        throw new Error(threads.error || '无法创建工具会话，请重试')
      }
    })
  }

  /** 移除本地项目分组，并将当前聊天切换到剩余项目的草稿。
   * @param projectId 电脑端已确认移除的项目标识。
   */
  function removeProject(projectId: string) {
    const removingCurrentThread = threads.current?.projectId === projectId

    draftPromptCategories.value.delete(
      composerContext(preferences.agentContext, projectId),
    )

    projects.removeProject(projectId)

    if (!threads.current || removingCurrentThread) {
      autoSelectionPending.value = false

      composerRevision++

      threads.reset()

      composerDrafts.select(
        composerContext(preferences.agentContext, projects.currentProjectId),
      )
    }
  }

  /**
   * 从项目分组打开历史会话。
   * @param projectId 会话所属项目。
   * @param threadId 会话标识。
   * @param archived 是否只读打开归档记录。
   * @param forceReload 是否由手动按钮覆盖桌面历史。
   */
  async function selectThread(
    projectId: string,
    threadId: string,
    archived = false,
    forceReload = false,
  ) {
    if (remoteQueueSending.value) {
      return false
    }

    autoSelectionPending.value = false

    if (queueHandoff) {
      await queueHandoff.catch(() => false)
    }

    projects.markRead(threadId)

    composerRevision++

    const opened = await threads.open(
      projectId,
      threadId,
      archived,
      forceReload,
    )

    if (!opened) {
      if (new RegExp('归档|不存在|not found', 'i').test(threads.error)) {
        void projects.refresh(false)
      }

      return false
    }

    if (threads.current?.id === threadId) {
      if (threads.current.executionError) {
        threads.error = threads.current.executionError
      }

      projects.markRead(threadId)

      projects.selectProject(projectId)

      composerDrafts.select(
        composerContext(preferences.agentContext, projectId, threadId),
      )

      // 历史已经返回时立即展示，模型与额度查询不阻塞抽屉关闭和草稿切换。
      sidebarVisible.value = false

      if (unifiedWorkspace.value && threads.current.execution) {
        try {
          await refreshExecution(threads.current.execution)
        } catch (cause) {
          connectionError.value =
            cause instanceof Error ? cause.message : '执行配置读取失败'
        }
      }

      if (isApiProvider(preferences.cliProvider)) {
        void refreshEntryUsage()
      }
    }

    return true
  }

  /** 手动获取桌面最新历史并打开会话，正在运行的任务禁止覆盖。
   * @param thread 用户点击获取按钮的会话。
   */
  async function fetchDesktopThread(thread: RemoteConversation) {
    if (
      preferences.cliProvider !== 'codex' ||
      !thread.desktopAvailable ||
      !connected.value ||
      fetchingDesktopThreadId.value ||
      threads.opening ||
      threads.sending ||
      remoteQueueSending.value ||
      thread.archived
    ) {
      return
    }

    if (
      thread.running ||
      (threads.current?.id === thread.id &&
        (threads.busy || threads.compacting || threads.steering))
    ) {
      notify.warning('当前会话正在运行，请任务结束后再获取桌面会话')

      return
    }

    fetchingDesktopThreadId.value = thread.id

    try {
      const opened = await selectThread(
        thread.projectId,
        thread.id,
        false,
        true,
      )

      if (opened) {
        notify.success('已获取桌面最新会话')
      } else if (threads.error) {
        notify.error(threads.error)
      }
    } finally {
      fetchingDesktopThreadId.value = ''
    }
  }

  /** 将待发送引导回填到主输入框，附件随文本一起转交且不覆盖已有草稿。
   * @param id 要重新编辑的本地队列标识。
   */
  function editQueuedPrompt(id: string) {
    if (
      !connected.value ||
      !threads.current ||
      threads.current.readOnly ||
      threads.opening ||
      threads.sending ||
      threads.steering ||
      submitting.value ||
      promptQueue.sending.value ||
      attachments.uploading.value ||
      attachments.picking.value
    ) {
      return false
    }

    if (draft.value.trim() || attachments.files.value.length) {
      notify.warning('输入框已有草稿，请先发送或清空后再重新编辑引导')

      return false
    }

    const entry = promptQueue.take(id)

    if (!entry) {
      return false
    }

    attachments.restore(entry.attachments)

    draft.value = entry.text

    if (
      !unifiedWorkspace.value &&
      (!entry.provider || entry.provider === preferences.cliProvider)
    ) {
      model.value = entry.model

      effort.value = entry.effort

      fast.value = entry.fast === true
    }

    return true
  }

  /** 将完整长内容加入附件，达到附件上限或生成失败时保留输入原文。
   * @param text 待转换的完整文本。
   * @param complete 可选的输入控件完成回调，用于清空原生显示。
   */
  function convertLongText(
    text: string,
    complete?: (converted: boolean) => void,
  ) {
    const content = splitComposerDraft(text)
    let converted = false

    try {
      const source = createLongTextAttachment(content.text)

      attachments.add([source])

      converted = attachments.files.value.some((file) => file.source === source)

      if (converted) {
        draft.value = content.prefix
      }
    } catch (cause) {
      attachments.error.value =
        cause instanceof Error ? cause.message : '长文本转为附件失败，请重试'
    }

    complete?.(converted)

    return converted
  }

  /** 检查当前执行来源能否在压缩时接管普通排队消息。
   * @param entry 已保存执行接入的队列条目；提交前可省略。
   */
  function canQueueDuringCompaction(entry?: QueuedPrompt) {
    const provider = entry?.provider || preferences.cliProvider

    return (
      provider === sourceProvider.value &&
      cliCapabilities.value.includes('promptQueue.enqueueWhileCompacting') &&
      entry?.afterCompaction !== 'steer'
    )
  }

  /** 判断是否已经换到不同模型，且上一轮由额度不足明确拒绝。
   * @param execution 最新确认的模型选择。
   */
  function changedAfterModelLimit(execution?: RemoteExecution) {
    const turns = threads.current?.turns
    const last = turns?.[turns.length - 1]
    const previous = last?.execution

    return Boolean(
      execution?.model &&
      (!previous ||
        previous.provider !== execution.provider ||
        previous.model !== execution.model) &&
      last?.status === 'failed' &&
      isModelLimit(last.error || ''),
    )
  }

  /** 额度不足后，让仍在本机的待发引导使用已确认的新模型。
   * @param execution 最新确认的模型选择。
   * @param started 已确认的新任务，以及启动前上一轮是否因额度失败。
   */
  function adaptLocalQueue(
    execution?: RemoteExecution,
    started?: { afterLimit: boolean },
  ) {
    if (!execution?.model || (threads.busy && !started)) {
      return
    }

    const previousLimited =
      started?.afterLimit ?? changedAfterModelLimit(execution)

    for (const entry of promptQueue.current.value) {
      if (entry.status === 'sending' || entry.movingToNewThread) {
        continue
      }

      const limited = entry.status === 'error' && isModelLimit(entry.error)
      const changed =
        entry.provider !== execution.provider || entry.model !== execution.model

      if (
        (!changed && !started) ||
        (!limited && !(previousLimited && entry.status === 'pending'))
      ) {
        continue
      }

      entry.provider = execution.provider

      entry.model = execution.model

      entry.effort = execution.effort || ''

      entry.fast = execution.fast === true

      entry.status = 'pending'

      entry.error = ''

      entry.resumeAfterCompletion = false
    }
  }

  /** 提交输入；运行中可排队或立即引导，失败保留内容和附件。
   * @param steer 是否立即引导当前运行任务。
   * @returns 提交成功的会话标识，未提交或失败时为空。
   */
  async function send(steer = false): Promise<string | undefined> {
    if (
      !foreground.value ||
      !applicationVisible.value ||
      applicationLocked.value ||
      !pageVisible() ||
      connecting.value ||
      authentication.visible.value ||
      remoteQueueSending.value ||
      restoringConnection.value
    ) {
      return
    }

    const imagePrompt = imagePromptCommand.test(draft.value.trimStart())

    if (imagePrompt) {
      if (
        !unifiedWorkspace.value ||
        threads.busy ||
        steer ||
        attachments.files.value.length
      ) {
        notify.warning('请在空闲会话中发送纯文字生图命令')

        return
      }
    }

    if (
      !imagePrompt &&
      cliDormant.value &&
      (draft.value.trim() || attachments.files.value.length)
    ) {
      const context = preferences.agentContext
      const ticket = composerRevision

      await switchCli(preferences.cliProvider)

      if (
        cliDormant.value ||
        cliOffline.value ||
        authentication.visible.value ||
        context !== preferences.agentContext ||
        ticket !== composerRevision
      ) {
        return
      }
    }

    if (
      !isCodexProvider(preferences.cliProvider) &&
      (!unifiedWorkspace.value ||
        preferences.cliProvider === sourceProvider.value) &&
      threads.busy &&
      !supports(steer ? 'turn.steer' : 'promptQueue.enqueue')
    ) {
      notify.warning(
        '当前 ' +
          cliLabel(preferences.cliProvider) +
          ' 任务仍在执行，请等待结束后发送，或先停止当前任务',
      )

      return
    }

    if (
      !imagePrompt &&
      isLongText(draft.value) &&
      isLongText(splitComposerDraft(draft.value).text) &&
      !convertLongText(draft.value)
    ) {
      return
    }
    const submittedDraft = draft.value
    const text = submittedDraft.trim()
    const selectedModel = model.value
    const selectedEffort = effort.value
    const selectedFast = fast.value

    if (
      !attachments.files.value.length &&
      (text === '/compact' || text === '/压缩上下文')
    ) {
      const thread = threads.current

      if (
        (await compactContext()) &&
        threads.current === thread &&
        draft.value === submittedDraft
      ) {
        draft.value = ''
      }

      return
    }

    if (
      threads.busy &&
      threads.current &&
      !threads.current.readOnly &&
      connected.value &&
      !threads.opening &&
      !submitting.value &&
      !promptQueue.sending.value &&
      !attachments.uploading.value &&
      (text || attachments.files.value.length)
    ) {
      const threadId = threads.current.id
      const deferForCompaction =
        threads.compacting && (steer || !canQueueDuringCompaction())

      try {
        const queuedId = promptQueue.enqueue({
          context: composerContext(
            preferences.agentContext,
            threads.current.projectId,
            threads.current.id,
          ),
          text,
          attachments: [...attachments.files.value],
          model: selectedModel,
          ...(unifiedWorkspace.value
            ? { provider: preferences.cliProvider }
            : {}),
          effort: selectedEffort,
          fast: selectedFast,
          afterCompaction: deferForCompaction
            ? steer
              ? 'steer'
              : 'queue'
            : undefined,
        })

        attachments.take()

        submittedHistory.value = [...submittedHistory.value, text].slice(-100)

        draft.value = ''

        if (deferForCompaction) {
          return threadId
        }

        if (await promptQueue.dispatch(queuedId, steer)) {
          return threadId
        }
      } catch (cause) {
        connectionError.value =
          cause instanceof Error ? cause.message : '无法加入队列'
      }

      return
    }

    if (
      (!text && !attachments.files.value.length) ||
      !connected.value ||
      threads.busy ||
      threads.opening ||
      promptQueue.sending.value ||
      submitting.value
    ) {
      return
    }

    submitting.value = true
    const ticket = composerRevision
    const connection = connectionRevision
    let projectId = projects.currentProjectId
    const useDefaultDirectory = !projectId && !threads.current && omniMode?.()
    const submittedAttachments = [...attachments.files.value]
    let uploaded: RemoteAttachment[] = []
    let accepted = false
    let submittedThreadId: string | undefined

    try {
      if (useDefaultDirectory) {
        const project = await ensureChatProject(assistantWorkProject.id)

        if (
          applicationLocked.value ||
          ticket !== composerRevision ||
          connection !== connectionRevision ||
          projects.currentProjectId
        ) {
          return
        }

        if (
          !project ||
          (project.id !== assistantWorkProject.id &&
            project.id !== 'general-chat') ||
          typeof project.path !== 'string' ||
          !project.path
        ) {
          throw new Error('无法打开小R工作目录，请重试')
        }

        projects.add(project)

        projectId = project.id
      }

      uploaded = submittedAttachments.length
        ? await attachments.prepare(projectId, submittedAttachments)
        : []

      if (
        applicationLocked.value ||
        ticket !== composerRevision ||
        connection !== connectionRevision
      ) {
        return
      }

      if (!threads.current) {
        await composerDrafts.promote(() => createDraftThread(projectId))
      }

      if (
        applicationLocked.value ||
        ticket !== composerRevision ||
        connection !== connectionRevision
      ) {
        return
      }

      const thread = threads.current
      const threadId = thread?.id
      const previousTurn = thread?.turns[thread.turns.length - 1]

      if (threadId && useDefaultDirectory) {
        projects.selectProject(projectId)
      }

      if (
        await threads.send(
          text,
          selectedModel || undefined,
          selectedEffort || undefined,
          uploaded,
          selectedFast,
        )
      ) {
        accepted = true

        submittedThreadId = threadId

        const nextTurn =
          threads.current?.turns[threads.current.turns.length - 1]

        if (
          !imagePrompt &&
          ticket === composerRevision &&
          connection === connectionRevision &&
          threads.current?.id === threadId &&
          nextTurn &&
          nextTurn.id !== previousTurn?.id &&
          ['starting', 'inProgress', 'completed'].includes(nextTurn.status)
        ) {
          const execution = nextTurn.execution || {
            provider: sourceProvider.value,
            model: selectedModel,
            effort: selectedEffort,
            fast: selectedFast,
          }

          adaptLocalQueue(execution, {
            afterLimit:
              previousTurn?.status === 'failed' &&
              isModelLimit(previousTurn.error || ''),
          })
        }

        submittedHistory.value = [...submittedHistory.value, text].slice(-100)

        if (draft.value === submittedDraft) {
          draft.value = ''
        }

        for (const file of submittedAttachments) {
          attachments.remove(file.key)
        }
      }
    } catch (cause) {
      if (ticket === composerRevision) {
        connectionError.value =
          cause instanceof Error ? cause.message : '发送失败，请重试'

        if (useDefaultDirectory && !projectId) {
          notify.error(connectionError.value)
        }
      }
    } finally {
      if (!accepted && connection === connectionRevision) {
        for (const file of uploaded) {
          void transport
            .request('attachment.cancel', { projectId, id: file.id })
            .catch(() => {})
        }
      }

      submitting.value = false
    }

    return submittedThreadId
  }

  /** 上传队列附件并提交，绑定用户操作时的会话与任务。
   * @param entry 待发送内容的完整快照。
   * @param steer 是否追加到当前正在执行的任务。
   */
  async function dispatchQueuedPrompt(entry: QueuedPrompt, steer: boolean) {
    const thread = threads.current
    const expectedTurnId = threads.activeTurnId
    const connection = connectionRevision
    const ticket = composerRevision

    if (
      !thread ||
      applicationLocked.value ||
      (threads.compacting && (steer || !canQueueDuringCompaction(entry))) ||
      entry.context !==
        composerContext(
          preferences.agentContext,
          thread.projectId,
          thread.id,
        ) ||
      (steer && !expectedTurnId)
    ) {
      throw new Error('当前没有可引导的任务，请等待任务启动后重试')
    }

    const currentQueue = threads.promptQueue

    if (!steer && currentQueue?.acceptedIds.includes(entry.id)) {
      return true
    }

    // 已同步队列的纯文字直接按条目 ID 提交，电脑负责防重。
    // 有附件时仍先核对接收状态，避免确认丢失后重新上传。
    if (!steer && (!currentQueue || entry.attachments.length)) {
      const device = await transport.request<{ capabilities: string[] }>(
        'device.status',
      )

      if (!device.capabilities?.includes('promptQueue.enqueue')) {
        throw new Error('请更新并重启电脑代理后再提交后台引导队列')
      }

      const queue = await transport.request<RemotePromptQueue>(
        'promptQueue.read',
        { projectId: thread.projectId, threadId: thread.id, id: entry.id },
      )

      threads.updatePromptQueue(queue)

      if (
        queue.acceptedId === entry.id ||
        queue.acceptedIds.includes(entry.id)
      ) {
        return true
      }
    }
    const uploaded = entry.attachments.length
      ? await attachments.prepare(thread.projectId, entry.attachments)
      : []
    let accepted = false

    try {
      if (
        ticket !== composerRevision ||
        connection !== connectionRevision ||
        applicationLocked.value ||
        (threads.compacting && (steer || !canQueueDuringCompaction(entry))) ||
        threads.current?.id !== thread.id
      ) {
        throw new Error('会话或连接已变化，内容保留在原会话队列中')
      }

      if (steer && threads.activeTurnId !== expectedTurnId) {
        throw new Error('当前任务已变化或结束，引导未发送，请确认后重新发送')
      }

      if (steer) {
        accepted = await threads.steer(entry.text, expectedTurnId, uploaded)
      } else {
        const pending = unifiedWorkspace.value && changedExecution(thread)

        if (pending && !(await persistExecution(thread, pending))) {
          throw new Error(threads.error || '模型选择保存失败，请重试')
        }

        if (
          ticket !== composerRevision ||
          connection !== connectionRevision ||
          threads.current?.id !== thread.id ||
          applicationLocked.value ||
          (threads.compacting && !canQueueDuringCompaction(entry))
        ) {
          throw new Error('会话或连接已变化，内容保留在原会话队列中')
        }
        const execution =
          !entry.provider || entry.provider === preferences.cliProvider
            ? { model: model.value, effort: effort.value, fast: fast.value }
            : entry

        const queue = await transport.request<RemotePromptQueue>(
          'promptQueue.enqueue',
          {
            id: entry.id,
            projectId: thread.projectId,
            threadId: thread.id,
            text: entry.text,
            model: execution.model || undefined,
            ...(entry.provider ? { provider: entry.provider } : {}),
            effort: execution.effort || undefined,
            fast: execution.fast,
            attachmentIds: uploaded.map((file) => file.id),
            ...chatKnowledgeOptions(),
            settings: preferences.settingsForThread(thread.id, thread.agentId),
            ...(preferences.mixedAnswerEnabled && {
              presentationVersion: mixedAnswerVersion,
            }),
            ...(preferences.conciseAnswerEnabled && { conciseAnswer: true }),
          },
        )

        accepted =
          queue.acceptedId === entry.id || queue.acceptedIds.includes(entry.id)

        threads.updatePromptQueue(queue)
      }

      if (!accepted) {
        throw new Error(threads.error || '当前任务已变化，请确认后再次发送')
      }

      return true
    } finally {
      if (!accepted && connection === connectionRevision) {
        for (const file of uploaded) {
          void transport
            .request('attachment.cancel', {
              projectId: thread.projectId,
              id: file.id,
            })
            .catch(() => {})
        }
      }
    }
  }

  /** 将选中的待发送消息交给同项目的新会话。
   * @param id 用户点击的待发送条目标识。
   */
  async function sendPromptInNewThread(id: string) {
    const thread = threads.current
    const remote = threads.promptQueue?.entries.find((item) => item.id === id)
    const local = promptQueue.current.value.find((item) => item.id === id)
    const entry = remote ?? local

    if (
      !thread ||
      !entry ||
      remote?.kind === 'compact' ||
      !connected.value ||
      thread.readOnly ||
      entry.status === 'sending' ||
      newThreadSending.value.has(id) ||
      remoteQueueSending.value ||
      promptQueue.sending.value ||
      threads.opening ||
      threads.sending ||
      attachments.uploading.value ||
      applicationLocked.value
    ) {
      return
    }

    const connection = connectionRevision

    newThreadSending.value.add(id)

    if (local && !remote) {
      promptQueue.reserveForNewThread(local)
    }
    let uploaded: RemoteAttachment[] = []
    let target = ''

    try {
      if (!remote && local?.attachments.length) {
        uploaded = await attachments.prepare(
          thread.projectId,
          local.attachments,
        )
      }

      if (
        connection !== connectionRevision ||
        threads.current?.id !== thread.id ||
        applicationLocked.value
      ) {
        return
      }

      const result = await transport.request<{
        threadId: string
        queue?: RemotePromptQueue
      }>('promptQueue.sendInNewThread', {
        id,
        projectId: thread.projectId,
        threadId: thread.id,
        remote: Boolean(remote),
        text: entry.text,
        provider: entry.provider,
        model: entry.model,
        effort: entry.effort,
        fast: entry.fast,
        attachmentIds: uploaded.map(({ id }) => id),
        ...chatKnowledgeOptions(),
        settings: preferences.settingsForThread(thread.id, thread.agentId),
        ...(preferences.mixedAnswerEnabled && {
          presentationVersion: mixedAnswerVersion,
        }),
        ...(preferences.conciseAnswerEnabled && { conciseAnswer: true }),
      })

      target = result.threadId

      if (connection === connectionRevision) {
        if (result.queue) {
          threads.updatePromptQueue(result.queue)
        }

        if (local) {
          promptQueue.remove(id)
        }
      }
    } catch (cause) {
      if (connection === connectionRevision) {
        notify.error(
          cause instanceof Error ? cause.message : '新会话发送未确认，请重试',
        )
      }
    } finally {
      newThreadSending.value.delete(id)

      if (!target && connection === connectionRevision) {
        for (const file of uploaded) {
          void transport
            .request('attachment.cancel', {
              projectId: thread.projectId,
              id: file.id,
            })
            .catch(() => {})
        }
      }
    }

    if (
      target &&
      connection === connectionRevision &&
      threads.current?.id === thread.id &&
      !threads.opening &&
      !threads.sending &&
      !threads.steering &&
      !promptQueue.sending.value &&
      !remoteQueueSending.value &&
      !applicationLocked.value
    ) {
      await selectThread(thread.projectId, target)
    }
  }

  /** 修改电脑上的队列，不因手机未收到响应而重复提交任务。
   * @param id 电脑队列条目标识。
   * @param action 继续、删除、直接引导、原位编辑或移动。
   * @param text 编辑后的文字。
   * @param expectedText 打开编辑器时的原始文字。
   * @param movement 上移时点击的上一条引导。
   */
  async function updateRemotePrompt(
    id: string,
    action: 'retry' | 'remove' | 'steer' | 'edit' | 'move',
    text?: string,
    expectedText?: string,
    movement?: { targetId: string },
  ) {
    const thread = threads.current
    const connection = connectionRevision
    const expectedTurnId = threads.activeTurnId

    if (
      !thread ||
      !connected.value ||
      thread.readOnly ||
      newThreadSending.value.has(id) ||
      remoteQueueSending.value ||
      applicationLocked.value ||
      threads.opening ||
      threads.sending ||
      threads.steering ||
      (action !== 'remove' && action !== 'move' && threads.compacting) ||
      (action === 'steer' && !expectedTurnId)
    ) {
      return
    }

    remoteQueueSending.value = true

    try {
      if (action === 'steer') {
        return await threads.steerQueued(id, expectedTurnId)
      }

      if (action === 'edit' || action === 'move') {
        const device = await transport.request<{ capabilities: string[] }>(
          'device.status',
        )

        if (!device.capabilities?.includes('promptQueue.' + action)) {
          throw new Error('请更新并重启电脑代理后使用此队列操作')
        }
      }

      if (
        connection !== connectionRevision ||
        threads.current?.id !== thread.id ||
        applicationLocked.value
      ) {
        throw new Error('会话或连接已变化，操作未提交')
      }

      const queue = await transport.request<RemotePromptQueue>(
        'promptQueue.' + action,
        {
          id,
          projectId: thread.projectId,
          threadId: thread.id,
          text,
          expectedText,
          ...movement,
        },
      )

      if (
        connection === connectionRevision &&
        threads.current?.id === thread.id
      ) {
        threads.updatePromptQueue(queue)
      }

      return true
    } catch (cause) {
      const error =
        cause instanceof Error
          ? cause.message
          : '电脑队列操作失败，请刷新后重试'

      if (!isUsageLimitError(error)) {
        notify.error(error)
      }

      return false
    } finally {
      remoteQueueSending.value = false
    }
  }

  /** 按列表顺序向点击时的任务提交引导，遇到失败或会话变化时保留后续条目。 */
  async function steerAllQueuedPrompts() {
    const thread = threads.current
    const turnId = threads.activeTurnId
    const connection = connectionRevision
    const ticket = composerRevision

    if (
      !thread ||
      !turnId ||
      steeringAllPrompts.value ||
      promptQueue.sending.value ||
      remoteQueueSending.value
    ) {
      return false
    }

    const remote = threads.promptQueue?.entries || []
    const remoteIds = new Set([
      ...remote.map((entry) => entry.id),
      ...(threads.promptQueue?.acceptedIds || []),
    ])
    const entries = [
      ...remote.map((entry) => ({ entry, remote: true })),
      ...promptQueue.current.value
        .filter((entry) => !remoteIds.has(entry.id))
        .map((entry) => ({ entry, remote: false })),
    ]
      .filter(
        ({ entry }) =>
          canSteerQueuedPrompt(entry) && !newThreadSending.value.has(entry.id),
      )
      .map(({ entry: { id, text }, remote }) => ({ id, text, remote }))

    if (!entries.length) {
      return false
    }

    steeringAllPrompts.value = true

    try {
      for (const { id, text, remote } of entries) {
        if (
          ticket !== composerRevision ||
          connection !== connectionRevision ||
          threads.current?.id !== thread.id ||
          threads.activeTurnId !== turnId ||
          !supports('turn.steer') ||
          !connected.value ||
          !foreground.value ||
          !applicationVisible.value ||
          !pageVisible() ||
          applicationLocked.value ||
          threads.interrupting ||
          threads.compacting
        ) {
          return false
        }

        const current = remote
          ? threads.promptQueue?.entries.find((entry) => entry.id === id)
          : promptQueue.current.value.find((entry) => entry.id === id)

        if (
          !current ||
          current.text !== text ||
          !canSteerQueuedPrompt(current) ||
          newThreadSending.value.has(id) ||
          (!remote && threads.promptQueue?.acceptedIds.includes(id))
        ) {
          notify.warning('引导队列已变化，请确认剩余内容后继续发送')

          return false
        }

        const sent = remote
          ? await updateRemotePrompt(id, 'steer')
          : await promptQueue.dispatch(id, true)

        if (!sent) {
          return false
        }
      }

      return true
    } finally {
      steeringAllPrompts.value = false
    }
  }

  /** 将顺序调整交给电脑持久化，手机只应用服务端确认的快照。
   * @param id 要移动的引导标识。
   * @param targetId 点击时的相邻引导。
   */
  function moveRemotePrompt(id: string, targetId: string) {
    return updateRemotePrompt(id, 'move', undefined, undefined, {
      targetId,
    })
  }

  /** 取回电脑队列并优先复用本机文件，仅缺少缓存的附件从电脑下载。
   * @param id 待编辑的电脑队列标识。
   */
  async function editRemotePrompt(id: string) {
    const entry = threads.promptQueue?.entries.find((item) => item.id === id)
    const thread = threads.current
    const connection = connectionRevision
    const agentUrl = preferences.agentContext
    const context = thread
      ? composerContext(agentUrl, thread.projectId, thread.id)
      : ''

    if (
      !thread ||
      !entry ||
      entry.kind === 'compact' ||
      entry.status === 'sending' ||
      entry.executionTarget ||
      newThreadSending.value.has(id) ||
      remoteQueueSending.value ||
      !connected.value ||
      thread.readOnly ||
      applicationLocked.value ||
      threads.opening ||
      threads.sending ||
      threads.steering ||
      submitting.value ||
      attachments.uploading.value ||
      attachments.picking.value ||
      promptQueue.sending.value ||
      promptQueue.entries.value.length >= 20
    ) {
      return false
    }

    if (draft.value.trim() || attachments.files.value.length) {
      notify.warning('输入框已有草稿，请先发送或清空后再重新编辑引导')

      return false
    }

    remoteQueueSending.value = true
    let sources: Awaited<ReturnType<typeof restoreRemoteAttachments>> = []
    const cached = remotePromptDrafts.find(context, entry)
    const releaseCache = cached && remotePromptDrafts.protect(cached)
    let useCache = Boolean(cached)

    try {
      for (const file of cached?.attachments || []) {
        const source = file.source

        try {
          if (source.readRange) {
            await source.readRange(0, 1)
          } else if (source.durable?.kind === 'app') {
            await source.read()
          }
        } catch {
          useCache = false
          break
        }
      }

      if (!useCache && entry.attachments.length) {
        sources = await restoreRemoteAttachments(
          thread.projectId,
          entry.attachments,
        )
      }

      if (
        connection !== connectionRevision ||
        threads.current?.id !== thread.id ||
        draft.value.trim() ||
        attachments.files.value.length ||
        applicationLocked.value
      ) {
        throw new Error('会话或草稿已变化，电脑队列未取回')
      }

      const request = {
        projectId: thread.projectId,
        threadId: thread.id,
        id,
        expectedText: entry.text,
      }
      type TakeResult = { entry: RemoteQueuedPrompt; queue: RemotePromptQueue }
      const result = await transport
        .request<TakeResult>('promptQueue.take', request)
        .catch((cause: unknown) => {
          if (
            connection === connectionRevision &&
            threads.current?.id === thread.id &&
            cause instanceof Error &&
            cause.message.startsWith('请求超时')
          ) {
            return transport.request<TakeResult>('promptQueue.take', request)
          }

          throw cause
        })

      // 电脑确认后同步移交文件引用，避免草稿清理把等待取回的图片删掉。
      const taken = remotePromptDrafts.take(context, id)
      const localFiles = useCache ? taken : undefined

      if (!useCache) {
        taken?.forEach((file) => {
          file.removed = true

          file.source.dispose()
        })
      }

      if (
        connection !== connectionRevision ||
        threads.current?.id !== thread.id ||
        draft.value.trim() ||
        attachments.files.value.length ||
        applicationLocked.value
      ) {
        const recoveredId = promptQueue.enqueue({
          context: composerContext(agentUrl, thread.projectId, thread.id),
          text: result.entry.text,
          attachments: localFiles || sources.map(attachmentDraft),
          model: result.entry.model || '',
          effort: result.entry.effort || '',
          fast: result.entry.fast,
          ...(result.entry.provider ? { provider: result.entry.provider } : {}),
        })
        const recovered = promptQueue.entries.value.find(
          (item) => item.id === recoveredId,
        )!

        recovered.status = 'error'

        recovered.error = '已取回电脑队列，请返回原会话重新编辑'

        sources = []

        notify.warning(recovered.error)

        return false
      }

      threads.updatePromptQueue(result.queue)

      if (localFiles) {
        attachments.restore(localFiles)
      } else {
        attachments.add(sources)
      }

      sources = []

      draft.value = result.entry.text

      if (
        !unifiedWorkspace.value &&
        (!result.entry.provider ||
          result.entry.provider === preferences.cliProvider)
      ) {
        model.value = result.entry.model || ''

        effort.value = result.entry.effort || ''

        fast.value = result.entry.fast === true
      }

      return true
    } catch (cause) {
      notify.error(
        cause instanceof Error
          ? new RegExp('暂不支持此操作.*promptQueue\\.take|项目不能为空').test(
              cause.message,
            )
            ? '请更新并重启电脑代理后重新编辑引导'
            : cause.message
          : '引导取回失败，请重试',
      )

      return false
    } finally {
      releaseCache?.()

      sources.forEach((source) => source.dispose())

      remoteQueueSending.value = false
    }
  }

  /** 检查选项操作仍属于当前可操作的会话，防止切换会话后提交旧问题。
   * @param threadId 展示选项时的会话标识。
   */
  function choiceAvailable(threadId: string) {
    return Boolean(
      threads.current?.id === threadId &&
      connected.value &&
      !threads.current.readOnly &&
      !applicationLocked.value &&
      applicationVisible.value &&
      foreground.value &&
      pageVisible() &&
      !connecting.value &&
      !threads.compacting &&
      !threads.opening &&
      !threads.sending &&
      !threads.steering &&
      !threads.interrupting &&
      !remoteQueueSending.value &&
      !promptQueue.sending.value &&
      !restoringConnection.value &&
      !submitting.value,
    )
  }

  const compactionQueued = computed(() =>
    threads.promptQueue?.entries.some((entry) => entry.kind === 'compact'),
  )
  // 统一 Codex 会话的压缩由电脑按原会话路由，不能只看当前选择的接入能力。
  const canQueueCompaction = computed(
    () =>
      supports('promptQueue.compact') ||
      (unifiedWorkspace.value && isCodexProvider(sourceProvider.value)),
  )
  const canCompact = computed(() =>
    Boolean(
      threads.current &&
      choiceAvailable(threads.current.id) &&
      !compactionQueued.value &&
      supports('thread.compact') &&
      (threads.canCompact || (threads.busy && canQueueCompaction.value)),
    ),
  )

  /** 空闲时直接压缩，执行中把压缩交给电脑队列。 */
  async function compactContext() {
    const thread = threads.current

    if (!thread || !canCompact.value) {
      return false
    }

    if (threads.canCompact) {
      return threads.compact()
    }

    const connection = connectionRevision
    const id =
      'compact-' + Date.now() + '-' + Math.random().toString(36).slice(2)

    remoteQueueSending.value = true

    try {
      const request = { id, projectId: thread.projectId, threadId: thread.id }
      const queue = await transport
        .request<RemotePromptQueue>('promptQueue.compact', request)
        .catch((cause: unknown) => {
          if (
            connection === connectionRevision &&
            threads.current?.id === thread.id &&
            cause instanceof Error &&
            cause.message.startsWith('请求超时')
          ) {
            return transport.request<RemotePromptQueue>(
              'promptQueue.compact',
              request,
            )
          }

          throw cause
        })

      if (
        connection !== connectionRevision ||
        threads.current?.id !== thread.id
      ) {
        return false
      }

      threads.updatePromptQueue(queue)

      return queue.acceptedId === id || queue.acceptedIds.includes(id)
    } catch (cause) {
      if (
        connection === connectionRevision &&
        threads.current?.id === thread.id
      ) {
        const problem =
          cause instanceof Error ? cause.message : '压缩上下文入队失败'

        notify.error(
          new RegExp(
            '暂不支持此操作.*promptQueue\\.compact|不支持该引导队列操作|不支持此队列操作',
          ).test(problem)
            ? '请更新并重启电脑代理后，再将压缩上下文加入队列'
            : problem,
        )
      }

      return false
    } finally {
      remoteQueueSending.value = false
    }
  }

  /** 把文本选项加入会话引导队列，保留输入框的草稿和附件。
   * @param text 用户确认加入队列的选项文本。
   * @param threadId 展示选项时的会话标识。
   */
  async function queueChoice(text: string, threadId: string) {
    const thread = threads.current

    if (!thread || !text.trim() || !choiceAvailable(threadId)) {
      return
    }

    try {
      const id = promptQueue.enqueue({
        context: composerContext(
          preferences.agentContext,
          thread.projectId,
          threadId,
        ),
        text: text.trim(),
        attachments: [],
        model: model.value,
        ...(unifiedWorkspace.value
          ? { provider: preferences.cliProvider }
          : {}),
        effort: effort.value,
        fast: fast.value,
      })

      notify.success('选项已加入引导队列')

      await promptQueue.dispatch(id, false)
    } catch (cause) {
      notify.error(
        cause instanceof Error ? cause.message : '选项加入引导队列失败',
      )
    }
  }

  /** 直接发送文本选项；执行中引导当前任务，空闲时发送新消息，保留草稿和附件。
   * @param text 用户点击的选项文本。
   * @param threadId 展示选项时的会话标识。
   */
  async function sendChoice(text: string, threadId: string) {
    if (!text.trim() || !choiceAvailable(threadId)) {
      return
    }

    if (threads.activeTurnId) {
      await threads.steer(text, threads.activeTurnId)
    } else {
      await threads.send(
        text,
        model.value || undefined,
        effort.value || undefined,
        [],
        fast.value,
      )
    }
  }

  const { manageThread, saveThread, exportThread, exportingThreadId } =
    useThreadActions(connected)

  /** 恢复前台时同步会话，补齐后台期间的任务状态。 */
  function handleVisibility() {
    if (foreground.value && pageVisible()) {
      void transport.resume().catch((cause) => {
        connectionError.value =
          cause instanceof Error ? cause.message : '连接恢复失败'
      })
    }
  }

  /** 关闭页面当前显示的错误提示。 */
  function clearErrors() {
    workspaceWarnings.value = {}

    threads.error = ''

    connectionError.value = ''

    cliOfflineError = ''
  }

  /** 连接切换或页面卸载时取消尚未执行的合并同步，旧任务不再占用请求。 */
  function clearSynchronization() {
    clearTimeout(synchronizationTimer)

    cliStatusStale = false

    synchronizationTimer = undefined

    synchronizationQueued = false

    queuedPreserveError = false

    for (const timer of catalogChangeTimers.values()) {
      clearTimeout(timer)
    }

    catalogChangeTimers.clear()
  }

  /** 合并文件监听或项目广播产生的连续变化，每类最多两秒刷新一次。
   * @param kind 需要更新的项目列表或技能目录。
   */
  function scheduleCatalogChange(kind: 'projects' | 'skills') {
    if (catalogChangeTimers.has(kind)) {
      return
    }
    const ticket = connectionRevision
    const agent = preferences.agentContext
    const projectId = projects.currentProjectId
    const timer = setTimeout(() => {
      catalogChangeTimers.delete(kind)

      if (
        ticket !== connectionRevision ||
        !connected.value ||
        (kind === 'skills' &&
          (agent !== preferences.agentContext ||
            projectId !== projects.currentProjectId))
      ) {
        return
      }

      if (kind === 'skills') {
        // 后台只标记旧目录失效，返回后按需读取，避免沿用已变更的技能。
        skillCatalog.invalidate()
      }

      if (
        !foreground.value ||
        !pageVisible() ||
        cliInitializing.value ||
        authentication.visible.value
      ) {
        return
      }

      if (kind === 'projects') {
        void projects.refresh(false)
      } else {
        void skillCatalog.refresh(true)
      }
    }, 2000)

    catalogChangeTimers.set(kind, timer)
  }

  onScopeDispose(clearSynchronization)

  // #ifdef H5
  document.addEventListener('visibilitychange', handleVisibility)

  // #endif
  onMounted(async () => {
    try {
      if (preferences.agentUrl && preferences.agentToken) {
        initialConnectionPending.value = true

        await connect(preferences.agentUrl, preferences.agentToken)
      }
    } finally {
      initialConnectionPending.value = false
    }
  })

  onShow(() => {
    foreground.value = true

    handleVisibility()
  })

  onHide(() => {
    foreground.value = false

    stream.flush()
  })

  onBeforeUnmount(() => {
    clearInterval(readTimer)

    unsubscribe()

    stream.dispose()

    turnTitle.dispose()

    // #ifdef H5
    document.removeEventListener('visibilitychange', handleVisibility)
    // #endif

    transport.disconnect()
  })

  onScopeDispose(() => {
    clearInterval(quotaTimer)

    connectionRevision++

    connectionAttempt++

    clearTimeout(initializationTimer)

    connecting.value = false

    switchingCli.value = false

    executionLoading.value = false

    restoringConnection.value = false

    cliInitializing.value = false
  })

  return {
    relaySecret,
    authentication,
    preferences,
    projects,
    threads,
    usage,
    attachments,
    promptQueue,
    compactContext,
    compactionQueued,
    canQueueCompaction,
    canCompact,
    moveRemotePrompt,
    remoteQueueSending,
    newThreadSending,
    updateRemotePrompt,
    steerAllQueuedPrompts,
    steeringAllPrompts,
    sendPromptInNewThread,
    editRemotePrompt,
    sendChoice,
    queueChoice,
    models,
    model,
    effort,
    fast,
    connected,
    connecting,
    initialConnectionPending,
    connectionError,
    visibleThreadError,
    visibleConnectionError,
    connectionVisible,
    usageAvailable,
    localModel,
    cliRestartAvailable,
    canSwitchCli,
    canSwitchExecution,
    cliDormant,
    unifiedWorkspace,
    executionLoading,
    cliLoading,
    cliCapabilities,
    cliProviders,
    cliRunningProviders,
    runningCliProviders,
    workspaceWarning,
    cliAuthentication,
    cliLogoutProviders: cliCatalog.logoutProviders,
    loggingOutCli,
    logoutCli,
    modelCatalog,
    modelCatalogError,
    modelCatalogLoading,
    refreshModelCatalog,
    selectCatalogModel,
    cliSwitchLabel,
    supports,
    refreshCliActivity,
    refreshCliProvidersAfterRejection,
    switchCli,
    sidebarVisible,
    sidebarLoading,
    draft,
    currentPromptCategory,
    selectPromptCategory,
    knowledgeScopeAvailable,
    currentKnowledgeScope,
    setKnowledgeScope,
    submitting,
    inputHistory,
    skillCatalog,
    projectPicker,
    status: transport.status,
    connect,
    newThread,
    preparePluginThread,
    creatingChat,
    removeProject,
    selectThread,
    fetchDesktopThread,
    fetchingDesktopThreadId,
    send,
    convertLongText,
    editQueuedPrompt,
    selectModel,
    resetModelSettings,
    clearErrors,
    managedThread,
    managementAction,
    managementLoading,
    managementError,
    manageThread,
    exportThread,
    exportingThreadId,
    saveThread,
  }
}
