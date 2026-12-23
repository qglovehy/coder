<script setup lang="ts">
import AppViewportNotice from '@/components/AppViewportNotice.vue'

defineProps<{
  visible: boolean
  status: { text: string; working: boolean; error?: boolean } | null
}>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <AppViewportNotice
    :visible="visible"
    label="记忆提示"
    :error="status?.error"
    @close="emit('close')"
  >
    <view v-if="status" class="soul-notice" :class="{ failed: status.error }">
      <view
        class="soul-indicator"
        :class="{ working: status.working }"
        aria-hidden="true"
      >
        <view class="soul-bar" />
        <view class="soul-bar" />
        <view class="soul-bar" />
      </view>

      <text>{{ status.text }}</text>
    </view>
  </AppViewportNotice>
</template>

<style scoped lang="scss">
.soul-notice {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  font-weight: 600;
}
.soul-indicator {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  width: 32px;
  height: 32px;
  padding: 6px;
  border-radius: var(--radius-9);
  box-sizing: border-box;
  color: var(--control-accent);
  background: color-mix(in srgb, currentColor 16%, transparent);
}
.soul-bar {
  height: 3px;
  border-radius: var(--radius-pill);
  background: currentColor;
  opacity: 0.7;
}
.soul-indicator.working .soul-bar {
  transform-origin: left;
  animation: soul-scan 950ms ease-in-out infinite;
}
.soul-indicator.working .soul-bar:nth-child(2) {
  animation-delay: 110ms;
}
.soul-indicator.working .soul-bar:nth-child(3) {
  animation-delay: 220ms;
}
.soul-notice.failed .soul-indicator {
  color: var(--toast-error-text);
}
@keyframes soul-scan {
  0%,
  100% {
    transform: scaleX(0.3);
    opacity: 0.4;
  }
  50% {
    transform: scaleX(1);
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .soul-indicator.working .soul-bar {
    animation: none;
  }
}
</style>
