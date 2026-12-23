<script setup lang="ts">
import AppIcon from './AppIcon.vue'
import { usePresence } from '../composables/usePresence'

const props = defineProps<{
  visible: boolean
  label: string
  error?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const { rendered, shown } = usePresence(() => props.visible, 240)
</script>

<template>
  <view v-if="rendered" class="viewport-notice" :class="{ shown }">
    <view
      class="viewport-notice-panel"
      :aria-hidden="!visible"
      :inert="!visible || undefined"
    >
      <button
        class="viewport-notice-close"
        hover-class="none"
        :aria-label="'关闭' + label"
        @click="emit('close')"
      >
        <AppIcon name="close" :size="14" />
      </button>

      <view :role="error ? 'alert' : 'status'" class="viewport-notice-content">
        <slot />
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.viewport-notice {
  position: fixed;
  right: 0;
  bottom: calc(var(--safe-inset-bottom, 0px) + 76px);
  z-index: 150;
  width: min(322px, calc(100% - 20px));
  overflow: hidden;
  overflow: clip;
  pointer-events: none;
}
.viewport-notice-panel {
  position: relative;
  min-height: 68px;
  box-sizing: border-box;
  margin-right: calc(var(--safe-inset-right, 0px) + 12px);
  padding: 12px 38px 12px 14px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-12);
  background: var(--surface-dialog);
  color: var(--neutral-ee);
  opacity: 0;
  transform: translateX(100%);
  transition:
    opacity 180ms ease,
    transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.viewport-notice.shown .viewport-notice-panel {
  opacity: 1;
  transform: translateX(0);
  pointer-events: auto;
}
.viewport-notice-content {
  min-height: 42px;
  display: flex;
  align-items: center;
}
.viewport-notice-close {
  position: absolute;
  top: 5px;
  right: 5px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: var(--radius-6);
  color: var(--neutral-99);
}
.viewport-notice-close:hover {
  background: var(--hover-08);
}
@media (max-width: 640px) {
  .viewport-notice {
    bottom: calc(var(--safe-inset-bottom, 0px) + 132px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .viewport-notice-panel {
    transition: none;
  }
}
</style>
