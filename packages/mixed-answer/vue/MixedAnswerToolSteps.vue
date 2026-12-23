<script setup lang="ts">
import { toolStepLabels, type MixedToolStep } from '../src/mixedAnswer'

defineProps<{ items: MixedToolStep[] }>()
</script>
<template>
  <view class="mixed-tool-steps workspace-surface-control" role="list" aria-label="工具步骤">
    <view
      v-for="(item, index) in items"
      :key="index"
      class="mixed-tool-step"
      role="listitem"
    >
      <text class="state" :class="item.state">{{
        toolStepLabels[item.state]
      }}</text>
      <view class="description"
        ><text selectable>{{ item.label }}</text
        ><text v-if="item.detail" class="detail" selectable>{{
          item.detail
        }}</text></view
      >
    </view></view
  >
</template>
<style scoped>
.mixed-tool-steps {
  border: 1px solid var(--neutral-33, currentColor);
  border-radius: var(--radius-12, 0.75rem);
  padding: 0 14px;
  font-size: 14px;
}
.mixed-tool-step {
  display: flex;
  align-items: baseline;
  gap: 14px;
  padding: 10px 0;
  line-height: 1.5;
}
.mixed-tool-step + .mixed-tool-step {
  border-top: 1px solid var(--neutral-33, currentColor);
}
.description {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
}
.state {
  flex: none;
  font-size: 13px;
}
.verified {
  color: var(--toast-success-text, currentColor);
}
.running {
  color: var(--control-accent, currentColor);
}
.failed {
  color: var(--text-error, currentColor);
}
.detail {
  font-size: 12px;
  color: var(--neutral-aa, currentColor);
  margin-top: 3px;
}
</style>
