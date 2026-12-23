<script setup lang="ts">
import type { KnowledgeDocument } from '@coder/protocol/personalKnowledge'
import AppIcon from '@/components/AppIcon.vue'

defineProps<{
  documents: KnowledgeDocument[]
  disabled: boolean
  canDelete?: boolean
}>()
const emit = defineEmits<{
  preview: [id: string]
  remove: [id: string, title: string]
}>()
</script>

<template>
  <view
    v-for="entry in documents"
    :key="entry.id"
    class="knowledge-row"
    :class="{ 'knowledge-preview-row': !disabled }"
    @click="!disabled && emit('preview', entry.id)"
  >
    <button
      class="knowledge-entry"
      hover-class="none"
      :disabled="disabled"
      @click.stop="emit('preview', entry.id)"
    >
      {{ entry.title }}
    </button>
    <view class="knowledge-actions knowledge-document-actions">
      <text class="knowledge-muted">{{ entry.date.slice(0, 10) }}</text>
      <button
        v-if="canDelete"
        class="knowledge-document-delete"
        hover-class="none"
        title="删除"
        :aria-label="'删除条目：' + entry.title"
        :disabled="disabled"
        @click.stop="emit('remove', entry.id, entry.title)"
      >
        <AppIcon name="trash" :size="17" svg />
      </button>
    </view>
  </view>
</template>
