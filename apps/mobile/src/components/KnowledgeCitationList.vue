<script setup lang="ts">
import { computed } from 'vue'
import type { KnowledgeCitation } from '@coder/protocol/personalKnowledge'

const props = defineProps<{
  citations: KnowledgeCitation[]
  compact?: boolean
}>()
const emit = defineEmits<{ open: [citation: KnowledgeCitation] }>()
const groups = computed(() => {
  const result = new Map<
    string,
    { key: string; title: string; citations: KnowledgeCitation[] }
  >()

  for (const citation of props.citations) {
    const key = JSON.stringify([
      citation.kind,
      citation.origin ?? '',
      citation.id,
      citation.path ?? '',
    ])
    let group = result.get(key)

    if (!group) {
      group = {
        key,
        title:
          citation.origin === 'soul'
            ? '智能体记忆 · ' + citation.title
            : citation.title,
        citations: [],
      }

      result.set(key, group)
    }

    group.citations.push(citation)
  }

  return [...result.values()]
})
</script>

<template>
  <view
    v-if="citations.length"
    class="knowledge-citation-list"
    :class="{ 'knowledge-citation-list-compact': compact }"
    aria-label="引用资料列表"
  >
    <text v-if="compact" class="knowledge-citation-heading"
      >引用资料 · {{ citations.length }} 段</text
    >
    <view
      v-for="group in groups"
      :key="group.key"
      class="knowledge-citation-group"
    >
      <button
        v-if="compact"
        class="knowledge-citation-title text-button"
        hover-class="none"
        @click="emit('open', group.citations[0])"
      >
        {{ group.title }}
      </button>
      <text v-else class="knowledge-citation-title">{{ group.title }}</text>
      <view class="knowledge-citation-items">
        <button
          v-for="(citation, index) in group.citations"
          :key="index"
          class="knowledge-citation text-button"
          hover-class="none"
          :aria-label="'查看引用 [' + citation.number + '] ' + group.title"
          @click="emit('open', citation)"
        >
          <text class="knowledge-citation-number">[{{ citation.number }}]</text>
          <text
            v-if="!compact && citation.excerpt"
            class="knowledge-citation-excerpt"
            >{{ citation.excerpt }}</text
          >
        </button>
      </view>
    </view>
  </view>
</template>

<style scoped>
.knowledge-citation-list {
  min-width: 0;
  text-align: left;
}
.knowledge-citation-group {
  border-top: 1px solid var(--neutral-29);
  text-align: left;
}
.knowledge-citation-title {
  display: block;
  padding: 12px 12px 0;
  text-align: left;
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.knowledge-citation {
  display: flex;
  width: 100%;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  gap: 6px;
  padding: 12px;
  color: var(--neutral-dd);
  text-align: left;
  overflow-wrap: anywhere;
}
.knowledge-citation:not(:disabled):hover,
.knowledge-citation-title:not(:disabled):hover {
  background: transparent;
}
.knowledge-citation-number {
  width: 100%;
  text-align: left;
  font-size: 12px;
  color: var(--neutral-aa);
}
.knowledge-citation-excerpt {
  display: -webkit-box;
  width: 100%;
  text-align: left;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  color: var(--neutral-aa);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-line;
}
.knowledge-citation-list-compact {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
}
.knowledge-citation-heading {
  color: var(--neutral-88);
}
.knowledge-citation-list-compact .knowledge-citation-group,
.knowledge-citation-list-compact .knowledge-citation-items {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  border: 0;
}
.knowledge-citation-list-compact .knowledge-citation-title,
.knowledge-citation-list-compact .knowledge-citation {
  width: auto;
  padding: 2px 0;
  font-size: 12px;
}
</style>
