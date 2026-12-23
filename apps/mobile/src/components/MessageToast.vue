<script setup lang="ts">
import { onBeforeUnmount } from 'vue'
import AppIcon from './AppIcon.vue'
import { message, messageNotice } from '../services/message'

onBeforeUnmount(() => {
  message.close()
})
</script>

<template>
  <view v-if="messageNotice" class="message-layer">
    <view
      :key="messageNotice.id"
      class="message-toast"
      :class="messageNotice.type"
      :role="messageNotice.type === 'error' ? 'alert' : 'status'"
      :aria-live="messageNotice.type === 'error' ? 'assertive' : 'polite'"
    >
      <view class="message-status" aria-hidden="true">
        <view v-if="messageNotice.type === 'success'" class="message-check" />

        <text v-else>{{ messageNotice.type === 'info' ? 'i' : '!' }}</text>
      </view>

      <text class="message-text">{{ messageNotice.text }}</text>

      <button
        hover-class="none"
        class="message-close"
        aria-label="关闭提示"
        @click="message.close(messageNotice.id)"
      >
        <AppIcon name="close" :size="12" />
      </button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.message-layer {
  position: fixed;
  top: calc(var(--safe-inset-top, 0px) + 12px);
  left: 0;
  right: 0;
  z-index: 200;
  display: flex;
  justify-content: center;
  box-sizing: border-box;
  padding: 0 calc(var(--safe-inset-right, 0px) + 12px) 0
    calc(var(--safe-inset-left, 0px) + 12px);
  pointer-events: none;
}
.message-toast {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 40px;
  max-width: min(420px, 100%);
  max-height: calc(
    var(--viewport-height, 100vh) - var(--safe-inset-top, 0px) - var(
        --safe-inset-bottom,
        0px
      ) -
      24px
  );
  overflow-y: auto;
  padding: 7px 10px 7px 16px;
  border: 1px solid;
  border-radius: var(--radius-12);
  box-sizing: border-box;
  pointer-events: auto;
  animation: message-enter 160ms ease-out;
}
.success {
  color: var(--toast-success-text);
  background: var(--toast-success-background);
  border-color: var(--toast-success-border);
}
.error {
  color: var(--toast-error-text);
  background: var(--toast-error-background);
  border-color: var(--toast-error-border);
}
.warning {
  color: var(--toast-warning-text);
  background: var(--toast-warning-background);
  border-color: var(--toast-warning-border);
}
.info {
  color: var(--toast-info-text);
  background: var(--toast-info-background);
  border-color: var(--toast-info-border);
}
.message-status {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 13px;
  height: 13px;
  border: 1px solid currentColor;
  border-radius: var(--radius-circle);
  font-size: 10px;
  line-height: 1;
}
.message-check {
  width: 4px;
  height: 6px;
  margin-top: -2px;
  border-right: 1px solid currentColor;
  border-bottom: 1px solid currentColor;
  transform: rotate(40deg);
}
.message-text {
  min-width: 0;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.6;
  white-space: normal;
  overflow-wrap: anywhere;
}
.message-close {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 26px;
  height: 26px;
  margin-left: auto;
  border-radius: var(--radius-6);
}
@keyframes message-enter {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .message-toast {
    animation: none;
  }
}
</style>
