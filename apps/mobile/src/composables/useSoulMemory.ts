import { onBeforeUnmount, ref, watch } from 'vue'
import type {
  SoulMemoryActivity,
  SoulAgentSettings,
  SoulProgress,
  RemoteTurn,
} from '@coder/protocol/remote'
import { transport } from '@/services/transport'

/** 管理当前智能体的记忆进度预览和右下角提示。
 * @param source 当前设备、项目、会话和智能体的响应式来源。
 */
export function useSoulMemory(source: {
  connected: () => boolean
  device: () => string
  project: () => string | undefined
  thread: () => string | undefined
  agent: () => string | undefined
}) {
  const enabled = ref<boolean>()
  let showSaveNotice = false
  const progress = ref<SoulProgress | null>(null)
  const noticeVisible = ref(false)
  const notice = ref<{
    text: string
    working: boolean
    error?: boolean
  } | null>(null)
  let settingsRevision = 0
  let recallRevision = 0
  let noticeRevision = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let noticedAt = 0
  let saving: { turnId: string; ticket: number } | undefined

  /** 收起提示并使待处理的提示动画失效。 */
  function dismiss() {
    noticeRevision++

    clearTimeout(timer)

    saving = undefined

    noticeVisible.value = false
  }

  /** 显示当前操作状态，短操作也留出可感知的动画时间。
   * @param text 提示的正文。
   */
  function working(text: string) {
    dismiss()

    noticedAt = Date.now()

    notice.value = { text, working: true }

    noticeVisible.value = true

    return noticeRevision
  }

  /** 在最短显示时间后更新结果或自动关闭。
   * @param ticket 当前提示编号。
   * @param result 可选的结果文案。
   */
  function settle(ticket: number, result: typeof notice.value = null) {
    if (ticket !== noticeRevision || !noticeVisible.value) {
      return
    }

    timer = setTimeout(
      () => {
        if (result) {
          notice.value = result

          timer = setTimeout(dismiss, result.error ? 3600 : 1600)
        } else {
          dismiss()
        }
      },
      Math.max(0, 550 - (Date.now() - noticedAt)),
    )
  }

  /** 读取当前智能体的预览，丢弃设备或智能体切换前的响应。
   * @param label 获取或刷新记忆的可选提示。
   */
  async function recall(label?: string) {
    const revision = ++recallRevision
    const projectId = source.project()
    const agentId = source.agent()

    if (!enabled.value || !source.connected() || !projectId || !agentId) {
      return
    }
    const ticket = label ? working(label) : undefined

    try {
      const result = await transport.request<SoulProgress | null>(
        'soul.progress',
        {
          projectId,
          settings: { agentId },
        },
      )

      if (revision === recallRevision) {
        progress.value = result
      }
    } catch {
      if (ticket !== undefined) {
        settle(ticket, { text: '记忆获取失败', working: false, error: true })
      }

      return
    }

    if (ticket !== undefined) {
      settle(ticket)
    }
  }

  /** 应用当前智能体的设置。
   * @param settings 当前智能体的设置。
   */
  function applySettings(settings?: SoulAgentSettings) {
    enabled.value = settings?.enabled

    showSaveNotice = settings?.showSaveNotice === true

    if ((!enabled.value || !showSaveNotice) && saving) {
      dismiss()
    }
  }

  /** 读取当前智能体设置，忽略切换前或广播之前的响应。 */
  async function refreshSettings() {
    const revision = ++settingsRevision
    const agentId = source.agent()
    const device = source.device()

    if (!source.connected() || !agentId) {
      return
    }

    try {
      const settings = await transport.request<SoulAgentSettings>(
        'soul.agentSettings',
        { agentId },
      )

      if (
        revision === settingsRevision &&
        source.connected() &&
        source.device() === device &&
        source.agent() === agentId
      ) {
        applySettings(settings)
      }
    } catch {
      // 记忆设置暂时不可用时仍可继续聊天。
    }
  }

  watch(
    [source.connected, source.device, source.agent],
    () => {
      applySettings()

      void refreshSettings()
    },
    { immediate: true },
  )

  watch(
    [
      enabled,
      source.connected,
      source.device,
      source.project,
      source.thread,
      source.agent,
    ],
    () => {
      dismiss()

      progress.value = null

      void recall('正在获取记忆')
    },
    { immediate: true },
  )

  const unsubscribe = transport.subscribe((message) => {
    if (message.type !== 'event' || !source.connected()) {
      return
    }

    if (message.action === 'soul.statusChanged') {
      void refreshSettings()

      return
    }

    if (message.action === 'soul.agentSettingsChanged') {
      const update = message.payload as {
        agentId?: string
        settings?: SoulAgentSettings
        refresh?: boolean
      }

      if (!update?.agentId || update.agentId !== source.agent()) {
        return
      }
      const previous = enabled.value

      if (update.settings) {
        settingsRevision++

        applySettings(update.settings)
      }

      if (update.refresh && enabled.value === previous) {
        void recall('正在刷新记忆')
      }

      return
    }

    if (message.action === 'turn.completed' && enabled.value) {
      const completed = message.payload as {
        threadId?: string
        turn?: RemoteTurn
      }

      if (
        completed?.threadId === source.thread() &&
        completed?.turn?.soul?.agentId === source.agent()
      ) {
        void recall()
      }

      return
    }

    if (
      message.action !== 'soul.activity' ||
      !enabled.value ||
      !showSaveNotice
    ) {
      return
    }
    const activity = message.payload as SoulMemoryActivity

    if (
      !activity ||
      activity.threadId !== source.thread() ||
      activity.agentId !== source.agent()
    ) {
      return
    }

    if (activity.state === 'saving') {
      saving = { turnId: activity.turnId, ticket: working('正在保存记忆') }
    } else if (activity.state === 'saved' || activity.state === 'saveFailed') {
      if (saving?.turnId === activity.turnId) {
        settle(saving.ticket, {
          text: activity.state === 'saved' ? '记忆已保存' : '记忆保存失败',
          working: false,
          error: activity.state === 'saveFailed',
        })
      }

      if (activity.state === 'saved') {
        void recall()
      }
    }
  })

  onBeforeUnmount(() => {
    unsubscribe()

    settingsRevision++

    recallRevision++

    dismiss()
  })

  return {
    progress,
    notice,
    noticeVisible,
    dismiss,
  }
}
