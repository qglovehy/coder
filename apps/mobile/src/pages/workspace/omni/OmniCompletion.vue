<script lang="ts">
import type { CompletedConversation } from '@/store/project'
import type { AssistantCompletionNotice } from '../components/assistant/useAssistant'

export type OmniCompletionNotice =
  CompletedConversation | AssistantCompletionNotice
</script>

<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'
import { computed, shallowRef, watch } from 'vue'

const props = defineProps<{
  notices: OmniCompletionNotice[]
  busy: boolean
  liquidGlass?: boolean
}>()

defineEmits<{
  open: [notice: OmniCompletionNotice]
  dismiss: [notice: OmniCompletionNotice]
}>()

const exitDuration = 260
const rendered = shallowRef(new Map<string, OmniCompletionNotice>())
const active = computed(
  () =>
    new Map<string, OmniCompletionNotice>(
      props.notices.map((notice) => [
        'session' in notice
          ? 'assistant:' + notice.revision
          : 'thread:' + notice.threadId,
        notice,
      ]),
    ),
)

watch(
  active,
  (notices, _previous, onCleanup) => {
    const next = new Map(
      [...notices].filter(([key]) => !rendered.value.has(key)),
    )

    for (const [key, notice] of rendered.value) {
      next.set(key, notices.get(key) ?? notice)
    }

    rendered.value = next

    if (next.size > notices.size) {
      const timer = setTimeout(() => {
        rendered.value = notices
      }, exitDuration)

      onCleanup(() => clearTimeout(timer))
    }
  },
  { immediate: true },
)
</script>

<template>
  <view
    class="omni-completions"
    :style="{ '--omni-completion-exit': exitDuration + 'ms' }"
    aria-live="polite"
  >
    <view
      v-for="[key, notice] in rendered"
      :key="key"
      class="omni-completion"
      :class="{ 'is-leaving': !active.has(key), 'liquid-glass': liquidGlass }"
      :aria-hidden="!active.has(key)"
      :inert="!active.has(key) || undefined"
    >
      <button
        class="omni-completion-open"
        role="button"
        data-omni-keyboard
        :tabindex="busy || !active.has(key) ? -1 : 0"
        :disabled="busy || !active.has(key)"
        :aria-label="
          ('session' in notice ? '查看已完成小R会话 ' : '查看已完成会话 ') +
          notice.title
        "
        hover-class="none"
        @click="$emit('open', notice)"
      >
        <view class="omni-completion-icon"
          ><AppIcon name="check" :size="15"
        /></view>
        <view class="omni-completion-copy">
          <text>{{
            'session' in notice ? '小R会话已完成' : '会话已完成'
          }}</text>
          <text class="omni-completion-name" :title="notice.title">{{
            notice.title
          }}</text>
        </view>
      </button>
      <button
        class="omni-completion-close"
        role="button"
        data-omni-keyboard
        :tabindex="active.has(key) ? 0 : -1"
        :disabled="!active.has(key)"
        :aria-label="'关闭完成提示 ' + notice.title"
        hover-class="none"
        @click="$emit('dismiss', notice)"
      >
        <AppIcon name="close" :size="16" />
      </button>
    </view>
  </view>
</template>
