<script setup lang="ts">
import type { MixedMetricItem } from '../src/mixedAnswer'

defineProps<{ items: MixedMetricItem[] }>()
</script>

<template>
  <view class="answer-metrics">
    <view v-for="item in items" :key="item.label" class="answer-metric workspace-surface-control">
      <text class="answer-metric-label">{{ item.label }}</text>
      <view class="answer-metric-result">
        <text class="answer-metric-value" selectable>{{ item.value }}</text>
        <text v-if="item.unit" class="answer-metric-unit">{{ item.unit }}</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
.answer-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: 8px;
  min-width: 0;
}

.answer-metric {
  display: grid;
  gap: 4px;
  min-width: 0;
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
  font-size: 22px;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
  line-height: 1.25;
}
</style>
