<script setup lang="ts">
import AppLoadingState from '@/components/AppLoadingState.vue'
import { computed, nextTick, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import type { CliUpdateStatus } from '@coder/protocol/cliUpdates'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import { cliConnectionIcon, type CliProvider } from '@/services/cliProfiles'
import { describeContextUsage } from '@/services/contextUsage'
import { effortLabel } from '@/utils/format'
import type { ApiConnection } from '@coder/protocol/apiConnections'
import type {
  RemoteCliAuthentication,
  RemoteContextUsage,
  RemoteProject,
} from '@/types/protocol'

import CliSwitcher from '../components/connection/CliSwitcher.vue'
import AssistantMark from '../components/assistant/AssistantMark.vue'
import ContextUsageIcon from '../components/composer/ContextUsageIcon.vue'
import { useOmniDockOrder } from './useOmniDockOrder'
import type {
  OmniDockPanel,
  OmniFloatingPanel,
  OmniTemporaryPanel,
} from './useOmniMode'

interface DockProps {
  projects: RemoteProject[]
  projectsLoading: boolean
  projectsError?: string
  assistantName: string
  assistantDirectory: { id: string; avatar: string }
  projectId?: string
  directory: string
  directoryName: string
  inThread: boolean
  projectDisabled: boolean
  projectChanging: boolean
  newDisabled: boolean
  newChatDisabled: boolean
  showNewAssistant: boolean
  newAssistantDisabled: boolean
  toolsDisabled: boolean
  mcpDisabled: boolean
  knowledgeOpen: boolean
  knowledgeScopeEnabled: boolean
  speechDisabled: boolean
  listening: boolean
  connected: boolean
  provider: CliProvider
  modelLoading?: boolean
  accessRequired?: boolean
  cliStates?: CliUpdateStatus[]
  cliChecking?: boolean
  cliError?: string
  accessError?: string
  effort?: string
  effortLevels?: string[]
  fast?: boolean
  dormant: boolean
  providers: CliProvider[]
  connections: ApiConnection[]
  liquidGlass?: boolean
  narrow?: boolean
  authentication: Partial<Record<CliProvider, RemoteCliAuthentication['state']>>
  busyProviders: CliProvider[]
  logoutProviders: CliProvider[]
  loggingOut?: CliProvider | null
  canSwitch: boolean
  canConfigure: boolean
  runningCount: number
  allProgressCompleted: boolean
  hasFailedProgress?: boolean
  progressOpen: boolean
  historyOpen: boolean
  featuresOpen: boolean
  panelPins: Record<OmniFloatingPanel, boolean>
  context: RemoteContextUsage | null
  compacting: boolean
  compactAvailable?: boolean
  canCompact?: boolean
  compactHint?: string
}
const props = withDefaults(defineProps<DockProps>(), {
  projectsError: '',
  effort: '',
  effortLevels: () => [],
  fast: false,
  accessRequired: false,
  cliStates: () => [],
  cliError: '',
  accessError: '',
  compactHint: '',
})
const chatSelected = computed(
  () => !props.inThread && props.projectId === 'general-chat',
)
const emit = defineEmits<{
  new: []
  newChat: []
  newAssistant: []
  project: [id: string]
  reloadProjects: []
  tools: []
  mcp: []
  schedules: []
  knowledge: []
  speech: []
  compact: []
  select: [provider: CliProvider]
  login: [provider: CliProvider]
  logout: [provider: CliProvider]
  refreshActivity: []
  settings: []
  configure: [local: boolean]
  openFloatingPanel: [panel: OmniTemporaryPanel]
  pinFloatingPanel: [panel: OmniFloatingPanel]
  dismissFloatingPanel: []
  installCli: [state: CliUpdateStatus]
  retryCli: []
  manageCli: []
}>()
const panel = defineModel<OmniDockPanel | null>({ required: true })
const progressDescription = computed(() => {
  if (props.runningCount > 0) {
    return props.runningCount + ' 个任务运行中'
  }

  if (props.hasFailedProgress) {
    return '有失败的会话待查看'
  }

  return props.allProgressCompleted ? '有已完成的会话待查看' : undefined
})
const contextDetails = computed(() => describeContextUsage(props.context))
const contextLabel = computed(() =>
  props.compacting
    ? '正在压缩上下文…'
    : contextDetails.value.usedTokens !== null
      ? '上下文用量 · ' + contextDetails.value.summary
      : undefined,
)
const modelEffortIndex = computed(() =>
  props.effortLevels.length > 1 ? props.effortLevels.indexOf(props.effort) : -1,
)
const modelEffortDots = computed(() => {
  if (modelEffortIndex.value < 0) {
    return []
  }

  const last = props.effortLevels.length - 1
  const step = Math.min(26, 110 / last)
  const radius = 38

  return props.effortLevels.map((level, index) => {
    const angle = ((index - last / 2) * step * Math.PI) / 180

    return {
      level,
      style: {
        left: 50 + radius * Math.sin(angle) + '%',
        top: 50 + radius * Math.cos(angle) + '%',
      },
    }
  })
})
const visible = computed({
  get: () => panel.value !== null,
  set: (open) => {
    if (!open) {
      panel.value = null
    }
  },
})

useOutsideDismiss(
  visible,
  '.omni-dock, .omni-directory-actions, .single-screen-details, .omni-history, .omni-progress-panel',
)

const modelsOpen = computed({
  get: () => panel.value === 'models',
  set: (open) => {
    if (!open && panel.value === 'models') {
      panel.value = null
    }
  },
})
const actions = computed(() => [
  {
    id: 'new',
    label: '新对话',
    icon: 'edit',
    disabled: props.newDisabled,
    selected: !props.inThread && !props.knowledgeOpen,
  },
  { id: 'directory', label: '工作目录', icon: 'folder', disabled: false },
  { id: 'tools', label: '工具', icon: 'plugin', disabled: props.toolsDisabled },
  { id: 'mcp', label: 'MCP 连接', icon: 'link', disabled: props.mcpDisabled },
  {
    id: 'knowledge',
    label: '知识库',
    icon: 'knowledge',
    disabled: false,
    pressed: props.knowledgeOpen,
    tooltip: props.knowledgeOpen ? '返回会话' : '打开知识库',
  },
  {
    id: 'models',
    label: '模型与接入',
    icon: cliConnectionIcon(props.provider, props.connections),
    loading: props.modelLoading,
    disabled: false,
  },
  {
    id: 'speech',
    label: '语音',
    icon: 'microphone',
    disabled: props.speechDisabled,
    pressed: props.listening,
  },
  {
    id: 'progress',
    label: '会话进展',
    icon: 'queued',
    disabled: false,
    expanded: props.progressOpen,
    pressed: props.panelPins.progress,
    controls: 'omni-progress-panel',
    tooltip:
      '会话进展' +
      (props.panelPins.progress ? ' · 双击取消固定' : ' · 双击固定'),
  },
  {
    id: 'history',
    label: '历史会话',
    icon: 'clock',
    disabled: false,
    expanded: props.historyOpen,
    pressed: props.panelPins.history,
    controls: 'omni-history-panel',
    tooltip:
      '历史会话' +
      (props.panelPins.history ? ' · 双击取消固定' : ' · 双击固定'),
  },
  { id: 'settings', label: '打开设置', icon: 'settings', disabled: false },
  {
    id: 'task-schedules',
    label: '定时任务',
    icon: 'calendar',
    disabled: false,
  },
  {
    id: 'features',
    label: '功能清单',
    icon: 'file',
    disabled: false,
    expanded: props.featuresOpen,
    controls: 'omni-features-panel',
  },
  {
    id: 'overflow',
    label: '收起的功能',
    icon: 'menu',
    disabled: false,
    controls: 'omni-dock-overflow',
  },
  {
    id: 'more',
    label: '会话设置',
    icon: 'tool-settings',
    disabled: false,
    knowledgeBadge: props.knowledgeScopeEnabled,
  },
])
const dockOrder = useOmniDockOrder(
  actions.value.map(({ id }) => id),
  () => props.narrow ?? false,
)
const { drag, rail, collapse } = dockOrder
const actionsById = computed(
  () => new Map(actions.value.map((action) => [action.id, action])),
)
const visibleActions = computed(() =>
  dockOrder.visibleOrder.value.map((id) => actionsById.value.get(id)!),
)
const collapsedActions = computed(() =>
  dockOrder.collapsedOrder.value.map((id) => actionsById.value.get(id)!),
)
const overflowShowsProgress = computed(() =>
  dockOrder.collapsedOrder.value.includes('progress'),
)
const overflowShowsSessionStatus = computed(() =>
  dockOrder.collapsedOrder.value.includes('more'),
)
const overflowDescription = computed(
  () =>
    [
      overflowShowsProgress.value ? progressDescription.value : undefined,
      overflowShowsSessionStatus.value ? contextLabel.value : undefined,
      overflowShowsSessionStatus.value && modelEffortIndex.value >= 0
        ? effortLabel(props.effort) + '档'
        : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || undefined,
)
const overflowOpen = computed(
  () => panel.value === 'overflow' || panel.value === 'overflow-context',
)
const contextTarget = ref<string>()
const contextOpen = computed(
  () => panel.value === 'dock-context' || panel.value === 'overflow-context',
)
const overflowPosition = usePopoverPosition(
  overflowOpen,
  270,
  'above',
  320,
  'fixed',
  8,
  {
    centered: true,
  },
)
const contextPosition = usePopoverPosition(
  contextOpen,
  162,
  'above',
  168,
  'fixed',
  6,
  {
    centered: true,
  },
)
const collapseOptions = [
  { mode: 'narrow', label: '窄屏收起' },
  { mode: 'fixed', label: '固定收起' },
] as const

watch(dockOrder.collapsedOrder, (ids) => {
  if (
    (overflowOpen.value && !ids.length) ||
    (contextOpen.value &&
      ids.includes(contextTarget.value ?? '') !==
        (panel.value === 'overflow-context'))
  ) {
    panel.value = null
  }
})

watch(dockOrder.visibleOrder, () => {
  if (overflowOpen.value) {
    void overflowPosition.update()
  }
})

// #ifdef H5
/** 等待弹层定位后将焦点移入第一个操作。
 * @param selector 本次打开的弹层。
 * @param position 弹层的定位实例。
 */
async function focusPopup(
  selector: string,
  position: ReturnType<typeof usePopoverPosition>,
) {
  await nextTick()

  await position.update()

  await nextTick()

  document
    .querySelector<HTMLElement>(
      `${selector} [data-omni-keyboard]:not([aria-disabled="true"])`,
    )
    ?.focus({ preventScroll: true })
}
// #endif

let lastTap: { panel: OmniFloatingPanel; at: number } | undefined
// #ifdef H5
let touchPointer = false
// #endif

/** 记录触屏按下，以便识别浏览器未报告双击的连续轻点。
 * @param event 本次指针事件。
 */
function trackPointer(event: PointerEvent) {
  // #ifdef H5
  touchPointer = event.pointerType === 'touch'
  // #endif
}

/** 在底栏按钮或收起的功能上打开操作菜单。
 * @param id 用户选中的按钮。
 * @param fromOverflow 按钮是否位于收起的功能弹层。
 */
function openContext(id: string, fromOverflow = false) {
  if (id === 'overflow') {
    return
  }

  lastTap = undefined

  contextTarget.value = id

  panel.value = fromOverflow ? 'overflow-context' : 'dock-context'

  void contextPosition.update()
}

/** 鼠标右键和键盘菜单键使用同一个入口。
 * @param id 用户选中的按钮。
 * @param fromOverflow 按钮是否位于收起的功能弹层。
 * @param event 触发菜单的事件。
 */
function requestContext(id: string, fromOverflow: boolean, event: Event) {
  if (id === 'overflow') {
    return
  }

  if (event.type === 'keydown') {
    const key = event as KeyboardEvent

    if (key.key !== 'ContextMenu' && !(key.shiftKey && key.key === 'F10')) {
      return
    }
  }

  // #ifdef H5
  if (event.type === 'contextmenu' && !fromOverflow && touchPointer) {
    return
  }
  // #endif

  event.preventDefault()

  openContext(id, fromOverflow)

  // #ifdef H5
  void focusPopup('#omni-dock-context', contextPosition)
  // #endif
}

/** 触屏原地长按打开菜单，滑动排序继续走底栏拖动逻辑。 */
function finishTouch() {
  const index = dockOrder.touchEnd()
  const action = index === undefined ? undefined : visibleActions.value[index]

  if (action) {
    openContext(action.id)
  }
}

/** 选中收起方式，再次选中当前方式时恢复到底栏。
 * @param mode 用户点击的收起方式。
 */
function toggleCollapse(mode: (typeof collapseOptions)[number]['mode']) {
  const id = contextTarget.value

  if (id) {
    panel.value = overflowOpen.value ? 'overflow' : null

    dockOrder.setCollapse(
      id,
      collapse.value.get(id) === mode ? undefined : mode,
    )
  }
}

/** 复用当前会话的压缩入口，提交前收起菜单。 */
function compact() {
  if (
    contextTarget.value !== 'more' ||
    !props.compactAvailable ||
    !props.canCompact ||
    props.compacting
  ) {
    return
  }

  panel.value = null

  emit('compact')
}

/** 打开与工具栏按钮对应的面板，或者调用现有工作区操作。
 * @param action 本次选择的功能。
 * @param event 底栏收到的点击事件。
 * @param fromOverflow 是否从收起的功能弹层打开。
 */
function activate(
  action: (typeof actions.value)[number],
  event: MouseEvent,
  fromOverflow = false,
) {
  if (action.disabled || (!fromOverflow && dockOrder.consumeClick())) {
    return
  }
  const { id } = action

  if (id === 'overflow') {
    const opening = !overflowOpen.value

    panel.value = opening ? 'overflow' : null

    // #ifdef H5
    if (opening && event.detail === 0) {
      void focusPopup('#omni-dock-overflow', overflowPosition)
    }
    // #endif

    return
  }

  if (contextOpen.value || fromOverflow) {
    panel.value = null
  }

  if (id === 'progress' || id === 'history') {
    let detectTaps = true

    // #ifdef H5
    detectTaps = touchPointer && event.detail > 0
    // #endif

    if (detectTaps) {
      const now = Date.now()
      const open = id === 'progress' ? props.progressOpen : props.historyOpen

      if (open && lastTap?.panel === id && now - lastTap.at <= 350) {
        lastTap = undefined

        emit('pinFloatingPanel', id)

        return
      }

      lastTap = { panel: id, at: now }
    }

    emit('openFloatingPanel', id)

    return
  }

  lastTap = undefined

  if (id === 'features') {
    emit('openFloatingPanel', id)

    return
  }

  // #ifndef H5
  emit('dismissFloatingPanel')
  // #endif

  if (id === 'directory' || id === 'models' || id === 'more') {
    panel.value = panel.value === id ? null : id

    return
  }

  panel.value = null

  if (id === 'new') {
    emit('new')
  }

  if (id === 'tools') {
    emit('tools')
  }

  if (id === 'mcp') {
    emit('mcp')
  }

  if (id === 'task-schedules') {
    emit('schedules')
  }

  if (id === 'knowledge') {
    emit('knowledge')
  }

  if (id === 'speech') {
    emit('speech')
  }

  if (id === 'settings') {
    emit('settings')
  }
}

/** 响应浏览器提供的双击事件。
 * @param id 连续点击的工具栏按钮。
 */
function doubleClick(id: string) {
  if (dockOrder.consumeClick()) {
    return
  }

  // #ifdef H5
  if ((id === 'progress' || id === 'history') && !touchPointer) {
    emit('pinFloatingPanel', id)
  }
  // #endif
}

watch(
  () => props.projectId,
  () => {
    if (panel.value === 'directory') {
      panel.value = null
    }
  },
)
</script>

<template>
  <view class="omni-dock">
    <view v-if="panel" class="omni-dock-dismiss" @click="panel = null" />
    <view
      v-if="panel === 'directory'"
      class="omni-menu omni-directory-menu workspace-surface-control"
      role="region"
      aria-label="工作目录"
    >
      <text class="omni-menu-title">工作目录</text>
      <view v-if="inThread" class="omni-directory-current">
        <AppIcon name="folder" :size="16" />
        <view class="omni-directory-current-text">
          <text>{{ directoryName }}</text>
          <text v-if="directory !== directoryName" class="omni-menu-note">
            {{ directory }}
          </text>
        </view>
        <AppIcon name="check" :size="14" />
      </view>
      <AppLoadingState
        v-if="projectsLoading"
        compact
        message="正在加载工作目录…"
      />
      <view v-else-if="projectsError" class="omni-directory-error">
        <text class="omni-menu-note" role="alert">{{ projectsError }}</text>
        <button
          class="omni-menu-row"
          role="button"
          data-omni-keyboard
          tabindex="0"
          hover-class="none"
          @click="emit('reloadProjects')"
        >
          重试
        </button>
      </view>
      <text
        v-if="!projects.length && !projectsLoading && !projectsError"
        class="omni-menu-note"
      >
        暂无可选项目
      </text>
      <view v-if="projects.length" class="omni-directory-list">
        <button
          v-for="project in projects"
          :key="project.id"
          class="omni-menu-row"
          :class="
            !inThread &&
            project.id === projectId &&
            'workspace-surface-control workspace-selection-surface'
          "
          role="button"
          data-omni-keyboard
          :tabindex="projectDisabled || projectChanging ? -1 : 0"
          :aria-disabled="projectDisabled || projectChanging"
          hover-class="none"
          :aria-pressed="!inThread && project.id === projectId"
          :disabled="projectDisabled || projectChanging"
          @click="
            !inThread && project.id === projectId
              ? (panel = null)
              : emit('project', project.id)
          "
        >
          <AssistantMark
            v-if="project.id === assistantDirectory.id"
            class="omni-directory-avatar"
            :avatar="assistantDirectory.avatar"
          />
          <AppIcon v-else name="folder" :size="15" />
          <text class="ellipsis">{{ project.name }}</text>
          <AppIcon
            v-if="!inThread && project.id === projectId"
            name="check"
            :size="13"
          />
        </button>
      </view>
      <button
        class="omni-menu-row omni-directory-chat"
        :class="
          chatSelected &&
          'workspace-surface-control workspace-selection-surface'
        "
        role="button"
        data-omni-keyboard
        :tabindex="newChatDisabled ? -1 : 0"
        :aria-disabled="newChatDisabled"
        :aria-pressed="chatSelected"
        :disabled="newChatDisabled"
        hover-class="none"
        @click="chatSelected ? (panel = null) : emit('newChat')"
      >
        <AppIcon name="edit" :size="15" />
        <text class="ellipsis">新聊天</text>
        <AppIcon v-if="chatSelected" name="check" :size="13" />
      </button>
      <button
        v-if="showNewAssistant"
        class="omni-menu-row omni-directory-new"
        role="button"
        data-omni-keyboard
        :tabindex="newAssistantDisabled ? -1 : 0"
        :aria-disabled="newAssistantDisabled"
        :disabled="newAssistantDisabled"
        hover-class="none"
        @click="emit('newAssistant')"
      >
        <AssistantMark
          class="omni-directory-avatar"
          :avatar="assistantDirectory.avatar"
        />
        <text>{{ assistantName }} 新会话</text>
      </button>
    </view>
    <view
      v-if="panel === 'models'"
      class="omni-menu omni-model-menu workspace-surface"
      role="region"
      aria-label="模型与接入"
    >
      <view class="workspace-surface-layer" aria-hidden="true" />
      <text class="omni-menu-title">模型与接入</text>
      <text v-if="connected && accessRequired" class="omni-menu-note">
        {{
          canConfigure
            ? '登录账号或选择已有模型，也可添加 API / 本地模型。'
            : '登录账号或选择已有模型，即可开始对话。'
        }}
      </text>
      <text v-if="!connected" class="omni-menu-note">连接电脑后可查看接入</text>
      <CliSwitcher
        v-else
        v-model:open="modelsOpen"
        embedded
        :provider="provider"
        :providers="providers"
        :connections="connections"
        :dormant="dormant"
        :authentication="authentication"
        :cli-states="cliStates"
        :cli-checking="cliChecking"
        :cli-error="cliError"
        :access-error="accessError"
        :busy-providers="busyProviders"
        :logout-providers="logoutProviders"
        :logging-out="loggingOut"
        :disabled="!canSwitch"
        :can-configure="canConfigure"
        @select="emit('select', $event)"
        @login="emit('login', $event)"
        @logout="emit('logout', $event)"
        @configure="emit('configure', false)"
        @configure-local="emit('configure', true)"
        @refresh-activity="emit('refreshActivity')"
        @install="emit('installCli', $event)"
        @retry-install="emit('retryCli')"
        @manage-cli="emit('manageCli')"
      />
    </view>
    <view
      v-if="overflowOpen && collapsedActions.length"
      id="omni-dock-overflow"
      class="omni-menu omni-dock-popup workspace-surface"
      :style="overflowPosition.style.value"
      role="region"
      aria-label="收起的功能"
    >
      <view class="workspace-surface-layer" aria-hidden="true" />
      <text class="omni-menu-title">收起的功能</text>
      <view
        v-for="action in collapsedActions"
        :key="action.id"
        class="omni-dock-overflow-row"
      >
        <button
          :id="
            contextTarget === action.id ? contextPosition.anchorId : undefined
          "
          class="omni-menu-row omni-dock-overflow-action"
          :class="{
            'omni-progress-trigger': action.id === 'progress',
            'omni-history-trigger': action.id === 'history',
            'omni-features-trigger': action.id === 'features',
          }"
          role="button"
          data-omni-keyboard
          tabindex="0"
          hover-class="none"
          :aria-disabled="action.disabled"
          :aria-busy="action.loading || undefined"
          :aria-description="
            action.id === 'progress'
              ? progressDescription
              : action.knowledgeBadge
                ? '会话知识库已启用'
                : undefined
          "
          :aria-pressed="action.pressed"
          :aria-expanded="action.expanded"
          @click="activate(action, $event, true)"
          @contextmenu.prevent="requestContext(action.id, true, $event)"
          @keydown="requestContext(action.id, true, $event)"
        >
          <view
            class="omni-dock-action-icon"
            :class="{
              'omni-dock-action-icon--knowledge': action.knowledgeBadge,
            }"
          >
            <AppIcon
              :name="action.loading ? 'loading' : action.icon"
              :class="{ 'omni-model-loading': action.loading }"
              :size="16"
              :svg="action.id === 'models'"
            />
            <view
              v-if="action.knowledgeBadge"
              class="omni-dock-knowledge-icon"
              aria-hidden="true"
            />
          </view>
          <text class="ellipsis">{{ action.label }}</text>
          <text
            v-if="action.id === 'progress' && runningCount"
            class="omni-dock-popup-status"
          >
            {{ runningCount > 99 ? '99+' : runningCount }}
          </text>
          <view
            v-else-if="
              action.id === 'progress' &&
              (hasFailedProgress || allProgressCompleted)
            "
            class="omni-progress-dot"
            :class="{ 'is-failed': hasFailedProgress }"
            aria-hidden="true"
          />
          <ContextUsageIcon
            v-if="action.id === 'more' && contextDetails.percentage !== null"
            :percentage="contextDetails.percentage"
            :compacting="compacting"
          />
          <AppIcon
            v-if="action.id === 'more' && props.fast"
            name="fast"
            :size="14"
          />
          <AppIcon
            v-if="action.controls && action.pressed"
            name="pin"
            :size="11"
          />
        </button>
        <button
          class="omni-dock-overflow-restore"
          role="button"
          data-omni-keyboard
          tabindex="0"
          hover-class="none"
          :aria-label="'恢复到底栏：' + action.label"
          title="恢复到底栏"
          @click="dockOrder.setCollapse(action.id)"
        >
          <AppIcon name="archive-restore" :size="15" />
        </button>
      </view>
    </view>
    <view
      v-if="contextOpen && contextTarget"
      id="omni-dock-context"
      class="omni-menu omni-dock-popup workspace-surface"
      :style="{ ...contextPosition.style.value, zIndex: '51' }"
      role="region"
      :aria-label="actionsById.get(contextTarget)?.label + '按钮菜单'"
    >
      <view class="workspace-surface-layer" aria-hidden="true" />
      <button
        v-if="contextTarget === 'more' && compactAvailable"
        class="omni-menu-row omni-dock-compact"
        role="button"
        data-omni-keyboard
        :tabindex="canCompact && !compacting ? 0 : -1"
        :disabled="!canCompact || compacting"
        :aria-disabled="!canCompact || compacting"
        :aria-busy="compacting || undefined"
        :aria-description="compactHint || undefined"
        :title="compactHint || '压缩可能消耗模型额度'"
        hover-class="none"
        @click="compact"
      >
        <AppIcon name="context-compact" :size="15" />
        <text>{{ compacting ? '正在压缩上下文…' : '压缩上下文' }}</text>
      </button>
      <button
        v-for="option in collapseOptions"
        :key="option.mode"
        class="omni-menu-row"
        :class="
          collapse.get(contextTarget) === option.mode &&
          'workspace-surface-control workspace-selection-surface'
        "
        role="button"
        data-omni-keyboard
        tabindex="0"
        hover-class="none"
        :aria-pressed="collapse.get(contextTarget) === option.mode"
        @click="toggleCollapse(option.mode)"
      >
        <text class="ellipsis">{{ option.label }}</text>
        <AppIcon
          v-if="collapse.get(contextTarget) === option.mode"
          name="check"
          :size="14"
        />
      </button>
    </view>
    <view
      ref="rail"
      class="omni-dock-rail"
      :class="{ 'omni-dock-reordering': drag, 'liquid-glass': liquidGlass }"
      :style="{ '--omni-dock-columns': visibleActions.length }"
      role="group"
      aria-label="小R全能模式功能"
      @touchmove="dockOrder.touchMove"
      @touchend="finishTouch"
      @touchcancel="dockOrder.touchCancel"
    >
      <button
        v-for="(action, index) in visibleActions"
        :id="
          action.id === 'overflow'
            ? overflowPosition.anchorId
            : contextTarget === action.id
              ? contextPosition.anchorId
              : undefined
        "
        :key="action.id"
        class="omni-dock-button"
        role="button"
        data-omni-keyboard
        data-tooltip=""
        tabindex="0"
        :aria-disabled="action.disabled"
        :class="{
          'liquid-glass': liquidGlass,
          'omni-more-trigger': action.id === 'more',
          'omni-overflow-trigger': action.id === 'overflow',
          'omni-dock-selected':
            action.selected ||
            panel === action.id ||
            (action.id === 'overflow' && overflowOpen) ||
            action.pressed ||
            action.expanded,
          'omni-progress-trigger': action.id === 'progress',
          'omni-history-trigger': action.id === 'history',
          'omni-features-trigger': action.id === 'features',
          'omni-dock-dragged': drag?.from === index,
        }"
        :style="dockOrder.buttonOffset(index)"
        :aria-busy="action.loading || undefined"
        hover-class="none"
        :aria-label="
          action.id === 'more'
            ? [
                action.label,
                modelEffortIndex >= 0 && effortLabel(props.effort) + '档',
                props.fast ? '极速模式已开启' : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : action.label
        "
        :aria-description="
          action.id === 'more'
            ? knowledgeScopeEnabled
              ? ['会话知识库已启用', contextLabel].filter(Boolean).join(' · ')
              : contextLabel
            : action.id === 'overflow'
              ? overflowDescription
              : action.id === 'progress' && progressDescription
                ? progressDescription + ' · ' + action.tooltip
                : action.tooltip
        "
        :aria-haspopup="action.id === 'settings' ? 'dialog' : undefined"
        :aria-controls="
          action.id === 'more' && panel === 'more'
            ? 'omni-more-panel'
            : action.expanded || (action.id === 'overflow' && overflowOpen)
              ? action.controls
              : undefined
        "
        :aria-pressed="action.pressed"
        :aria-expanded="
          action.id === 'overflow'
            ? overflowOpen
            : (action.expanded ??
              (['directory', 'models', 'more'].includes(action.id)
                ? panel === action.id
                : undefined))
        "
        @pointerdown="trackPointer"
        @touchstart="dockOrder.touchStart(index, $event)"
        @click="activate(action, $event)"
        @contextmenu.prevent="requestContext(action.id, false, $event)"
        @keydown="requestContext(action.id, false, $event)"
        @dblclick="doubleClick(action.id)"
      >
        <ContextUsageIcon
          v-if="
            contextDetails.percentage !== null &&
            (action.id === 'more' ||
              (action.id === 'overflow' && overflowShowsSessionStatus))
          "
          :percentage="contextDetails.percentage"
          :compacting="compacting"
          arc
        />
        <view
          class="omni-dock-action-icon"
          :class="{
            'omni-dock-action-icon--knowledge': action.knowledgeBadge,
            'omni-dock-action-icon--fast': action.id === 'more' && props.fast,
          }"
        >
          <AppIcon
            :name="action.loading ? 'loading' : action.icon"
            :class="{ 'omni-model-loading': action.loading }"
            :size="18"
            :svg="action.id === 'models'"
          />
          <view
            v-if="action.id === 'more' && props.fast"
            class="fast-icon fast-icon-active omni-dock-fast-icon"
            aria-hidden="true"
          />
          <view
            v-if="action.knowledgeBadge"
            class="omni-dock-knowledge-icon"
            aria-hidden="true"
          />
        </view>
        <view
          v-if="
            modelEffortDots.length &&
            (action.id === 'more' ||
              (action.id === 'overflow' && overflowShowsSessionStatus))
          "
          class="omni-dock-effort-dots"
          aria-hidden="true"
        >
          <view
            v-for="(dot, levelIndex) in modelEffortDots"
            :key="dot.level"
            class="omni-dock-effort-dot"
            :style="dot.style"
            :class="{
              'is-current': levelIndex === modelEffortIndex,
              'is-past': levelIndex < modelEffortIndex,
            }"
          />
        </view>
        <view
          v-if="
            progressDescription &&
            (action.id === 'progress' ||
              (action.id === 'overflow' && overflowShowsProgress))
          "
          class="omni-progress-indicator"
          aria-hidden="true"
        >
          <text
            v-if="runningCount > 0"
            class="omni-progress-count"
            :class="{ 'is-wide': runningCount > 9 }"
          >
            {{ runningCount > 99 ? '99+' : runningCount }}
          </text>
          <view
            v-else
            class="omni-progress-dot"
            :class="{ 'is-failed': hasFailedProgress }"
          />
        </view>
        <AppIcon
          v-if="action.controls && action.pressed"
          class="omni-floating-pin"
          name="pin"
          :size="11"
        />
        <text class="omni-dock-tooltip" aria-hidden="true">{{
          action.tooltip || action.label
        }}</text>
      </button>
    </view>
  </view>
</template>

<style scoped>
.omni-model-loading {
  animation: omni-model-spin 1s linear infinite;
}
@keyframes omni-model-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
