<script setup lang="ts">
import MarkdownContent from '@/components/MarkdownContent.vue'
import {
  knowledgeCategories,
  type KnowledgeFinding,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'

defineProps<{
  findings: KnowledgeFinding[]
  sources: KnowledgeSource[]
  disabled: boolean
}>()
const emit = defineEmits<{ source: [id: string]; link: [url: string] }>()
</script>

<template>
  <view
    v-for="finding in findings"
    :key="finding.category"
    class="knowledge-form"
  >
    <text class="knowledge-subtitle">{{
      knowledgeCategories[finding.category]
    }}</text>
    <MarkdownContent
      :source="finding.markdown"
      document-emphasis
      compact
      hide-webpage-action
      @link="emit('link', $event)"
    />
    <view class="knowledge-actions">
      <button
        v-for="id in finding.sources"
        :key="id"
        class="knowledge-entry"
        hover-class="none"
        :disabled="disabled"
        @click="emit('source', id)"
      >
        查看依据 · {{ sources.find((source) => source.id === id)?.title || id }}
      </button>
    </view>
  </view>
</template>
