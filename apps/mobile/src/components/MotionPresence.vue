<script setup lang="ts">
import { usePresence } from '../composables/usePresence'

const props = defineProps<{ visible: boolean }>()
const { rendered, shown } = usePresence(() => props.visible)
</script>

<template>
  <view
    v-if="rendered"
    class="motion-presence"
    :class="{ shown }"
    :aria-hidden="!visible"
    :inert="!visible || undefined"
    @touchmove.stop
  >
    <slot />
  </view>
</template>

<style scoped>
.motion-presence {
  opacity: 0;
  pointer-events: none;
  transition: opacity 180ms ease;
}
.motion-presence.shown {
  opacity: 1;
  pointer-events: auto;
}
.motion-presence :deep(.dialog-surface) {
  transform: translateY(8px) scale(0.98);
  transition: transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.motion-presence.shown :deep(.dialog-surface) {
  transform: translateY(0) scale(1);
}
@media (prefers-reduced-motion: reduce) {
  .motion-presence,
  .motion-presence :deep(.dialog-surface) {
    transition: none;
  }
}
</style>
