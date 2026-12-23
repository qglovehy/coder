<script setup lang="ts">
defineProps<{ time: string; text: string }>()
</script>
<template>
  <view class="mixed-reminder workspace-surface-control">
    <view class="meta"
      ><text>提醒草稿</text><text selectable>{{ time }}</text></view
    >
    <text selectable>{{ text }}</text>
  </view>
</template>
<style scoped>
.mixed-reminder {
  display: grid;
  gap: 6px;
  border-left: 3px solid var(--control-accent, currentColor);
  background: var(--surface-raised, transparent);
  padding: 12px 16px;
  border-radius: var(--radius-8, 0.5rem);
  overflow-wrap: anywhere;
}
.meta {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 13px;
  color: var(--neutral-aa, currentColor);
}
</style>
