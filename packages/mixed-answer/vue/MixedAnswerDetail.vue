<script setup lang="ts">
defineProps<{ items: readonly { label: string; value: string }[] }>()
</script>

<template>
  <view class="answer-detail workspace-surface-control" role="list" aria-label="详情">
    <view
      v-for="({ label, value }, index) in items"
      :key="index"
      class="answer-detail-row"
      role="listitem"
    >
      <text class="answer-detail-label">{{ label }}</text>
      <text class="answer-detail-value" selectable>{{ value }}</text>
    </view>
  </view>
</template>

<style scoped>
.answer-detail {
  min-width: 0;
  border-radius: var(--radius-10);
  line-height: 1.55;
}

.answer-detail-row {
  display: grid;
  grid-template-columns: minmax(0, 32%) minmax(0, 1fr);
  gap: 10px;
  padding: 8px 12px;
  overflow-wrap: anywhere;
}

.answer-detail-row + .answer-detail-row {
  border-top: 1px solid var(--hover-08);
}

.answer-detail-label {
  color: var(--neutral-aa);
}

.answer-detail-value {
  color: var(--neutral-ee);
  white-space: pre-wrap;
}

@media (max-width: 420px) {
  .answer-detail-row {
    grid-template-columns: minmax(0, 30%) minmax(0, 1fr);
    gap: 8px;
  }
}
</style>
