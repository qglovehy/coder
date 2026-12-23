<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import OmniSideDrawer from './OmniSideDrawer.vue'
import AssistantMark from '../components/assistant/AssistantMark.vue'
import { conversationTitle } from '@coder/protocol/conversationTitle'
import type { ProjectGroup } from '@/store/project'
import type { AssistantSessionSummary } from '@coder/protocol/assistant'

const props = defineProps<{
  open: boolean
  groups: ProjectGroup[]
  projectId: string
  threadId?: string
  assistantDirectory: { id: string; name: string; avatar: string }
  assistantName: string
  assistantSessions?: (Pick<
    AssistantSessionSummary,
    'id' | 'title' | 'running'
  > & {
    awaitingConfirmation?: boolean
  })[]
  assistantSessionId?: string
  assistantHistoryLoading?: boolean
  assistantHistoryError?: string
  connected: boolean
  busy: boolean
  refreshing: boolean
}>()
const emit = defineEmits<{
  close: []
  load: [projectId: string, append?: boolean]
  select: [projectId: string, threadId: string]
  selectAssistant: [id: string]
  reloadAssistant: []
}>()
const projectSelection = reactive(new Map<string, boolean>())
const previousProjects = ref(new Set<string>())
const showAll = reactive(new Set<string>())
const assistantSelection = ref<boolean>()
const showAllAssistant = ref(false)
const previewCount = 5
const titleLineBreaks = new RegExp('\\s*[\\r\\n]+\\s*', 'g')
const assistantPreview = computed(() =>
  (props.assistantSessions ?? []).filter(
    (session, index) =>
      index < previewCount || session.running || session.awaitingConfirmation,
  ),
)
const assistantExpanded = computed(
  () =>
    assistantSelection.value ??
    props.assistantSessions?.some(({ running }) => running) ??
    false,
)
const expandedProjects = computed(
  () =>
    new Set(
      props.groups
        .filter(
          (group) =>
            projectSelection.get(group.id) ??
            (Boolean(group.runningThreadIds?.length) ||
              group.threads.some(({ running }) => running)),
        )
        .map(({ id }) => id),
    ),
)

watch(
  () => props.open,
  (open) => {
    if (open) {
      projectSelection.clear()

      showAll.clear()

      assistantSelection.value = undefined

      showAllAssistant.value = false
    }
  },
)

watch(
  [expandedProjects, () => props.connected && props.open],
  ([expanded, visible], [previous, wasVisible]) => {
    previousProjects.value = previous ?? new Set()

    if (!visible) {
      return
    }

    for (const id of expanded) {
      if (!wasVisible || !previous?.has(id)) {
        showAll.delete(id)

        emit('load', id)
      }
    }
  },
  { immediate: true },
)

/** 展开目录的会话预览，并按需读取下一页。
 * @param group 展开的项目分组。
 */
function toggleMore(group: ProjectGroup) {
  if (showAll.delete(group.id)) {
    return
  }

  showAll.add(group.id)

  if (group.threads.length <= previewCount && group.nextCursor) {
    emit('load', group.id, true)
  }
}
</script>

<template>
  <OmniSideDrawer
    id="omni-history-panel"
    :open="open"
    label="历史会话"
    icon="clock"
    @close="emit('close')"
  >
    <view class="omni-floating-list omni-history-list">
      <text v-if="!connected" class="omni-menu-note"
        >连接电脑后查看历史会话</text
      >
      <text
        v-else-if="!groups.length && !assistantSessions"
        class="omni-menu-note"
        role="status"
      >
        {{ refreshing ? '正在读取工作目录…' : '暂无历史会话' }}
      </text>
      <template v-else>
        <view
          v-if="assistantSessions"
          class="omni-history-group omni-assistant-history"
        >
          <button
            class="omni-menu-row omni-history-project"
            :class="
              assistantSessionId &&
              'workspace-surface-control workspace-selection-surface'
            "
            role="button"
            data-omni-keyboard
            tabindex="0"
            hover-class="none"
            :aria-expanded="assistantExpanded"
            :aria-current="assistantSessionId ? 'true' : undefined"
            @click="assistantSelection = !assistantExpanded"
          >
            <AssistantMark
              class="omni-directory-avatar"
              :avatar="assistantDirectory.avatar"
            />
            <text class="ellipsis">{{ assistantName }}</text>
            <AppIcon name="chevron" :size="12" />
          </button>
          <view
            class="omni-history-reveal"
            :class="{ 'is-expanded': assistantExpanded }"
            :aria-hidden="!assistantExpanded"
            :inert="!assistantExpanded || undefined"
          >
            <view class="omni-history-clip omni-history-threads">
              <button
                v-for="session in showAllAssistant
                  ? assistantSessions
                  : assistantPreview"
                :key="session.id"
                class="omni-menu-row omni-history-thread"
                role="button"
                data-omni-keyboard
                :tabindex="busy ? -1 : 0"
                :disabled="busy"
                :aria-current="
                  session.id === assistantSessionId ? 'true' : undefined
                "
                hover-class="none"
                @click="emit('selectAssistant', session.id)"
              >
                <text class="ellipsis" :title="session.title">{{
                  session.title.replace(titleLineBreaks, ' ')
                }}</text>
                <view v-if="session.running" class="omni-history-status">
                  <view
                    class="loading-orbit loading-orbit--inline"
                    aria-hidden="true"
                  />
                  <text>运行中</text>
                </view>
                <text
                  v-else-if="session.awaitingConfirmation"
                  class="omni-history-status"
                  >待确认</text
                >
              </button>
              <text
                v-if="assistantHistoryLoading"
                class="omni-menu-note"
                role="status"
                >正在读取{{ assistantName }}的聊天…</text
              >
              <template v-else-if="assistantHistoryError">
                <text class="omni-menu-note" role="status">{{
                  assistantHistoryError
                }}</text>
                <button
                  class="omni-menu-row"
                  hover-class="none"
                  @click="emit('reloadAssistant')"
                >
                  重试
                </button>
              </template>
              <text v-else-if="!assistantSessions.length" class="omni-menu-note"
                >暂无{{ assistantName }}的聊天</text
              >
              <button
                v-if="assistantSessions.length > assistantPreview.length"
                class="omni-menu-row omni-history-toggle"
                role="button"
                data-omni-keyboard
                tabindex="0"
                hover-class="none"
                :aria-expanded="showAllAssistant"
                @click="showAllAssistant = !showAllAssistant"
              >
                {{ showAllAssistant ? '收起显示' : '展开显示' }}
              </button>
            </view>
          </view>
        </view>
        <view
          v-for="group in groups"
          :key="group.id"
          class="omni-history-group"
        >
          <button
            class="omni-menu-row omni-history-project"
            :class="
              !assistantSessionId &&
              group.id === projectId &&
              'workspace-surface-control workspace-selection-surface'
            "
            role="button"
            data-omni-keyboard
            tabindex="0"
            hover-class="none"
            :aria-expanded="expandedProjects.has(group.id)"
            :aria-current="!assistantSessionId && group.id === projectId ? 'true' : undefined"
            @click="
              projectSelection.set(group.id, !expandedProjects.has(group.id))
            "
          >
            <AssistantMark
              v-if="group.id === assistantDirectory.id"
              class="omni-directory-avatar"
              :avatar="assistantDirectory.avatar"
            />
            <AppIcon v-else name="folder" :size="17" />
            <text class="ellipsis">{{
              group.id === assistantDirectory.id
                ? assistantDirectory.name
                : group.name
            }}</text>
            <AppIcon name="chevron" :size="12" />
          </button>
          <view
            class="omni-history-reveal"
            :class="{ 'is-expanded': expandedProjects.has(group.id) }"
            :aria-hidden="!expandedProjects.has(group.id)"
            :inert="!expandedProjects.has(group.id) || undefined"
          >
            <view class="omni-history-clip">
              <view
                v-if="
                  expandedProjects.has(group.id) ||
                  previousProjects.has(group.id)
                "
                class="omni-history-threads"
              >
                <view
                  v-for="(thread, index) in group.threads"
                  :key="thread.id"
                  :class="
                    index >= previewCount && !thread.running
                      ? [
                          'omni-history-reveal',
                          { 'is-expanded': showAll.has(group.id) },
                        ]
                      : undefined
                  "
                  :aria-hidden="
                    index >= previewCount &&
                    !thread.running &&
                    !showAll.has(group.id)
                  "
                  :inert="
                    (index >= previewCount &&
                      !thread.running &&
                      !showAll.has(group.id)) ||
                    undefined
                  "
                >
                  <view class="omni-history-clip">
                    <button
                      class="omni-menu-row omni-history-thread"
                      role="button"
                      data-omni-keyboard
                      :tabindex="busy ? -1 : 0"
                      :aria-disabled="busy"
                      :disabled="busy"
                      :aria-current="
                        group.id === projectId && thread.id === threadId
                          ? 'true'
                          : undefined
                      "
                      hover-class="none"
                      @click="emit('select', group.id, thread.id)"
                    >
                      <text class="ellipsis">{{
                        conversationTitle(thread, '新会话')
                      }}</text>
                      <view v-if="thread.running" class="omni-history-status">
                        <view
                          class="loading-orbit loading-orbit--inline"
                          aria-hidden="true"
                        />
                        <text>运行中</text>
                      </view>
                      <view
                        v-else-if="thread.unread"
                        class="omni-history-unread"
                        role="img"
                        aria-label="未读"
                      />
                    </button>
                  </view>
                </view>
                <text v-if="group.loading" class="omni-menu-note" role="status"
                  >正在读取会话…</text
                >
                <template v-else-if="group.error">
                  <text class="omni-menu-note" role="status">{{
                    group.error
                  }}</text>
                  <button
                    class="omni-menu-row"
                    role="button"
                    data-omni-keyboard
                    tabindex="0"
                    hover-class="none"
                    @click="emit('load', group.id)"
                  >
                    重试
                  </button>
                </template>
                <button
                  v-else-if="showAll.has(group.id) && group.nextCursor"
                  class="omni-menu-row"
                  role="button"
                  data-omni-keyboard
                  tabindex="0"
                  hover-class="none"
                  @click="emit('load', group.id, true)"
                >
                  加载更多
                </button>
                <text
                  v-else-if="group.loaded && !group.threads.length"
                  class="omni-menu-note"
                  >暂无历史会话</text
                >
                <button
                  v-if="group.threads.length > previewCount || group.nextCursor"
                  class="omni-menu-row omni-history-toggle"
                  role="button"
                  data-omni-keyboard
                  tabindex="0"
                  hover-class="none"
                  :aria-expanded="showAll.has(group.id)"
                  @click="toggleMore(group)"
                >
                  {{ showAll.has(group.id) ? '收起显示' : '展开显示' }}
                </button>
              </view>
            </view>
          </view>
        </view>
      </template>
    </view>
  </OmniSideDrawer>
</template>
