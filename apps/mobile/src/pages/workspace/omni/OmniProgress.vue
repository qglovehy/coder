<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'
// #ifdef APP-PLUS
import AppScrollView from '@/components/AppScrollView.vue'
// #endif
import MotionPresence from '@/components/MotionPresence.vue'
import type { ObjectDirective } from 'vue'
import { progressRowKey, type OmniProgressRow } from './progress'

defineProps<{
  open: boolean
  tasks: OmniProgressRow[]
  threadId?: string
  projectId?: string
  busy: boolean
}>()
const emit = defineEmits<{
  select: [task: OmniProgressRow]
}>()
const statusLabels: Record<OmniProgressRow['status'], string> = {
  running: '运行中',
  awaitingConfirmation: '待确认',
  completed: '已完成',
  failed: '执行失败',
}

// #ifdef H5
const heightObservers = new WeakMap<HTMLElement, ResizeObserver>()
// #endif
const vSmoothHeight: ObjectDirective<HTMLElement> = {
  // #ifdef H5
  /** 观察卡片内容高度并同步过渡。
   * @param card 需要随内容调整高度的进度卡片。
   */
  mounted(card) {
    const content = card.firstElementChild

    if (!content || typeof ResizeObserver === 'undefined') {
      return
    }

    // 只测量内容的自然高度，让外层用 CSS 过渡到新高度。
    const measure = () => {
      card.style.setProperty(
        '--omni-task-height',
        content.getBoundingClientRect().height + 'px',
      )
    }
    const observer = new ResizeObserver(measure)

    measure()

    observer.observe(content)

    heightObservers.set(card, observer)
  },
  /** 卡片卸载前移除高度监听。
   * @param card 即将卸载的进度卡片。
   */
  beforeUnmount(card) {
    heightObservers.get(card)?.disconnect()

    heightObservers.delete(card)
  },
  // #endif
}
</script>

<template>
  <MotionPresence
    id="omni-progress-panel"
    :visible="open"
    class="omni-floating-panel omni-progress-panel workspace-surface"
    role="region"
    aria-label="项目进展"
  >
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="omni-floating-title">
      <AppIcon name="queued" :size="14" />
      <text>项目进展</text>
    </view>
    <!-- #ifdef APP-PLUS -->
    <AppScrollView class="omni-progress-scroll" scroll-y @touchmove.stop>
    <!-- #endif -->
    <view class="omni-floating-list">
      <button
        v-for="task in tasks"
        :key="progressRowKey(task)"
        v-smooth-height
        class="omni-task"
        :class="
          task.id === threadId &&
          task.projectId === projectId &&
          'workspace-surface-control workspace-selection-surface'
        "
        role="button"
        data-omni-keyboard
        :tabindex="busy ? -1 : 0"
        :aria-disabled="busy"
        hover-class="none"
        :disabled="busy"
        :aria-current="
          task.id === threadId && task.projectId === projectId
            ? 'true'
            : undefined
        "
        @click="emit('select', task)"
      >
        <view class="omni-task-content">
          <view class="omni-task-line">
            <template v-if="task.projectId">
              <AppIcon name="folder" :size="13" />
              <text class="omni-task-name ellipsis" :title="task.title">{{
                task.title
              }}</text>
            </template>
            <text v-else class="omni-task-kind">小R会话</text>
            <view class="omni-task-status">
              <view
                v-if="task.status === 'running'"
                class="loading-orbit loading-orbit--inline"
                aria-hidden="true"
              />
              <view
                v-else-if="task.status === 'completed'"
                class="omni-task-completed"
                aria-hidden="true"
              />
              <view
                v-else-if="task.status === 'failed'"
                class="omni-task-failed"
                aria-hidden="true"
              />
              <text>{{ statusLabels[task.status] }}</text>
            </view>
          </view>
          <text
            v-if="!task.projectId"
            class="omni-task-name ellipsis"
            :title="task.title"
            >{{ task.title }}</text
          >
          <view class="omni-task-preview">
            <text
              v-if="
                task.projectId &&
                task.conversation &&
                task.conversation !== task.title
              "
              class="omni-task-conversation ellipsis"
              :title="task.conversation"
              >{{ task.conversation }}</text
            >
            <text
              v-if="task.progress"
              class="omni-task-progress"
              :title="task.progress"
              >{{ task.progress }}</text
            >
          </view>
        </view>
      </button>
      <text v-if="!tasks.length" class="omni-menu-note" role="status"
        >暂无运行中的会话</text
      >
    </view>
    <!-- #ifdef APP-PLUS -->
    </AppScrollView>
    <!-- #endif -->
  </MotionPresence>
</template>
