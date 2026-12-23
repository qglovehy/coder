<script setup lang="ts">
withDefaults(
  defineProps<{
    title: string
    tone?: 'info' | 'success' | 'warning' | 'danger'
  }>(),
  { tone: 'info' },
)
</script>

<template>
  <view class="app-notice" :class="'tone-' + tone" role="note">
    <text class="app-notice-title" selectable>{{ title }}</text>
    <slot />
  </view>
</template>

<style scoped>
.app-notice {
  --notice-accent: var(--control-accent);
  display: grid;
  gap: 4px;
  padding: 9px 12px;
  border-inline-start: 3px solid var(--notice-accent);
  border-radius: var(--radius-6);
  background: var(--surface-raised);
  font-size: 14px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tone-success {
  --notice-accent: var(--status-online);
}
.tone-warning {
  --notice-accent: var(--status-offline);
}
.tone-danger {
  --notice-accent: var(--text-error);
}
.app-notice-title {
  font-weight: 650;
}
</style>
