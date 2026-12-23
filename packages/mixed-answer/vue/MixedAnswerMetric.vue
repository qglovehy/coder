<script setup lang="ts">
defineProps<{ label: string; value: string | number; unit: string | null }>()
</script>

<template>
  <view class="answer-metric workspace-surface-control">
    <text class="answer-metric-label">{{ label }}</text>
    <view class="answer-metric-result">
      <text class="answer-metric-value" selectable>{{ value }}</text>
      <text v-if="unit" class="answer-metric-unit">{{ unit }}</text>
    </view>
  </view>
</template>

<style scoped>
.answer-metric {
  display: grid;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
  background: var(--surface-raised);
  overflow-wrap: anywhere;
}

.answer-metric-label,
.answer-metric-unit {
  color: var(--neutral-aa);
  font-size: 13px;
}

.answer-metric-result {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.answer-metric-value {
  min-width: 0;
  color: var(--neutral-dd);
  font-size: 25px;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
  line-height: 1.25;
}
</style>
