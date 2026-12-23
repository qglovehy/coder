<script setup lang="ts">
import type { MixedStatusTone } from '../src/mixedAnswer'

defineProps<{ label: string; tone: MixedStatusTone }>()
</script>

<template>
  <view class="answer-status workspace-surface-control" :class="'answer-status-' + tone">
    <text class="answer-status-dot" aria-hidden="true" />
    <text selectable>{{ label }}</text>
  </view>
</template>

<style scoped>
.answer-status {
  display: inline-flex;
  align-items: baseline;
  justify-self: start;
  gap: 6px;
  max-width: 100%;
  padding: 2px 9px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
  background: var(--surface-raised);
  color: var(--neutral-aa);
  line-height: 1.5;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.answer-status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--radius-circle);
  background: currentColor;
}

.answer-status-success {
  color: var(--status-online);
}

.answer-status-warning {
  color: var(--status-offline);
}

.answer-status-danger {
  color: var(--text-error);
}
</style>
