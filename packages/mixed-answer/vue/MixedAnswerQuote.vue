<script setup lang="ts">
defineProps<{ text: string; attribution: string | null }>()
</script>

<template>
  <view class="mixed-quote workspace-surface-control" role="blockquote">
    <text class="mixed-quote-text" selectable>{{ text }}</text>
    <text v-if="attribution" class="mixed-quote-source"
      >— {{ attribution }}</text
    >
  </view>
</template>

<style scoped>
.mixed-quote {
  display: grid;
  gap: 5px;
  border-inline-start: 2px solid var(--neutral-55);
  padding-inline-start: 12px;
  line-height: 1.65;
}

.mixed-quote-text {
  white-space: pre-wrap;
}

.mixed-quote-source {
  font-size: 13px;
  color: var(--neutral-aa);
}
</style>
