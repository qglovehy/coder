<script setup lang="ts">
import { computed } from 'vue'
import type { MixedAllocationItem } from '../src/mixedAnswer'
import { mixedAllocationValue } from '../src/mixedAnswerMarkdown'

const props = defineProps<{
  unit: string | null
  items: MixedAllocationItem[]
}>()
const total = computed(() =>
  props.items.reduce((sum, item) => sum + item.value, 0),
)
const largest = computed(() =>
  Math.max(...props.items.map(({ value }) => value)),
)
const colors = [
  '--status-online',
  '--control-accent',
  '--plugin-switch-accent',
  '--text-warning',
  '--neutral-98',
]
</script>

<template>
  <view class="answer-allocation workspace-surface-control" aria-label="分配">
    <view class="answer-allocation-items" role="list">
      <view
        v-for="(item, index) in items"
        :key="index"
        class="answer-allocation-item"
        role="listitem"
      >
        <view class="answer-allocation-row">
          <text selectable>{{ item.label }}</text>
          <text selectable>{{ mixedAllocationValue(item.value, unit) }}</text>
        </view>
        <view class="answer-allocation-track" aria-hidden="true">
          <view
            class="answer-allocation-bar"
            :style="{
              width: (largest ? (item.value / largest) * 100 : 0) + '%',
              backgroundColor:
                'var(' +
                colors[index % colors.length] +
                ', var(--control-accent))',
            }"
          />
        </view>
      </view>
    </view>
    <view class="answer-allocation-row answer-allocation-total">
      <text>合计</text>
      <text selectable>{{ mixedAllocationValue(total, unit) }}</text>
    </view>
  </view>
</template>

<style scoped>
.answer-allocation {
  display: grid;
  gap: 14px;
  padding: 13px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
  background: var(--surface-raised);
}

.answer-allocation-items {
  display: grid;
  gap: 10px;
}

.answer-allocation-item {
  display: grid;
  gap: 4px;
}

.answer-allocation-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, auto);
  gap: 8px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.answer-allocation-row > :last-child {
  max-width: 110px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.answer-allocation-track,
.answer-allocation-bar {
  display: block;
  height: 7px;
  border-radius: var(--radius-10);
}

.answer-allocation-track {
  background: var(--neutral-27);
}

.answer-allocation-total {
  padding-top: 10px;
  border-top: 1px solid var(--neutral-33);
  font-weight: 650;
}
</style>
