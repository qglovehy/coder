import { mixedAnswerVersion } from '@coder/mixed-answer/source'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  assistantConfirmationLifetimeMs,
  assistantSessionSummaries,
  defaultAssistantName,
  type AssistantModel,
  type AssistantOperation,
  type AssistantSessionSummary,
  type AssistantState,
} from '@coder/protocol/assistant'
import { isApiProvider } from '@coder/protocol/apiConnections'
import { resolveModelSettings } from '@/services/modelSettings'
import {
  taskPickerModels,
  type TaskPickerModel,
} from '@/services/taskModelPicker'
import { usePreferencesStore } from '@/store/preferences'
import { transport } from '@/services/transport'
import { assistantAttachmentScope } from '@coder/protocol/attachments'
import { readAttachmentImage } from '@/services/attachments'
import {
  useAttachments,
  type AttachmentDraft,
} from '@/composables/useAttachments'

export const identifier = () =>
  Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)

const modelAccessError = new RegExp(
  '没有可用的所选模型|无法使用所选模型|请先选择可用的资料处理模型|当前模型已不可用|暂无可用模型',
)

export interface AssistantCompletionNotice {
  session: string
  revision: number
  title: string
  expiresAt: number
}
/** 同步当前电脑的助手状态。
 * @param online 是否已连接支持助手的代理。
 * @param visible 是否正在显示助手。
 */
export function useAssistant(online: () => boolean, visible: () => boolean) {
  const prefs = usePreferencesStore()
  const state = shallowRef<AssistantState>()
  const avatarImage = ref('')
  const historySessions = ref<AssistantSessionSummary[]>([])
  const historyLoaded = ref(false)
  const historyLoading = ref(false)
  const historyError = ref('')
  let loadedSession = ''
  let stateSequence = 0
  let pendingStateSession = ''
  let pendingStateRequest: Promise<void> | undefined
  let stateChangedDuringRead = false
  let stateRefreshTimer: ReturnType<typeof setTimeout> | undefined
  let nextStateReadAt = 0
  let historySequence = 0
  let historyRefreshTimer: ReturnType<typeof setTimeout> | undefined
  const featureContext =
    ref<import('@coder/protocol/assistant').AssistantWorkspace>()
  const displayName = computed(
    () => state.value?.displayName || defaultAssistantName,
  )
  let avatarSequence = 0
  let loadedAvatarId = ''

  watch(
    () => state.value,
    async (current) => {
      if (!current) {
        return
      }

      const avatar = current.avatar

      if (!avatar) {
        loadedAvatarId = ''

        avatarImage.value = ''

        return
      }

      if (avatar.id === loadedAvatarId && avatarImage.value) {
        return
      }

      const sequence = ++avatarSequence

      loadedAvatarId = avatar.id

      avatarImage.value = ''

      try {
        const image = await readAttachmentImage(
          assistantAttachmentScope,
          avatar,
        )

        if (
          sequence === avatarSequence &&
          state.value?.avatar?.id === avatar.id
        ) {
          avatarImage.value = image
        }
      } catch {
        // 头像文件不可用时继续显示默认图标。
      }
    },
    { immediate: true },
  )
  type Option = TaskPickerModel & { defaultFor?: string }
  const models = ref<Option[]>([])
  const pickerModels = computed(() => taskPickerModels(models.value))
  const modelCatalogError = ref('')
  const modelCatalogLoaded = ref(false)
  let refreshCatalogAgain = false
  let catalogSequence = 0
  let nextCatalogAt = 0
  const error = ref('')
  const sessionErrors = ref(new Map<string, string>())
  const sessionError = computed(
    () => sessionErrors.value.get(session.value) || '',
  )
  const saving = ref(false)
  const loading = ref(false)
  const review = ref(false)
  const session = ref(identifier())
  const context = computed(() => state.value?.contexts?.[session.value] ?? null)
  const compacting = computed(
    () => state.value?.compactingSession === session.value,
  )
  const attachments = useAttachments(true)
  const attachmentDrafts = new Map<string, AttachmentDraft[]>()
  const uploading = ref(false)

  watch(
    session,
    (current, previous) => {
      attachmentDrafts.set(previous, attachments.take())

      attachments.restore(attachmentDrafts.get(current) ?? [])

      attachmentDrafts.delete(current)
    },
    { flush: 'sync' },
  )
  const setSessionError = (id: string, value: string) => {
    if (value) {
      sessionErrors.value.set(id, value)
    } else {
      sessionErrors.value.delete(id)
    }
  }
  const knowledgeDrafts = ref(new Set<string>())
  const knowledgeEnabled = computed(
    () =>
      !!state.value?.knowledgeSessions &&
      (state.value.knowledgeSessions.includes(session.value) ||
        knowledgeDrafts.value.has(session.value)),
  )
  /** 已有会话立即保存，新会话跟首条消息一起提交。
   * @param enabled 是否检索本机知识库。
   */
  async function setKnowledgeEnabled(enabled: boolean) {
    if (!state.value?.knowledgeSessions || saving.value || !online()) {
      return
    }
    const id = session.value

    if (state.value.turns.some((turn) => turn.session === id)) {
      await apply({ kind: 'knowledge', session: id, enabled })
    } else if (enabled) {
      knowledgeDrafts.value.add(id)
    } else {
      knowledgeDrafts.value.delete(id)
    }
  }
  const texts = ref(new Map<string, string>())
  const draft = computed({
    get: () => texts.value.get(session.value) ?? '',
    /** 更新当前会话的草稿，清空时移除记录。
     * @param value 当前会话的草稿内容。
     */
    set(value: string) {
      if (value) {
        texts.value.set(session.value, value)
      } else {
        texts.value.delete(session.value)
      }
    },
  })
  const confirmationTime = ref(Date.now())
  let confirmationTimer: ReturnType<typeof setTimeout> | undefined

  /** 更新侧栏的待确认状态，在下一张确认卡片过期时再刷新。 */
  function updateConfirmationTime() {
    clearTimeout(confirmationTimer)

    confirmationTime.value = Date.now()
    let nextExpiry = Infinity

    for (const turn of state.value?.turns ?? []) {
      if (turn.feature?.status !== 'pending' || !turn.completedAt) {
        continue
      }
      const expiry = turn.completedAt + assistantConfirmationLifetimeMs + 1

      if (expiry > confirmationTime.value) {
        nextExpiry = Math.min(nextExpiry, expiry)
      }
    }

    for (const summary of [
      ...(state.value?.activeSessions ?? []),
      ...historySessions.value,
    ]) {
      const expiry = summary.confirmationExpiresAt + 1

      if (expiry > confirmationTime.value) {
        nextExpiry = Math.min(nextExpiry, expiry)
      }
    }

    if (Number.isFinite(nextExpiry)) {
      confirmationTimer = setTimeout(
        updateConfirmationTime,
        nextExpiry - confirmationTime.value,
      )
    }
  }

  watch([state, historySessions, visible], updateConfirmationTime, {
    immediate: true,
  })

  /** 把代理给出的确认期限转换为当前可显示的状态。
   * @param entry 会话摘要。
   */
  function sessionStatus(entry: AssistantSessionSummary) {
    return {
      id: entry.id,
      title: entry.title,
      running: entry.running,
      awaitingConfirmation:
        entry.confirmationExpiresAt >= confirmationTime.value,
      cliWorkspace: entry.cliWorkspace,
      activity: entry.activity,
    }
  }

  const sessions = computed(() => {
    const activeSessions = state.value?.activeSessions
    const entries = new Map(
      historyLoaded.value
        ? historySessions.value.map(
            (entry) =>
              [
                entry.id,
                activeSessions && entry.running
                  ? { ...entry, running: false }
                  : entry,
              ] as const,
          )
        : [],
    )

    for (const entry of activeSessions ?? []) {
      entries.set(entry.id, entry)
    }

    for (const entry of assistantSessionSummaries(
      state.value?.turns || [],
      state.value?.compactingSession,
    )) {
      entries.set(entry.id, {
        ...entries.get(entry.id),
        ...entry,
      })
    }

    return [...entries.values()].map(sessionStatus)
  })
  // 取消后以实时摘要为准，避免旧的历史摘要把待确认条目加回来。
  const progressSessions = computed(
    () => state.value?.activeSessions?.map(sessionStatus) ?? sessions.value,
  )
  const runningSessionId = computed(
    () =>
      (state.value?.activeSessions ?? sessions.value).find(
        (entry) => entry.running,
      )?.id,
  )
  const viewedCompletionRevision = ref<number>()
  const completionNotice = shallowRef<AssistantCompletionNotice>()
  const completedSessionId = computed(() => {
    const completion = state.value?.lastCompletion

    if (
      completion &&
      completion.revision > (viewedCompletionRevision.value ?? 0)
    ) {
      return completion.session
    }

    return undefined
  })
  const owner = ref(0)
  const drafts = new Map<
    string,
    { texts: Map<string, string>; session: string }
  >()
  const identity = computed(() =>
    JSON.stringify([prefs.agentContext, prefs.agentToken]),
  )
  const fallback = computed(() => {
    const provider = prefs.cliProvider
    const prefix = isApiProvider(provider)
      ? provider + ':'
      : 'cli:' + provider + ':'
    const current = models.value.find((m) => m.id === prefix + prefs.modelId)
    const entry =
      current ??
      models.value.find((m) => m.defaultFor === provider) ??
      models.value.find((m) => m.id.startsWith(prefix)) ??
      models.value.find((m) => m.defaultFor === 'codex') ??
      models.value[0]

    const selected = pickerModels.value.find(({ id }) => id === entry?.id)
    const settings =
      selected &&
      resolveModelSettings(
        [selected],
        selected.id,
        current ? prefs.effort : selected.defaultEffort,
        false,
      )

    return { id: settings?.model || '', effort: settings?.effort || '' }
  })
  const pendingModel = ref<AssistantModel>()
  const selectedModel = computed(() => pendingModel.value ?? state.value?.model)
  const active = computed(() =>
    selectedModel.value?.id ? selectedModel.value : fallback.value,
  )
  const modelAccessHint = computed(() => {
    if (!modelCatalogLoaded.value) {
      return ''
    }

    if (!pickerModels.value.length) {
      return '暂无可用模型，请先登录或配置接入'
    }

    return pickerModels.value.some(({ id }) => id === active.value.id)
      ? ''
      : '当前模型已不可用，请重新登录或选择其他模型'
  })
  const label = computed(() =>
    [
      models.value.find((m) => m.id === active.value.id)?.label ||
        (active.value.id ? '模型不可用' : '跟随默认模型'),
      active.value.effort,
      state.value?.model.agentId
        ? prefs.promptCategories.categories.find(
            (item) => item.id === state.value?.model.agentId,
          )?.name || '智能体不可用'
        : '',
    ]
      .filter(Boolean)
      .join(' · '),
  )
  let epoch = 0
  /** 忽略旧连接和旧修订的响应。
   * @param value 新快照。
   * @param seq 连接序号。
   * @param requestedSession 本次读取的会话编号。
   * @param requestSequence 防止迟到响应覆盖较新的会话状态。
   */
  function accept(
    value: AssistantState,
    seq: number,
    requestedSession = session.value,
    requestSequence = stateSequence,
  ) {
    if (
      seq === epoch &&
      requestSequence === stateSequence &&
      (loadedSession !== requestedSession ||
        !state.value ||
        value.revision > state.value.revision)
    ) {
      viewedCompletionRevision.value ??= value.lastCompletion?.revision ?? 0

      const completion = value.lastCompletion

      if (
        state.value &&
        completion &&
        completion.revision > (state.value.lastCompletion?.revision ?? 0)
      ) {
        const title =
          completion.title ??
          sessions.value.find(({ id }) => id === completion.session)?.title

        completionNotice.value = {
          session: completion.session,
          revision: completion.revision,
          title: title?.trim().split('\n', 1)[0] || '小R会话',
          expiresAt: Date.now() + 30000,
        }
      }

      state.value = value

      loadedSession = requestedSession
    }
  }
  /** 只读取当前打开的小R会话。
   * @param target 要显示的小R会话标识。
   * @param replace 已确认写入时替换可能早于该写入的读取。
   */
  function refresh(target = session.value, replace = false) {
    if (!online()) {
      return Promise.resolve()
    }

    if (!replace && pendingStateSession === target && pendingStateRequest) {
      return pendingStateRequest
    }
    const seq = epoch
    const requestSequence = ++stateSequence

    clearTimeout(stateRefreshTimer)

    stateRefreshTimer = undefined

    nextStateReadAt = Date.now() + 200

    pendingStateSession = target

    stateChangedDuringRead = false

    pendingStateRequest = (async () => {
      try {
        const value = await transport.request<AssistantState>(
          'assistant.state',
          { session: target },
        )

        accept(value, seq, target, requestSequence)

        if (
          seq === epoch &&
          error.value === '无法读取助手数据，请重新连接电脑代理'
        ) {
          error.value = ''
        }
      } catch {
        if (seq === epoch && requestSequence === stateSequence) {
          error.value = '无法读取助手数据，请重新连接电脑代理'
        }
      } finally {
        if (seq === epoch && requestSequence === stateSequence) {
          pendingStateSession = ''

          pendingStateRequest = undefined

          if (stateChangedDuringRead && target === session.value) {
            scheduleStateRefresh()
          }
        }
      }
    })()

    return pendingStateRequest
  }

  /** 合并高频进展通知，持续输出时每200毫秒最多补读一次最新状态。 */
  function scheduleStateRefresh() {
    if (stateRefreshTimer || !online()) {
      return
    }
    const delay = Math.max(0, nextStateReadAt - Date.now())

    if (!delay) {
      void refresh(session.value)

      return
    }

    stateRefreshTimer = setTimeout(() => {
      stateRefreshTimer = undefined

      void refresh(session.value)
    }, delay)
  }
  /** 读取小R历史会话摘要，复用空闲预取或展开时已发出的请求。
   * @param force 是否强制刷新已加载的列表。
   */
  async function loadHistory(force = false) {
    if (!online() || historyLoading.value || (historyLoaded.value && !force)) {
      return
    }

    const requestSequence = ++historySequence

    historyLoading.value = true

    historyError.value = ''

    try {
      const summaries =
        await transport.request<AssistantSessionSummary[]>('assistant.history')

      if (!Array.isArray(summaries)) {
        throw new Error('历史会话读取失败')
      }

      if (requestSequence === historySequence) {
        historySessions.value = summaries

        historyLoaded.value = true
      }
    } catch (cause) {
      if (requestSequence === historySequence) {
        historyError.value =
          cause instanceof Error ? cause.message : '历史会话读取失败'
      }
    } finally {
      if (requestSequence === historySequence) {
        historyLoading.value = false
      }
    }
  }
  /** 打开左侧选择的小R会话。
   * @param id 小R会话标识。
   * @param viewCompletion 是否从已完成入口打开。
   */
  function openSession(id: string, viewCompletion = false) {
    const completion = viewCompletion ? state.value?.lastCompletion : undefined
    const seq = epoch

    session.value = id

    return refresh(id).then(() => {
      const opened =
        seq === epoch && session.value === id && loadedSession === id

      if (
        opened &&
        completion?.session === id &&
        (state.value?.revision ?? 0) >= completion.revision
      ) {
        viewedCompletionRevision.value = Math.max(
          viewedCompletionRevision.value ?? 0,
          completion.revision,
        )
      }

      return opened
    })
  }
  /** 关闭指定版本的提示，避免误关后来完成的会话。
   * @param revision 已查看或关闭的提示版本。
   */
  function dismissCompletionNotice(revision: number) {
    if (completionNotice.value?.revision === revision) {
      completionNotice.value = undefined
    }
  }
  /** 获取可用模型和来源。
   * @param invalidate 接入变化时立即更新，当前请求结束后补一次读取。
   */
  async function catalog(invalidate = false) {
    if (!online()) {
      return
    }

    if (invalidate) {
      nextCatalogAt = 0

      catalogSequence++
    }

    if (loading.value) {
      refreshCatalogAgain ||= invalidate

      return
    }

    if (Date.now() < nextCatalogAt) {
      return
    }
    const seq = epoch
    const catalogTicket = catalogSequence

    loading.value = true

    modelCatalogError.value = ''

    try {
      const list = await transport.request<Option[]>('assistant.models')

      if (seq === epoch && catalogTicket === catalogSequence) {
        models.value = list

        modelCatalogLoaded.value = true

        if (!list.length) {
          modelCatalogError.value = '暂无可用模型，请检查模型接入后重试'
        } else {
          nextCatalogAt = Date.now() + 30000
        }
      }
    } catch {
      if (seq === epoch) {
        modelCatalogError.value = '读取模型失败，请重试'
      }
    } finally {
      if (seq === epoch) {
        loading.value = false

        if (refreshCatalogAgain) {
          refreshCatalogAgain = false

          void catalog(true)
        }
      }
    }
  }
  // 立即展示选择。上一次保存进行中时，只保留最后一份合并后的选择。
  /** 合并模型选择并提交最新设置。
   * @param change 本次更新的模型设置。
   */
  function updateModel(change: Partial<AssistantModel>) {
    if (!selectedModel.value || !online()) {
      return
    }

    pendingModel.value = { ...selectedModel.value, ...change }

    flushModel()
  }

  /** 串行保存等待提交的模型选择。 */
  function flushModel() {
    const model = pendingModel.value

    if (!model || saving.value || !state.value) {
      return
    }
    const saved = state.value.model

    if (
      model.id === saved.id &&
      model.effort === saved.effort &&
      model.agentId === saved.agentId
    ) {
      pendingModel.value = undefined

      return
    }

    void apply({ kind: 'model', model })
  }

  /** 按当前修订号提交操作。
   * @param input 经过界面确认的请求内容。
   */
  async function apply(input: AssistantOperation) {
    if (!state.value || saving.value || !online()) {
      return false
    }
    const seq = epoch
    const viewSession = session.value
    const targetSession =
      'session' in input
        ? input.session
        : 'target' in input &&
            (input.kind === 'feature' || input.kind === 'retry')
          ? state.value.turns.find(({ id }) => id === input.target)?.session
          : undefined
    const report = (value: string) => {
      if (targetSession) {
        setSessionError(targetSession, value)
      } else {
        error.value = value
      }
    }

    saving.value = true

    report('')

    try {
      const next = await transport.request<AssistantState>('assistant.apply', {
        ...input,
        viewSession,
        revision: state.value.revision,
        requestId: identifier(),
      })

      if (viewSession === session.value) {
        accept(next, seq, viewSession)

        if (
          input.kind === 'model' &&
          modelAccessError.test(sessionError.value)
        ) {
          setSessionError(viewSession, '')
        }
      } else if (seq === epoch) {
        void refresh(session.value, true)
      }

      if (
        seq === epoch &&
        input.kind === 'model' &&
        input.model === pendingModel.value
      ) {
        pendingModel.value = undefined
      }

      return seq === epoch
    } catch (cause) {
      if (seq === epoch) {
        const detail =
          cause instanceof Error ? cause.message : '请求未完成，请重试'

        report(detail)

        if (modelAccessError.test(detail)) {
          void catalog(true)
        }

        pendingModel.value = undefined

        void refresh()
      }

      return false
    } finally {
      if (seq === epoch) {
        saving.value = false

        flushModel()
      }
    }
  }
  /** 切回尚未发送过消息的草稿，或创建新对话。 */
  function newSession() {
    if (uploading.value || !texts.value.size) {
      session.value = identifier()

      void refresh(session.value)

      return
    }
    const saved = new Set(sessions.value.map((item) => item.id))

    session.value =
      Array.from(texts.value.keys()).find((id) => !saved.has(id)) ??
      identifier()

    void refresh(session.value)
  }
  /** 只在请求确认后清除对应草稿。 */
  async function send() {
    const text = draft.value
    const current = session.value
    const seq = epoch
    const files = [...attachments.files.value]

    if (modelAccessHint.value) {
      setSessionError(current, modelAccessHint.value)

      return
    }

    if (uploading.value || saving.value || (!text.trim() && !files.length)) {
      return
    }

    uploading.value = true
    let uploaded: { id: string }[] = []
    let sent = false

    try {
      if (files.length) {
        if (!state.value?.attachmentsSupported) {
          throw new Error('请更新电脑代理后发送附件')
        }

        uploaded = await attachments.prepare(assistantAttachmentScope, files)
      }

      if (seq !== epoch || current !== session.value) {
        return
      }

      sent = await apply({
        kind: 'send',
        ...(featureContext.value && {
          workspace: {
            ...featureContext.value,
            ...(review.value && { review: true }),
          },
        }),
        text,
        ...(uploaded.length && { attachmentIds: uploaded.map(({ id }) => id) }),
        session: current,
        ...(knowledgeEnabled.value && { knowledgeEnabled: true }),
        fallback: fallback.value,
        ...(prefs.mixedAnswerEnabled && {
          presentationVersion: mixedAnswerVersion,
        }),
      })

      if (sent && seq === epoch) {
        knowledgeDrafts.value.delete(current)

        if (text === texts.value.get(current)) {
          texts.value.delete(current)
        }

        if (current === session.value) {
          files.forEach(({ key }) => attachments.remove(key))
        } else {
          const sentKeys = new Set(files.map(({ key }) => key))

          attachmentDrafts.set(
            current,
            (attachmentDrafts.get(current) ?? []).filter(
              (item) => !sentKeys.has(item.key),
            ),
          )

          files.forEach(({ source }) => source.dispose())
        }
      }
    } catch (cause) {
      if (seq === epoch) {
        setSessionError(
          current,
          cause instanceof Error ? cause.message : '附件发送失败',
        )
      }
    } finally {
      if (!sent && seq === epoch) {
        for (const { id } of uploaded) {
          void transport
            .request('attachment.cancel', {
              projectId: assistantAttachmentScope,
              id,
            })
            .catch(() => {})
        }
      }

      uploading.value = false
    }
  }

  /** 将补充要求发给这次正在思考的请求。 */
  async function steer() {
    const text = draft.value
    const current = session.value
    const target = state.value?.turns.find(
      (turn) => turn.session === current && !turn.reply && !turn.error,
    )

    if (
      target &&
      text.trim() &&
      !attachments.files.value.length &&
      (await apply({
        kind: 'steer',
        session: current,
        target: target.id,
        text,
      })) &&
      texts.value.get(current) === text
    ) {
      texts.value.delete(current)
    }
  }

  /** 释放当前电脑各个会话的附件草稿。 */
  function clearAttachments() {
    attachments.clear()

    for (const files of attachmentDrafts.values()) {
      files.forEach(({ source }) => source.dispose())
    }

    attachmentDrafts.clear()
  }

  watch(
    identity,
    (key, old) => {
      drafts.set(old, { texts: texts.value, session: session.value })

      knowledgeDrafts.value.clear()

      texts.value = drafts.get(key)?.texts ?? new Map()

      session.value = drafts.get(key)?.session || identifier()

      clearAttachments()

      avatarSequence++

      loadedAvatarId = ''

      avatarImage.value = ''

      viewedCompletionRevision.value = undefined

      owner.value++
    },
    { flush: 'sync' },
  )

  watch(
    [online, identity],
    ([connected], _previous, onCleanup) => {
      epoch++

      state.value = undefined

      completionNotice.value = undefined

      loadedSession = ''

      pendingModel.value = undefined

      models.value = []

      modelCatalogError.value = ''

      modelCatalogLoaded.value = false

      refreshCatalogAgain = false

      nextCatalogAt = 0

      loading.value = false

      saving.value = false

      error.value = ''

      sessionErrors.value.clear()

      historySessions.value = []

      historyLoaded.value = false

      historyLoading.value = false

      historyError.value = ''

      stateSequence++

      pendingStateSession = ''

      pendingStateRequest = undefined

      clearTimeout(stateRefreshTimer)

      stateRefreshTimer = undefined

      nextStateReadAt = 0

      clearTimeout(historyRefreshTimer)

      historyRefreshTimer = undefined

      historySequence++

      void refresh(session.value)

      if (connected) {
        const prefetch = () => void loadHistory()

        if (typeof globalThis.requestIdleCallback === 'function') {
          const task = globalThis.requestIdleCallback(prefetch, { timeout: 2000 })

          onCleanup(() => globalThis.cancelIdleCallback(task))
        } else {
          const timer = setTimeout(prefetch, 1000)

          onCleanup(() => clearTimeout(timer))
        }
      }
    },
    { immediate: true, flush: 'sync' },
  )

  watch(
    [online, identity, visible],
    () => {
      if (visible()) {
        void catalog()

        if (!state.value || loadedSession !== session.value || error.value) {
          void refresh(session.value)
        }
      }
    },
    { immediate: true },
  )
  const unsubscribe = transport.subscribe((event) => {
    if (event.action === 'assistant.changed') {
      if (pendingStateRequest && pendingStateSession === session.value) {
        stateChangedDuringRead = true
      } else {
        scheduleStateRefresh()
      }

      if (historyLoaded.value) {
        clearTimeout(historyRefreshTimer)

        historyRefreshTimer = setTimeout(() => {
          historyRefreshTimer = undefined

          void loadHistory(true)
        }, 300)
      }
    }

    if (event.action === 'transport.resumed') {
      scheduleStateRefresh()
    }

    // 接入编辑已由 api.connections.changed 刷新，CLI 启动完成需要单独补读。
    const change = event.payload as {
      updatedProvider?: string
      removedProvider?: string
    } | null

    if (
      event.action === 'auth.changed' ||
      event.action === 'api.connections.changed' ||
      event.action === 'cli.catalogChanged' ||
      (event.action === 'device.online' &&
        !change?.updatedProvider &&
        !change?.removedProvider)
    ) {
      if (visible() || loading.value) {
        void catalog(true)
      } else {
        nextCatalogAt = 0
      }
    }
  })

  onBeforeUnmount(() => {
    epoch++

    historySequence++

    clearTimeout(confirmationTimer)

    clearTimeout(historyRefreshTimer)

    clearTimeout(stateRefreshTimer)

    unsubscribe()

    clearAttachments()
  })

  return {
    review,
    toggleReview: () => {
      review.value = !review.value
    },
    featureContext,
    state,
    context,
    compacting,
    avatarImage,
    displayName,
    owner,
    active,
    selectedModel,
    modelSaving: computed(() => !!pendingModel.value),
    updateModel,
    fallback,
    error,
    sessionError,
    setSessionError,
    models,
    pickerModels,
    modelCatalogError,
    modelAccessHint,
    loading,
    saving,
    draft,
    knowledgeEnabled,
    setKnowledgeEnabled,
    session,
    sessions,
    progressSessions,
    runningSessionId,
    completedSessionId,
    completionNotice,
    dismissCompletionNotice,
    historyLoaded,
    historyLoading,
    historyError,
    loadHistory,
    openSession,
    newSession,
    label,
    apply,
    catalog,
    send,
    steer,
    attachments,
    uploading,
    refresh,
  }
}
export type AssistantClient = ReturnType<typeof useAssistant>
