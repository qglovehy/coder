<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import { computed, ref, watch } from 'vue'
import { useProjectDrag } from '@/composables/useProjectDrag'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import type { RemoteProject, RemoteConversation } from '@/types/protocol'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import type { ProjectGroup } from '@/store/project'
import AppIcon from '@/components/AppIcon.vue'
import AssistantMark from '../assistant/AssistantMark.vue'
import {
  assistantWorkspaceLabel,
  defaultAssistantName,
} from '@coder/protocol/assistant'
import MotionPresence from '@/components/MotionPresence.vue'
import RefreshButton from '@/components/RefreshButton.vue'

interface AssistantSidebarSession {
  id: string
  title: string
  running?: boolean
  awaitingConfirmation?: boolean
}

const props = defineProps<{
  groups: ProjectGroup[]
  assistantSessions?: AssistantSidebarSession[]
  assistantRunningSessionId?: string
  assistantCompletedSessionId?: string
  assistantWorkspace?: ProjectGroup
  assistantName?: string
  assistantAvatar?: string
  assistantSession?: string
  assistantActive?: boolean
  assistantHistoryLoading?: boolean
  assistantHistoryError?: string
  compact?: boolean
  currentThreadId: string
  currentProjectId: string
  connected: boolean
  loading?: boolean
  loginRequired?: boolean
  busy: boolean
  refreshing: boolean
  manuallyRefreshing: boolean
  reordering: boolean
  managing?: boolean
  desktopHistoryAvailable?: boolean
  fetchingDesktopThreadId?: string
  exportingThreadId?: string
  status: string
  error: string
  archives?: {
    supported: boolean
    threads: RemoteConversation[]
    nextCursor: string | null
    loading: boolean
    error: string
    collapsed: boolean
  }
}>()
const emit = defineEmits<{
  create: [projectId?: string]
  select: [projectId: string, threadId: string, archived?: boolean]
  selectAssistant: [id?: string, viewCompletion?: boolean]
  loadAssistantHistory: []
  loadArchives: [append?: boolean]
  toggleArchives: []
  toggle: [projectId: string]
  load: [projectId: string, append: boolean]
  connection: []
  close: []
  collapse: []
  manageProject: [project: RemoteProject]
  removeProject: [project: RemoteProject]
  reorder: [source: string, target: string]
  refresh: []
  manage: [thread: RemoteConversation, action: 'rename' | 'archive']
  fetchDesktop: [thread: RemoteConversation]
  exportThread: [thread: RemoteConversation, attachments: boolean]
}>()
const menuThreadId = ref('')
const menuProjectId = ref('')
const menuProject = computed(() =>
  props.groups.find((group) => group.id === menuProjectId.value),
)
const menuThread = computed(() =>
  props.groups
    .flatMap((group) => group.threads)
    .find((thread) => thread.id === menuThreadId.value),
)
const projectMenuVisible = computed(() => !!menuProject.value)
const threadMenuVisible = computed(() => !!menuThread.value)
const menuVisible = computed({
  get: () => projectMenuVisible.value || threadMenuVisible.value,
  set: (visible: boolean) => {
    if (!visible) {
      dismissMenus()
    }
  },
})
const projectPosition = usePopoverPosition(
  projectMenuVisible,
  180,
  'right',
  214,
)
const threadPosition = usePopoverPosition(threadMenuVisible, 200, 'right', 214)

useOutsideDismiss(
  menuVisible,
  '.sidebar-action-menu, .project-more, .thread-more',
)

watch(
  () => [
    props.connected,
    props.busy,
    props.refreshing,
    props.reordering,
    props.managing,
  ],
  dismissMenus,
)
const projectSelection = ref('')
const creationProjectId = computed(
  () =>
    projectSelection.value ||
    (props.currentProjectId === props.assistantWorkspace?.id
      ? ''
      : props.currentProjectId),
)
const creationProjectName = computed(
  () =>
    props.groups.find((group) => group.id === creationProjectId.value)?.name,
)
const threadPreviewCount = 5
const expandedThreadLists = ref(new Set<string>())
const assistantCollapsed = ref(true)
const assistantExpanded = ref(false)
const assistantAwaitingConfirmation = computed(() =>
  props.assistantSessions?.some((item) => item.awaitingConfirmation),
)
const assistantAwaitingConfirmationSessionId = computed(
  () => props.assistantSessions?.find((item) => item.awaitingConfirmation)?.id,
)
const assistantEntrySessionId = computed(
  () =>
    assistantAwaitingConfirmationSessionId.value ||
    props.assistantRunningSessionId ||
    props.assistantCompletedSessionId,
)
const assistantEntryShowsCompletion = computed(
  () =>
    !assistantAwaitingConfirmationSessionId.value &&
    !props.assistantRunningSessionId &&
    Boolean(props.assistantCompletedSessionId),
)
const visibleSessions = computed(() => {
  const sessions = props.assistantSessions ?? []

  if (assistantExpanded.value) {
    return sessions
  }

  return sessions.filter(
    (item, index) => index < 5 || item.running || item.awaitingConfirmation,
  )
})
const projectScroll = ref<InstanceType<typeof AppScrollView> | null>(null)
const drag = useProjectDrag(
  () =>
    !props.connected ||
    props.reordering ||
    props.refreshing ||
    Boolean(props.managing),
  (source, target) => emit('reorder', source, target),
  (top) => void projectScroll.value?.scrollTo(top),
)

watch(drag.dragging, (id) => {
  if (id) {
    dismissMenus()
  }
})

watch(
  () => props.groups.map((group) => group.id).join('\n'),
  () => {
    drag.cancel()

    if (!props.groups.some((group) => group.id === projectSelection.value)) {
      projectSelection.value = ''
    }
  },
)

watch([() => props.currentProjectId, () => props.currentThreadId], () => {
  projectSelection.value = ''
})
const sortableGroups = computed(() =>
  props.groups.filter((group) => group.id !== 'general-chat'),
)
const dropAfter = computed(() => {
  const source = sortableGroups.value.findIndex(
    (group) => group.id === drag.dragging.value,
  )
  const target = sortableGroups.value.findIndex(
    (group) => group.id === drag.target.value,
  )

  return source >= 0 && target > source
})
const filteredGroups = computed(() => {
  return [
    ...sortableGroups.value,
    ...props.groups.filter((group) => group.id === 'general-chat'),
  ]
})
const runningProjects = computed(
  () =>
    new Set(
      props.groups
        .filter((group) => group.threads.some((thread) => thread.running))
        .map((group) => group.id),
    ),
)

/** 将菜单名称中的换行和连续空白合并，避免原生 text 将标题撑成多行。
 * @param name 项目的原始名称。
 */
function sidebarTitle(name: string) {
  return name.replace(new RegExp('\\s+', 'g'), ' ').trim()
}

/** 展开小R历史并按需读取会话列表。 */
function toggleAssistantHistory() {
  assistantCollapsed.value = !assistantCollapsed.value

  if (!assistantCollapsed.value) {
    emit('loadAssistantHistory')
  }
}

/** 切换项目，重新展开时恢复前五条会话；拖动后的合成点击不改变状态。
 * @param group 被点击的项目分组。
 */
function toggleProject(group: ProjectGroup) {
  if (!drag.consumeClick()) {
    projectSelection.value = group.id

    toggleGroup(group)
  }
}

/** 切换分组，重新打开时只显示前五条会话。
 * @param group 被点击的分组。
 */
function toggleGroup(group: ProjectGroup) {
  if (group.collapsed) {
    expandedThreadLists.value.delete(group.id)
  }

  emit('toggle', group.id)
}

/** 将项目移到列表顶部或相邻位置，复用现有持久化排序。
 * @param projectId 要移动的项目标识。
 * @param direction 顶部、上移或下移。
 */
function moveProject(projectId: string, direction: 'top' | 'up' | 'down') {
  const groups = sortableGroups.value
  const index = groups.findIndex((group) => group.id === projectId)
  const destination =
    direction === 'top' ? 0 : index + (direction === 'up' ? -1 : 1)
  const target = groups[destination]

  if (
    index < 0 ||
    !target ||
    target.id === projectId ||
    !props.connected ||
    props.managing ||
    props.reordering ||
    props.refreshing
  ) {
    return
  }

  dismissMenus()

  emit('reorder', projectId, target.id)
}

/** 读取分组当前应显示的会话。
 * @param group 包含会话的分组。
 */
function visibleThreads(group: ProjectGroup) {
  return expandedThreadLists.value.has(group.id)
    ? group.threads
    : group.threads.slice(0, threadPreviewCount)
}

/** 判断分组是否需要显示会话列表的展开或收起按钮。
 * @param group 包含会话和分页状态的分组。
 */
function canToggleThreadList(group: ProjectGroup) {
  return (
    group.threads.length > threadPreviewCount ||
    group.nextCursor ||
    expandedThreadLists.value.has(group.id)
  )
}

/** 切换项目会话列表长度，未加载更多会话时按需读取下一页。
 * @param group 需要展开或收起的项目分组。
 */
function toggleThreadList(group: ProjectGroup) {
  if (expandedThreadLists.value.has(group.id)) {
    expandedThreadLists.value.delete(group.id)
  } else {
    expandedThreadLists.value.add(group.id)

    if (
      group.threads.length <= threadPreviewCount &&
      group.nextCursor &&
      !group.loading
    ) {
      emit('load', group.id, true)
    }
  }
}

/** 打开项目管理弹窗并收起操作菜单。
 * @param project 要管理的电脑项目。
 */
function manageProject(project: RemoteProject) {
  menuProjectId.value = ''

  emit('manageProject', project)
}

/** 收起菜单并请求移除项目，确认和持久化由项目管理逻辑处理。
 * @param project 用户选择的电脑项目。
 */
function removeProject(project: RemoteProject) {
  menuProjectId.value = ''

  emit('removeProject', project)
}

/** 收起侧栏中的项目与会话操作菜单。 */
function dismissMenus() {
  menuProjectId.value = ''

  menuThreadId.value = ''
}

defineExpose({ menuVisible, dismissMenus })

/** 同时只打开一个菜单，切换目标时重新测量右侧位置。
 * @param kind 项目或会话菜单。
 * @param id 当前行标识。
 */
function toggleMenu(kind: 'project' | 'thread', id: string) {
  const wasVisible =
    kind === 'project' ? projectMenuVisible.value : threadMenuVisible.value
  const previous = kind === 'project' ? menuProjectId.value : menuThreadId.value

  dismissMenus()

  if (id !== previous) {
    if (kind === 'project') {
      menuProjectId.value = id
    } else {
      menuThreadId.value = id
    }

    if (wasVisible) {
      void (kind === 'project' ? projectPosition : threadPosition).update()
    }
  }
}

/** 先关闭菜单再发出重命名或归档操作。
 * @param thread 当前会话。
 * @param action 会话操作。
 */
function manageThread(
  thread: RemoteConversation,
  action: 'rename' | 'archive',
) {
  dismissMenus()

  emit('manage', thread, action)
}

/** 导出选中会话，不切换当前聊天。
 * @param thread 导出目标。
 * @param attachments 是否打包附件。
 */
function exportThread(thread: RemoteConversation, attachments = false) {
  if (!props.connected || props.exportingThreadId) {
    return
  }

  dismissMenus()

  emit('exportThread', thread, attachments)
}

/** 滚动后收起固定菜单，避免菜单与原行错位。
 * @param event 项目列表滚动事件。
 */
function onProjectScroll(event: { detail: { scrollTop: number } }) {
  dismissMenus()

  drag.onScroll(event)
}

/** 进入独立聊天时释放侧栏中选择的新会话目标。 */
function createChat() {
  projectSelection.value = ''

  emit('create')
}

/** 打开历史会话时释放显式项目选择，由已打开的会话确定后续新会话归属。
 * @param projectId 会话所属项目。
 * @param threadId 要打开的会话标识。
 * @param archived 是否只读打开归档会话。
 */
function selectThread(projectId: string, threadId: string, archived?: boolean) {
  dismissMenus()

  projectSelection.value = ''

  if (archived) {
    emit('select', projectId, threadId, true)

    return
  }

  emit('select', projectId, threadId)
}

/** 在刚选择的项目或当前会话项目中新建，无项目或操作未就绪时不创建。 */
function createProjectThread() {
  if (
    !creationProjectId.value ||
    !props.connected ||
    props.busy ||
    props.loading
  ) {
    return
  }

  emit('create', creationProjectId.value)
}

/** 请求手动覆盖桌面历史，拦截运行中的会话或重复点击。
 * @param thread 要获取桌面历史的会话。
 */
function fetchDesktop(thread: RemoteConversation) {
  if (
    !props.desktopHistoryAvailable ||
    !thread.desktopAvailable ||
    !props.connected ||
    props.busy ||
    props.managing ||
    props.refreshing ||
    props.fetchingDesktopThreadId ||
    thread.running
  ) {
    return
  }

  emit('fetchDesktop', thread)
}
</script>

<template>
  <view class="sidebar" :aria-busy="loading" @click="dismissMenus">
    <view class="sidebar-heading">
      <view class="brand">
        <slot name="brand">
          <text>CodeR</text>
        </slot>
      </view>

      <button
        v-if="compact"
        hover-class="none"
        class="icon-button mobile-close"
        aria-label="关闭项目侧栏"
        @click.stop="emit('close')"
      >
        <AppIcon name="close" :size="18" />
      </button>

      <button
        v-else
        hover-class="none"
        class="icon-button desktop-collapse"
        aria-label="收起项目侧栏"
        @click.stop="emit('collapse')"
      >
        <AppIcon name="sidebar" :size="18" />
      </button>

      <RefreshButton
        :loading="manuallyRefreshing"
        :disabled="!connected || busy || refreshing || loading"
        label="刷新项目会话"
        @refresh="emit('refresh')"
      />
    </view>

    <view class="new-conversation-actions">
      <button
        hover-class="none"
        class="new-chat"
        :disabled="!connected || busy || loading"
        @click="createChat"
      >
        <AppIcon name="edit" :size="17" />

        <text>新聊天</text>
      </button>

      <button
        hover-class="none"
        class="new-chat new-session"
        aria-label="新会话"
        :data-tooltip="
          creationProjectName
            ? '在「' + creationProjectName + '」中新建会话'
            : creationProjectId
              ? '在当前项目中新建会话'
              : '先选择项目'
        "
        :disabled="!creationProjectId || !connected || busy || loading"
        @click="createProjectThread"
      >
        <AppIcon name="folder" :size="17" />

        <text>新会话</text>
      </button>

      <slot name="conversation-actions" />
    </view>

    <button
      v-if="assistantSessions !== undefined"
      class="assistant-entry text-button"
      hover-class="none"
      :aria-pressed="Boolean(assistantActive)"
      :data-tooltip="
        assistantAwaitingConfirmationSessionId
          ? '打开待确认的历史会话'
          : assistantRunningSessionId
            ? '打开最近的运行中会话'
            : assistantEntryShowsCompletion
              ? '查看刚完成的任务'
              : '与' + (assistantName || defaultAssistantName) + '开始新对话'
      "
      @click="
        emit(
          'selectAssistant',
          assistantEntrySessionId,
          assistantEntryShowsCompletion,
        )
      "
    >
      <AssistantMark class="assistant-entry-mark" :avatar="assistantAvatar" />
      <text class="assistant-entry-name ellipsis">{{
        assistantName || defaultAssistantName
      }}</text>
      <view
        v-if="assistantRunningSessionId"
        class="thread-running"
        role="status"
        aria-label="运行中"
      >
        <view class="sidebar-running-indicator" aria-hidden="true" />
        <text aria-hidden="true">运行中</text>
      </view>
      <view
        v-else-if="assistantEntryShowsCompletion"
        class="assistant-entry-completed"
        role="status"
      >
        <AppIcon name="check" :size="12" aria-hidden="true" />
        <text>已完成</text>
      </view>
      <view v-if="assistantAwaitingConfirmation" class="assistant-entry-count">
        <text>待确认</text>
      </view>
      <AppIcon
        class="assistant-entry-action"
        :name="assistantEntrySessionId ? 'chevron' : 'plus'"
        :size="15"
      />
    </button>
    <slot name="feature" />

    <button
      v-if="!$slots.feature && error && !loading"
      hover-class="none"
      class="project-error error-text"
      @click="emit('refresh')"
    >
      {{ error }} · 点击重试
    </button>

    <view
      v-if="!$slots.feature && loading"
      class="sidebar-loading"
      role="status"
      aria-live="polite"
    >
      <view class="loading-orbit" aria-hidden="true" />

      <text>正在加载项目…</text>
    </view>

    <AppScrollView
      v-show="!$slots.feature && !loading"
      ref="projectScroll"
      class="project-scroll"
      :class="{ 'project-drag-active': drag.dragging.value }"
      scroll-y
      @scroll="onProjectScroll"
      @touchmove="drag.move"
      @touchend="drag.drop"
      @touchcancel="drag.cancel"
    >
      <view class="project-scroll-content">
        <view
          v-if="assistantSessions !== undefined"
          class="assistant-sessions"
          role="group"
          :aria-label="
            assistantName ? assistantName + '的历史会话' : '历史会话'
          "
        >
          <button
            hover-class="none"
            class="project-toggle text-button assistant-history-toggle"
            aria-controls="assistant-session-list"
            :aria-expanded="!assistantCollapsed"
            @click="toggleAssistantHistory"
          >
            <text>历史会话</text>
            <AppIcon name="chevron" :size="12" />
          </button>

          <view
            id="assistant-session-list"
            class="thread-collapse"
            :class="{ collapsed: assistantCollapsed }"
            :inert="assistantCollapsed || undefined"
            :aria-hidden="assistantCollapsed"
          >
            <view class="thread-list assistant-session-list">
              <text
                v-if="assistantHistoryLoading && !assistantSessions.length"
                class="group-note"
                >正在加载历史…</text
              >
              <button
                v-else-if="assistantHistoryError && !assistantSessions.length"
                class="group-note error-text"
                hover-class="none"
                @click="emit('loadAssistantHistory')"
              >
                加载失败，点击重试
              </button>
              <text v-else-if="!assistantSessions.length" class="sidebar-empty"
                >暂无历史会话</text
              >
              <button
                v-for="item in visibleSessions"
                :key="item.id"
                hover-class="none"
                class="thread-button text-button assistant-session"
                :aria-current="
                  assistantSession === item.id ? 'page' : undefined
                "
                :title="sidebarTitle(item.title)"
                @click="emit('selectAssistant', item.id)"
              >
                <text class="ellipsis">{{ sidebarTitle(item.title) }}</text>
                <view
                  v-if="item.running"
                  class="thread-running"
                  role="status"
                  aria-label="运行中"
                >
                  <view class="sidebar-running-indicator" aria-hidden="true" />
                  <text class="thread-running-label" aria-hidden="true"
                    >运行中</text
                  >
                </view>
                <text
                  v-else-if="item.awaitingConfirmation"
                  class="thread-running"
                  >待确认</text
                >
              </button>
              <button
                v-if="assistantHistoryError"
                class="group-note error-text"
                hover-class="none"
                @click="emit('loadAssistantHistory')"
              >
                历史更新失败，点击重试
              </button>

              <button
                v-if="
                  assistantExpanded
                    ? assistantSessions.length > 5
                    : assistantSessions.length > visibleSessions.length
                "
                hover-class="none"
                class="load-more text-button assistant-history-more"
                :aria-expanded="assistantExpanded"
                @click="assistantExpanded = !assistantExpanded"
              >
                {{ assistantExpanded ? '收起列表' : '查看全部' }}
              </button>
            </view>
          </view>
        </view>

        <view
          v-for="(group, index) in filteredGroups"
          :key="group.id"
          class="project-group"
          :class="{
            dragging: drag.dragging.value === group.id,
            'drop-target': drag.target.value === group.id,
            'drop-after': drag.target.value === group.id && dropAfter,
          }"
        >
          <view
            v-if="
              !$slots.navigation && group.id !== 'general-chat' && index === 0
            "
            class="section-label"
          >
            <text>项目</text>
          </view>

          <view
            class="project-heading"
            :class="{ 'sortable-project-heading': group.id !== 'general-chat' }"
            :data-project-id="group.id"
          >
            <button
              hover-class="none"
              class="project-toggle"
              :class="{ 'project-selected': creationProjectId === group.id }"
              :aria-expanded="!group.collapsed"
              @click="toggleProject(group)"
            >
              <AppIcon
                :name="
                  group.id === 'general-chat'
                    ? 'edit'
                    : group.collapsed
                      ? 'folder'
                      : 'folder-open'
                "
                :size="16"
              />

              <text
                class="ellipsis project-name"
                :data-tooltip="'长按拖动：' + group.name"
                @mousedown="
                  group.id !== 'general-chat' && drag.press(group.id, $event)
                "
                @touchstart="
                  group.id !== 'general-chat' && drag.press(group.id, $event)
                "
                @contextmenu.prevent
                @dragstart.prevent
                >{{ sidebarTitle(group.name) }}</text
              >

              <view
                v-if="group.collapsed && runningProjects.has(group.id)"
                class="sidebar-running-indicator project-running"
                role="img"
                aria-label="项目内有会话正在执行"
              />
            </button>

            <button
              v-if="group.id !== 'general-chat'"
              :id="
                menuProjectId === group.id
                  ? projectPosition.anchorId
                  : undefined
              "
              hover-class="none"
              class="icon-button project-more"
              aria-haspopup="menu"
              :aria-expanded="menuProjectId === group.id"
              :aria-label="'管理项目：' + group.name"
              :disabled="!connected || reordering || refreshing || managing"
              @click.stop="toggleMenu('project', group.id)"
            >
              <AppIcon name="more" :size="14" />
            </button>
          </view>

          <view
            class="thread-collapse"
            :class="{ collapsed: group.collapsed }"
            :inert="group.collapsed || undefined"
            :aria-hidden="group.collapsed"
          >
            <view
              class="thread-list"
              :class="{ 'chat-thread-list': group.id === 'general-chat' }"
            >
              <view
                v-for="thread in visibleThreads(group)"
                :key="thread.id"
                class="thread-row"
                :class="{ selected: currentThreadId === thread.id }"
              >
                <view class="thread-row-heading">
                  <button
                    hover-class="none"
                    class="thread-button"
                    :aria-current="
                      currentThreadId === thread.id ? 'page' : undefined
                    "
                    :aria-label="
                      thread.running
                        ? conversationTitle(thread) + '，运行中'
                        : undefined
                    "
                    :disabled="!connected || busy"
                    @click="selectThread(group.id, thread.id)"
                  >
                    <view
                      v-if="desktopHistoryAvailable && thread.desktopAvailable"
                      class="thread-desktop-marker"
                      aria-hidden="true"
                    />

                    <text class="ellipsis">{{
                      conversationTitle(thread)
                    }}</text>

                    <view
                      v-if="thread.running"
                      class="thread-running"
                      data-tooltip="运行中"
                      aria-hidden="true"
                    >
                      <view class="sidebar-running-indicator" />

                      <text class="thread-running-label">运行中</text>
                    </view>

                    <view
                      v-else-if="thread.unread"
                      class="thread-unread"
                      aria-label="任务已完成，未读"
                    />
                  </button>

                  <button
                    :id="
                      menuThreadId === thread.id
                        ? threadPosition.anchorId
                        : undefined
                    "
                    hover-class="none"
                    class="icon-button thread-more"
                    aria-haspopup="menu"
                    :aria-label="'管理会话：' + conversationTitle(thread)"
                    :aria-expanded="menuThreadId === thread.id"
                    :disabled="!connected || busy"
                    @click.stop="toggleMenu('thread', thread.id)"
                  >
                    <AppIcon name="more" :size="16" />
                  </button>
                </view>
              </view>

              <text
                v-if="
                  group.loading &&
                  (!group.loaded || !refreshing || manuallyRefreshing)
                "
                class="group-note"
                >正在加载…</text
              >

              <button
                v-else-if="group.error"
                hover-class="none"
                class="group-note error-text"
                @click="
                  emit(
                    'load',
                    group.id,
                    group.id === 'general-chat' && group.loaded,
                  )
                "
              >
                加载失败，点击重试
              </button>

              <text
                v-else-if="!group.loading && !group.threads.length"
                class="group-note"
                >还没有会话</text
              >

              <button
                v-if="
                  group.nextCursor &&
                  expandedThreadLists.has(group.id) &&
                  !group.error
                "
                hover-class="none"
                class="load-more"
                :disabled="group.loading"
                @click="emit('load', group.id, true)"
              >
                加载更多
              </button>

              <button
                v-if="canToggleThreadList(group)"
                hover-class="none"
                class="load-more thread-list-toggle"
                :aria-label="
                  (expandedThreadLists.has(group.id) ? '收起' : '展开') +
                  group.name +
                  '的会话列表'
                "
                :aria-expanded="expandedThreadLists.has(group.id)"
                @click="toggleThreadList(group)"
              >
                {{
                  expandedThreadLists.has(group.id) ? '收起显示' : '展开显示'
                }}
              </button>
            </view>
          </view>
        </view>

        <view v-if="assistantWorkspace" class="project-group">
          <view class="project-heading">
            <button
              class="project-toggle"
              hover-class="none"
              aria-controls="assistant-workspace-sessions"
              :aria-expanded="!assistantWorkspace.collapsed"
              @click="toggleGroup(assistantWorkspace)"
            >
              <AssistantMark
                class="assistant-workspace-mark"
                :avatar="assistantAvatar"
              />
              <text class="ellipsis project-name">{{
                assistantWorkspaceLabel(assistantName)
              }}</text>
              <view
                v-if="
                  assistantWorkspace.collapsed &&
                  assistantWorkspace.runningThreadIds?.length
                "
                class="sidebar-running-indicator project-running"
                role="img"
                aria-label="工作目录有任务正在执行"
              />
            </button>
          </view>
          <view
            id="assistant-workspace-sessions"
            class="thread-collapse"
            :class="{ collapsed: assistantWorkspace.collapsed }"
            :inert="assistantWorkspace.collapsed || undefined"
            :aria-hidden="assistantWorkspace.collapsed"
          >
            <view class="thread-list">
              <button
                v-for="thread in visibleThreads(assistantWorkspace)"
                :key="thread.id"
                class="thread-button text-button"
                hover-class="none"
                :aria-current="
                  currentThreadId === thread.id ? 'page' : undefined
                "
                :title="conversationTitle(thread)"
                :disabled="!connected || busy"
                @click="selectThread(assistantWorkspace.id, thread.id)"
              >
                <text class="ellipsis">{{ conversationTitle(thread) }}</text>
                <view
                  v-if="thread.running"
                  class="thread-running"
                  role="status"
                  aria-label="运行中"
                >
                  <view class="sidebar-running-indicator" aria-hidden="true" />
                  <text aria-hidden="true">运行中</text>
                </view>
                <view
                  v-else-if="thread.unread"
                  class="thread-unread"
                  aria-label="任务已完成，未读"
                />
              </button>
              <text v-if="assistantWorkspace.loading" class="group-note"
                >正在加载…</text
              >
              <button
                v-else-if="assistantWorkspace.error"
                class="group-note error-text"
                hover-class="none"
                @click="emit('load', assistantWorkspace.id, false)"
              >
                加载失败，点击重试
              </button>
              <text
                v-else-if="!assistantWorkspace.threads.length"
                class="sidebar-empty"
                >暂无任务</text
              >
              <button
                v-if="
                  assistantWorkspace.nextCursor &&
                  expandedThreadLists.has(assistantWorkspace.id) &&
                  !assistantWorkspace.error
                "
                class="load-more"
                hover-class="none"
                :disabled="assistantWorkspace.loading"
                @click="emit('load', assistantWorkspace.id, true)"
              >
                加载更多
              </button>
              <button
                v-if="canToggleThreadList(assistantWorkspace)"
                class="load-more thread-list-toggle"
                hover-class="none"
                :aria-label="
                  (expandedThreadLists.has(assistantWorkspace.id)
                    ? '收起'
                    : '展开') +
                  assistantWorkspaceLabel(assistantName) +
                  '的会话列表'
                "
                :aria-expanded="expandedThreadLists.has(assistantWorkspace.id)"
                @click="toggleThreadList(assistantWorkspace)"
              >
                {{
                  expandedThreadLists.has(assistantWorkspace.id)
                    ? '收起显示'
                    : '展开显示'
                }}
              </button>
            </view>
          </view>
        </view>

        <view
          v-if="
            !groups.length && !assistantSessions?.length && !assistantWorkspace
          "
          class="sidebar-empty"
        >
          <text>{{
            loginRequired
              ? '登录后显示项目和会话'
              : connected
                ? '电脑尚未配置项目'
                : '连接电脑后显示项目'
          }}</text>
        </view>

        <view v-if="archives?.supported" class="archive-section">
          <button
            hover-class="none"
            class="project-toggle archive-heading"
            :aria-expanded="!archives.collapsed"
            @click="emit('toggleArchives')"
          >
            <AppIcon
              :name="archives.collapsed ? 'folder' : 'folder-open'"
              :size="16"
            />

            <text class="ellipsis">归档</text>
          </button>

          <view v-if="!archives.collapsed" class="thread-list">
            <view
              v-for="thread in archives.threads"
              :key="thread.id"
              class="thread-row"
              :class="{ selected: currentThreadId === thread.id }"
            >
              <view class="thread-row-heading">
                <button
                  hover-class="none"
                  class="thread-button"
                  :aria-current="
                    currentThreadId === thread.id ? 'page' : undefined
                  "
                  :disabled="!connected || busy"
                  @click="selectThread(thread.projectId, thread.id, true)"
                >
                  <view
                    v-if="desktopHistoryAvailable && thread.desktopAvailable"
                    class="thread-desktop-marker"
                    aria-hidden="true"
                  />

                  <text class="ellipsis">{{ conversationTitle(thread) }}</text>
                </button>
              </view>
            </view>

            <text v-if="archives.loading" class="group-note">正在加载…</text>

            <button
              v-else-if="archives.error"
              hover-class="none"
              class="group-note error-text"
              @click="emit('loadArchives')"
            >
              归档加载失败，点击重试
            </button>

            <text v-else-if="!archives.threads.length" class="group-note"
              >还没有归档会话</text
            >

            <button
              v-if="archives.nextCursor && !archives.error"
              hover-class="none"
              class="load-more"
              :disabled="archives.loading"
              @click="emit('loadArchives', true)"
            >
              加载更多
            </button>
          </view>
        </view>
      </view>
    </AppScrollView>

    <view class="connection-footer">
      <button
        hover-class="none"
        class="connection-entry"
        @click="emit('connection')"
      >
        <view class="avatar">C</view>

        <view class="connection-copy">
          <text class="connection-name">我的电脑</text>

          <view class="connection-state">
            <text class="status-dot" :class="{ online: connected }" />

            <text class="ellipsis">{{
              connected
                ? '已连接'
                : status === 'reconnecting'
                  ? '正在重连'
                  : '未连接'
            }}</text>
          </view>
        </view>

        <AppIcon name="settings" :size="18" />
      </button>
    </view>
    <view
      v-if="menuVisible"
      class="sidebar-menu-dismiss"
      aria-hidden="true"
      @click.stop="dismissMenus"
    />

    <MotionPresence
      v-if="menuProject"
      :visible="projectMenuVisible"
      class="sidebar-action-menu project-actions"
      role="menu"
      aria-label="项目操作"
      :style="{ ...projectPosition.style.value, zIndex: '101' }"
      @click.stop
    >
      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        :disabled="!connected || managing || reordering"
        aria-label="重命名项目"
        @click="manageProject(menuProject)"
      >
        <AppIcon name="edit" :size="16" /><text>重命名项目</text>
      </button>

      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        :disabled="
          !connected ||
          managing ||
          refreshing ||
          reordering ||
          sortableGroups[0]?.id === menuProject.id
        "
        aria-label="置顶项目"
        @click="moveProject(menuProject?.id || '', 'top')"
      >
        <AppIcon name="pin" :size="16" /><text>置顶项目</text>
      </button>

      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        :disabled="
          !connected ||
          managing ||
          refreshing ||
          reordering ||
          sortableGroups[0]?.id === menuProject.id
        "
        aria-label="上移项目"
        @click="moveProject(menuProject?.id || '', 'up')"
      >
        <AppIcon name="arrow-up" :size="16" /><text>上移项目</text>
      </button>

      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        :disabled="
          !connected ||
          managing ||
          refreshing ||
          reordering ||
          sortableGroups[sortableGroups.length - 1]?.id === menuProject.id
        "
        aria-label="下移项目"
        @click="moveProject(menuProject?.id || '', 'down')"
      >
        <AppIcon name="arrow-down" :size="16" /><text>下移项目</text>
      </button>

      <button
        class="sidebar-action-item text-button remove-project"
        role="menuitem"
        :disabled="!connected || busy || refreshing || reordering || managing"
        aria-label="移除项目"
        @click="removeProject(menuProject)"
      >
        <AppIcon name="trash" :size="16" /><text>移除项目</text>
      </button>
    </MotionPresence>

    <MotionPresence
      v-if="menuThread"
      :visible="threadMenuVisible"
      class="sidebar-action-menu thread-actions"
      role="menu"
      aria-label="会话操作"
      :style="{ ...threadPosition.style.value, zIndex: '101' }"
      @click.stop
    >
      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        aria-label="重命名会话"
        @click="manageThread(menuThread, 'rename')"
      >
        <AppIcon name="edit" :size="16" /><text>重命名会话</text>
      </button>

      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        aria-label="归档会话"
        @click="manageThread(menuThread, 'archive')"
      >
        <AppIcon name="archive" :size="16" /><text>归档会话</text>
      </button>

      <button
        v-if="desktopHistoryAvailable && menuThread.desktopAvailable"
        class="sidebar-action-item text-button fetch-desktop-button"
        role="menuitem"
        aria-label="获取桌面会话"
        :disabled="
          !connected ||
          busy ||
          managing ||
          refreshing ||
          Boolean(fetchingDesktopThreadId) ||
          menuThread.running
        "
        @click="fetchDesktop(menuThread)"
      >
        <AppIcon
          name="refresh"
          :class="{ spinning: fetchingDesktopThreadId === menuThread.id }"
          :size="16"
        /><text>获取桌面会话</text>
      </button>

      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        :disabled="!connected || !!exportingThreadId"
        @click="exportThread(menuThread)"
      >
        <AppIcon name="download" :size="16" /><text>导出会话（MD）</text>
      </button>

      <button
        class="sidebar-action-item text-button"
        role="menuitem"
        :disabled="!connected || !!exportingThreadId"
        @click="exportThread(menuThread, true)"
      >
        <AppIcon name="attachment" :size="16" /><text>导出含附件（ZIP）</text>
      </button>
    </MotionPresence>
  </view>
</template>

<style scoped lang="scss">
.thread-unread {
  width: 6px;
  height: 6px;
  flex-shrink: 0;
  border-radius: var(--radius-circle);
  background: var(--control-accent);
}
.sidebar {
  flex: 1;
  height: 0;
  min-height: min(280px, 75%);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  padding: 16px 10px 0;
  box-sizing: border-box;
  background: var(--surface-sidebar);
}
.sidebar :deep(:is(button, uni-button):is(:hover, :active, :focus)) {
  background: var(--transparent);
}
.sidebar-heading {
  display: flex;
  align-items: center;
  gap: 0;
  padding: 0;
  margin-bottom: 14px;
}
@media (min-width: 700px) {
  .sidebar-heading :deep(.icon-button) {
    width: 26px;
  }
}
.sidebar-heading,
.new-conversation-actions,
.section-label {
  flex-shrink: 0;
}
.project-running {
  flex-shrink: 0;
}
.sidebar-running-indicator {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  box-sizing: border-box;
  border: 1.5px solid var(--neutral-38);
  border-top-color: var(--control-accent);
  border-right-color: var(--control-accent);
  border-radius: var(--radius-circle);
  animation: sidebar-running-spin 1.2s linear infinite;
}
.thread-running {
  display: flex;
  flex-shrink: 0;
  min-height: 16px;
  align-items: center;
  gap: 5px;
  margin-left: 6px;
  color: var(--text-link);
  font-size: 10px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
}
.thread-running-label {
  display: none;
}
@container sidebar-thread (min-width: 240px) {
  .thread-running-label {
    display: block;
  }
}
@keyframes sidebar-running-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .sidebar-running-indicator {
    animation: none;
  }
}
.brand {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  line-height: 1;
  font-weight: 500;
  font-size: 17px;
}
.brand-chevron {
  color: var(--neutral-88);
  font-size: 14px;
  transform: rotate(90deg);
}
.mobile-close {
  display: flex;
}
.mobile-close,
.desktop-collapse {
  position: relative;
  z-index: 61;
}
.new-conversation-actions {
  display: flex;
  container: sidebar-actions / inline-size;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.new-chat {
  flex: 1;
  min-width: 0;
  margin: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 40px;
  padding: 8px 6px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  color: var(--neutral-e8);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}
@container sidebar-actions (max-width: 208px) {
  .new-chat :deep(.app-icon) {
    display: none;
  }
}
.sidebar .new-chat:focus {
  background: var(--surface-raised);
}
.sidebar .new-chat:not(:disabled):is(:hover, :active) {
  background: var(--theme-option-hover);
}
.section-label {
  display: flex;
  justify-content: space-between;
  padding: 0 10px 10px;
  color: var(--neutral-77);
  font-size: 12px;
  font-weight: 500;
  margin-top: 12px;
}
.project-scroll {
  flex: 1;
  height: 0;
  min-height: 0;
  width: calc(100% + 10px);
  margin-right: -10px;
}
.project-scroll-content {
  padding-right: 10px;
}
.assistant-sessions {
  padding-bottom: 8px;
  border-bottom: 1px solid var(--neutral-29);
  margin-bottom: 6px;
}
.assistant-sessions .assistant-history-toggle {
  justify-content: space-between;
  width: 100%;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: var(--radius-8);
  color: var(--neutral-99);
  font-size: 12px;
}
.assistant-history-toggle[aria-expanded='true'] :deep(.app-icon) {
  transform: rotate(90deg);
}
.sidebar .assistant-entry {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  flex: none;
  margin: 10px 0 4px;
  padding: 0 10px;
  min-height: 40px;
  border-radius: var(--radius-8);
  font-size: 14px;
  font-weight: 600;
  text-align: left;
  color: var(--neutral-e8);
  background: var(--transparent);
}
.sidebar .assistant-entry:is(:hover, :focus-visible) {
  background: var(--theme-option-hover);
}
.sidebar .assistant-entry[aria-pressed='true'] {
  background: var(--surface-raised);
  color: var(--neutral-ff);
}
.assistant-entry-mark {
  display: flex;
  flex: 0 0 19px;
  align-items: center;
  justify-content: center;
  font-size: 19px;
}
.assistant-entry-name {
  flex: 1;
  min-width: 0;
}
.assistant-entry .thread-running {
  margin-left: 0;
}
.assistant-entry-completed {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  color: var(--toast-success-text);
  font-size: 11px;
}
.assistant-entry-count {
  flex-shrink: 0;
  color: var(--neutral-aa);
  font-size: 12px;
  font-weight: 500;
}
.assistant-entry-action {
  flex-shrink: 0;
  opacity: 0.7;
}
.assistant-sessions .thread-running-label {
  display: block;
}
.assistant-session-list {
  gap: 2px;
  margin: 0 0 0 15px;
  padding-left: 6px;
  border-left: 1px solid var(--neutral-33);
}
.assistant-sessions .assistant-session,
.assistant-sessions .assistant-history-more {
  flex: none;
  min-height: 32px;
  padding: 6px 9px;
  border-radius: var(--radius-8);
}
.assistant-sessions .assistant-session {
  font-size: 13px;
  font-weight: 400;
}
.assistant-sessions .assistant-history-more {
  font-size: 12px;
}
.sidebar .assistant-sessions button:is(:hover, :focus-visible) {
  background: var(--theme-option-hover);
  outline-offset: -2px;
}
.sidebar .assistant-sessions .assistant-session[aria-current='page'] {
  --button-color: var(--neutral-ff);
  background: color-mix(in srgb, var(--control-accent) 10%, transparent);
  font-weight: 600;
}
.compact .assistant-sessions button {
  min-height: 36px;
}
.sidebar-loading {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px 10px;
  color: var(--neutral-88);
  font-size: 12px;
}
.project-error {
  text-align: left;
  padding: 8px 10px;
}
.project-group {
  margin-bottom: 5.33px;
}
.project-heading {
  display: flex;
  align-items: center;
}
.project-toggle {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 7px;
  padding: 8px 6px;
  border-radius: var(--radius-pill);
  text-align: left;
  font-size: 14px;
  font-weight: 500;
}
.assistant-workspace-mark {
  font-size: 16px;
  align-self: center;
}
.project-toggle.project-selected {
  color: var(--neutral-ff);
  font-weight: 600;
}
.archive-section {
  margin-top: 12px;
}
.archive-heading {
  width: 100%;
  padding-left: 26px;
}
.thread-collapse {
  display: grid;
  grid-template-rows: 1fr;
  opacity: 1;
  transition:
    grid-template-rows 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
    opacity 180ms ease;
}
.thread-collapse.collapsed {
  grid-template-rows: 0fr;
  opacity: 0;
}
.thread-list {
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 0;
}
.thread-row {
  border-radius: var(--radius-pill);
}
.chat-thread-list {
  overflow: visible;
}
.thread-row-heading {
  container: sidebar-thread / inline-size;
  display: flex;
  align-items: center;
  min-width: 0;
  border-radius: var(--radius-pill);
  transition: background-color 150ms ease;
}
.thread-row.selected .thread-button {
  --button-color: var(--neutral-ff);
  font-weight: 600;
}
.thread-row.selected .thread-desktop-marker {
  background: var(--neutral-ff);
}
@media (hover: hover) {
  .thread-row:not(.selected):hover .thread-row-heading {
    background: var(--theme-option-hover);
  }
}
.thread-row:not(.selected):focus-within .thread-row-heading {
  background: var(--theme-option-hover);
}
.thread-button {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  --button-color: var(--neutral-bf);
  flex: 1;
  text-align: left;
  min-width: 0;
  width: 100%;
  min-height: 30px;
  padding: 5px 2px 5px 30px;
  border-radius: var(--radius-pill);
  color: var(--button-color) !important;
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
}
.thread-desktop-marker {
  position: absolute;
  left: 18px;
  top: 50%;
  width: 2px;
  height: 14px;
  border-radius: var(--radius-1);
  background: var(--neutral-77);
  transform: translateY(-50%);
  pointer-events: none;
}
.project-toggle .ellipsis,
.thread-button .ellipsis {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.thread-row .thread-more {
  width: 28px;
  height: 30px;
  opacity: 0;
}
.thread-row:hover .thread-more,
.thread-row:focus-within .thread-more {
  opacity: 1;
}
.thread-more[aria-expanded='true'] {
  opacity: 1;
}
.fetch-desktop-button:not([disabled]) {
  cursor: pointer;
}
.fetch-desktop-button :deep(.app-icon) {
  cursor: inherit;
}
@media (hover: none) {
  .thread-row .thread-more {
    opacity: 0.7;
  }
}
.group-note {
  padding: 9px 0 4px 30px;
  color: var(--neutral-66);
  font-size: 11px;
  text-align: left;
}
.load-more {
  padding: 7px 30px;
  text-align: left;
  color: var(--neutral-88);
  font-size: 11px;
}
.sidebar-empty {
  padding: 24px 10px;
  color: var(--neutral-77);
  font-size: 12px;
}
.connection-footer {
  flex-shrink: 0;
  margin-top: 8px;
  padding: 4px 0;
  border-top: 1px solid var(--neutral-29);
}
.connection-entry {
  display: flex;
  width: 100%;
  min-height: 40px;
  gap: 8px;
  align-items: center;
  padding: 4px 6px;
  border-radius: var(--radius-pill);
  text-align: left;
}
.avatar {
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  border-radius: var(--radius-circle);
  background: var(--avatar-background);
  color: var(--avatar-foreground);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
}
.connection-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  font-size: 12px;
}
.connection-name {
  flex-shrink: 0;
  line-height: 16px;
}
.connection-state {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  line-height: 14px;
  color: var(--neutral-88);
}
.connection-state .status-dot {
  flex-shrink: 0;
}
.project-more {
  width: 20px;
  opacity: 0.6;
}
.project-name {
  cursor: grab;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.project-drag-active {
  touch-action: none;
}
.project-drag-active :deep(.project-actions),
.project-drag-active :deep(.thread-actions) {
  display: none;
}
.project-drag-active .project-name {
  cursor: grabbing;
}
.project-group.dragging {
  opacity: 0.45;
}
.project-group.drop-target {
  box-shadow: inset 0 1px var(--status-online);
}
.project-group.drop-target.drop-after {
  box-shadow: inset 0 -1px var(--status-online);
}
.sidebar-menu-dismiss {
  position: fixed;
  inset: 0;
  z-index: 100;
}
.sidebar-action-menu.project-actions,
.sidebar-action-menu.thread-actions {
  position: fixed;
  display: flex;
  flex-direction: column;
  flex-wrap: nowrap;
  gap: 2px;
  padding: 6px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-10);
  background: var(--surface-panel);
  box-shadow: 0 6px 24px var(--hover-12);
}
.sidebar-action-menu .sidebar-action-item {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: flex-start;
  gap: 10px;
  min-width: 0;
  width: 100%;
  min-height: 36px;
  padding: 8px 10px;
  border-radius: var(--radius-6);
  color: var(--neutral-ee);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}
.sidebar-action-menu .sidebar-action-item:hover {
  background: var(--hover-08);
}
.sidebar-action-menu .sidebar-action-item:disabled {
  opacity: 0.4;
}
.sidebar-action-menu :deep(.app-icon) {
  filter: var(--icon-monochrome-filter);
}
.sidebar-action-menu .remove-project {
  color: var(--text-error);
}
@media (max-height: 500px) {
  .sidebar {
    padding-top: 12px;
  }
  .sidebar-heading {
    margin-bottom: 8px;
  }
  .section-label {
    padding-bottom: 8px;
  }
  .connection-footer {
    margin-top: 6px;
  }
}
</style>
