<script setup lang="ts">
import type { RemoteItem } from '@/types/protocol'
import MessageCopyButton from './MessageCopyButton.vue'

defineProps<{
  item: RemoteItem
  projectId: string
  threadId: string
  original: boolean
}>()

defineEmits<{ toggle: [] }>()
</script>
<template>
  <view class="message-actions mixed-message-actions">
    <button
      class="text-button toggle-presentation"
      hover-class="none"
      @click="$emit('toggle')"
    >
      {{ original ? '查看混排' : '查看原文' }}
    </button>
    <MessageCopyButton
      :project-id="projectId"
      :thread-id="threadId"
      :item="item"
    />
  </view>
</template>
<style scoped>
.mixed-message-actions {
  display: flex;
  align-self: flex-start;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  margin-top: 4px;
  font-size: 12px;
}
.toggle-presentation {
  margin: 0;
}
</style>
