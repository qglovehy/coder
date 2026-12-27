<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  ref,
  watch,
  type Component,
  type MaybeRef,
} from 'vue'
import { formatLocalDateTime } from '@/services/timeFormat'
import AppIcon from '@/components/AppIcon.vue'
import AppNotice from '@/components/AppNotice.vue'
// #ifndef H5
import AppScrollView from '@/components/AppScrollView.vue'
// #endif
import { usePreferencesStore } from '@/store/preferences'
import {
  mixedBlockMarkdown,
  type MixedProgressStep,
} from '@coder/mixed-answer/source'
import MixedAnswerProgressSteps from '@coder/mixed-answer/vue/progress-steps'
import type { AssistantTurn } from '@coder/protocol/assistant'
import MessageContent from '../chat/MessageContent.vue'
import MixedMessageActions from '../chat/MixedMessageActions.vue'

const props = defineProps<{ turn: AssistantTurn }>()
const preferences = usePreferencesStore()
const original = ref(false)
const hasEarlierProgress = ref(false)
const task = computed(() => props.turn.feature?.task)
const completed = computed(() => props.turn.feature?.status === 'completed')
const expanded = ref(!completed.value)
const history = computed(() => task.value?.progress ?? [])
const latestProgress = computed(() => history.value[history.value.length - 1])
const contentId = computed(() => 'assistant-progress-' + props.turn.id)
let scrollContainer: string | Component
let scrollOptions: MaybeRef<Record<string, unknown>>

// #ifdef H5
const viewport = ref<HTMLElement>()

scrollContainer = 'div'

scrollOptions = {}
// #endif

// #ifndef H5
const scrollRevision = ref(0)
const scrollWithAnimation = ref(false)
const tailId = computed(() => contentId.value + '-tail-' + scrollRevision.value)

scrollContainer = AppScrollView

scrollOptions = computed(() => ({
  scrollY: true,
  scrollIntoView: tailId.value,
  scrollWithAnimation: scrollWithAnimation.value,
}))
// #endif
const items = computed<MixedProgressStep[]>(() => {
  return history.value.map(({ at, text }, index) => ({
    time: formatLocalDateTime(at, true),
    text,
    state:
      index === history.value.length - 1
        ? props.turn.feature?.status
        : undefined,
  }))
})
const item = computed(() => ({
  id: contentId.value,
  type: 'agentMessage',
  text: mixedBlockMarkdown({
    type: 'progressSteps',
    items: items.value,
    citations: [],
  }),
}))

/** 展开或收起当前任务的进展记录。 */
function toggleProgress() {
  expanded.value = !expanded.value
}

/** 旧记录滚出可视区域时显示顶部渐隐。
 * @param event 浏览器或 App 滚动事件。
 */
function updateScroll(event: Event | { detail: { scrollTop: number } }) {
  const top =
    'detail' in event
      ? event.detail.scrollTop
      : (event.currentTarget as HTMLElement | null)?.scrollTop

  hasEarlierProgress.value = (top ?? 0) > 2
}

/** 在列表渲染后滚到最新进展。
 * @param animate 是否平滑滚动。
 */
function scrollToLatest(animate: boolean) {
  // #ifdef H5
  const element = viewport.value

  if (element) {
    element.scrollTo({
      top: element.scrollHeight,
      behavior: animate ? 'auto' : 'instant',
    })

    hasEarlierProgress.value = element.scrollTop > 2
  }
  // #endif

  // #ifndef H5
  scrollWithAnimation.value = animate

  scrollRevision.value++
  // #endif
}

watch([() => props.turn.session, () => props.turn.id, completed], () => {
  expanded.value = !completed.value
})

onMounted(() => {
  if (expanded.value) {
    scrollToLatest(false)
  }
})

watch(
  [
    () => props.turn.session,
    () => props.turn.id,
    expanded,
    () => history.value.length,
    () => latestProgress.value?.at,
    () => latestProgress.value?.text,
  ],
  async ([session, turn, open], [previousSession, previousTurn, wasOpen]) => {
    if (!open) {
      return
    }

    if (!wasOpen) {
      // 等待折叠容器恢复布局后再读取滚动高度。
      await nextTick()
    }

    if (expanded.value) {
      scrollToLatest(
        wasOpen && session === previousSession && turn === previousTurn,
      )
    }
  },
  { flush: 'post' },
)
</script>

<template>
  <view class="task-progress">
    <view role="heading" aria-level="3">
      <button
        class="task-progress-header"
        hover-class="none"
        role="button"
        tabindex="0"
        :aria-expanded="expanded"
        :aria-controls="contentId"
        @click="toggleProgress"
        @keydown.enter.prevent="toggleProgress"
        @keydown.space.prevent="toggleProgress"
      >
        <text>项目进展</text>
        <AppIcon
          name="chevron"
          :size="12"
          :class="{ 'task-progress-expanded': expanded }"
          aria-hidden="true"
        />
      </button>
    </view>
    <component
      :is="scrollContainer"
      v-show="expanded"
      :id="contentId"
      ref="viewport"
      v-bind="scrollOptions"
      class="task-progress-content"
      :class="{ 'has-earlier-progress': hasEarlierProgress }"
      role="region"
      aria-label="项目进展记录"
      tabindex="0"
      @scroll="updateScroll"
    >
      <view v-if="expanded" class="task-progress-records">
        <AppNotice v-if="task?.earlierProgressCount" title="早期进展">
          <text selectable>
            还有 {{ task.earlierProgressCount }} 条早期进展，可在项目会话查看。
          </text>
        </AppNotice>
        <MixedAnswerProgressSteps
          v-if="preferences.mixedAnswerEnabled && !original"
          :items="items"
        />
        <MessageContent
          v-else
          :item="item"
          :project-id="task?.projectId || ''"
          :expanded="false"
        />
        <!-- #ifndef H5 -->
        <view :id="tailId" aria-hidden="true" />
        <!-- #endif -->
      </view>
    </component>
    <view
      v-if="(expanded && preferences.mixedAnswerEnabled) || $slots.status"
      class="task-progress-footer"
    >
      <MixedMessageActions
        v-if="expanded && preferences.mixedAnswerEnabled"
        :item="item"
        project-id=""
        :thread-id="turn.session"
        :original="original"
        @toggle="original = !original"
      />
      <view v-if="$slots.status" class="task-progress-status">
        <slot name="status" />
      </view>
    </view>
  </view>
</template>

<style scoped>
.task-progress {
  display: grid;
  gap: 6px;
  min-width: 0;
  margin-top: 14px;
}

.task-progress-header {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0;
  color: inherit;
  font-size: 15px;
  font-weight: 650;
  text-align: start;
  background: var(--transparent);
}
.task-progress-header:focus-visible {
  color: var(--control-accent);
  outline: none;
}
.task-progress-expanded {
  transform: rotate(90deg);
}
.task-progress-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin-top: 4px;
}
.task-progress-footer :deep(.mixed-message-actions) {
  align-self: center;
  margin-top: 0;
}
.task-progress-status {
  flex: 0 1 auto;
  min-width: 0;
  margin-inline-start: auto;
  text-align: end;
}
.task-progress-status :deep(.running-reply) {
  align-items: center;
}
.task-progress-status :deep(.running-reply .loading-orbit--inline) {
  margin-top: 0;
}
.task-progress-status :deep(.running-reply .markdown-html > p:last-child) {
  margin-bottom: 0;
}

.task-progress-content {
  --task-progress-max-height: 160px;
  display: grid;
  position: relative;
  max-height: var(--task-progress-max-height);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-color: var(--neutral-55) transparent;
  scrollbar-width: thin;
  gap: 8px;
  min-width: 0;
}

.task-progress-records {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding-inline-end: 12px;
}

/* #ifdef H5 */
@media (prefers-reduced-motion: no-preference) {
  .task-progress-content {
    scroll-behavior: smooth;
  }
}
/* #endif */

.task-progress-content::-webkit-scrollbar {
  width: 6px;
}

.task-progress-content::-webkit-scrollbar-track {
  background: transparent;
}

.task-progress-content::-webkit-scrollbar-thumb {
  border-radius: var(--radius-pill);
  background: var(--neutral-55);
}

.task-progress-content :deep(.uni-scroll-view) {
  max-height: var(--task-progress-max-height);
  overscroll-behavior: contain;
  scrollbar-color: var(--neutral-55) transparent;
  scrollbar-width: thin;
}

.task-progress-content.has-earlier-progress {
  -webkit-mask-image: linear-gradient(
    to bottom,
    transparent 0,
    var(--effect-white) 24px,
    var(--effect-white) 100%
  );
  mask-image: linear-gradient(
    to bottom,
    transparent 0,
    var(--effect-white) 24px,
    var(--effect-white) 100%
  );
}
</style>
