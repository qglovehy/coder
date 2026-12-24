<script setup lang="ts">
withDefaults(
  defineProps<{ message?: string; compact?: boolean; error?: Error }>(),
  { message: '正在加载…', error: undefined },
)
</script>

<template>
  <view
    class="app-loading-state"
    :class="{ compact }"
    :role="error ? 'alert' : 'status'"
  >
    <view
      v-if="!error"
      class="loading-orbit loading-orbit--inline"
      aria-hidden="true"
    />
    <text>{{ error ? '加载失败，请刷新页面后重试。' : message }}</text>
  </view>
</template>

<style scoped>
.app-loading-state {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 48px;
  padding: 8px 12px;
  color: var(--neutral-aa);
  font-size: 13px;
  text-align: center;
}

.app-loading-state.compact {
  flex: none;
  justify-content: flex-start;
  min-height: 32px;
}
</style>
