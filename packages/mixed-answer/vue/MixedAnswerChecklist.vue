<script setup lang="ts">
defineProps<{ items: readonly { text: string; checked: boolean }[] }>()
</script>

<template>
  <view class="answer-checklist workspace-surface-control" role="list" aria-label="检查清单">
    <view
      v-for="(item, index) in items"
      :key="index"
      class="answer-checklist-item"
      role="listitem"
    >
      <text
        class="answer-checklist-mark"
        :class="{ checked: item.checked }"
        aria-hidden="true"
      >
        {{ item.checked ? '✓' : '○' }}
      </text>
      <text selectable>{{ item.text }}</text>
    </view>
  </view>
</template>

<style scoped>
.answer-checklist {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.answer-checklist-item {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr);
  align-items: start;
  gap: 8px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.answer-checklist-mark {
  color: var(--neutral-88);
  text-align: center;
}

.answer-checklist-mark.checked {
  color: var(--toast-success-text, currentColor);
}
</style>
