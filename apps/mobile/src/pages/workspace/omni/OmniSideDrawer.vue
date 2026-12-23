<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'
import MotionPresence from '@/components/MotionPresence.vue'

defineProps<{ open: boolean; label: string; icon: string }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <MotionPresence
    :visible="open"
    class="omni-floating-panel omni-history workspace-surface"
    role="region"
    :aria-label="label"
  >
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="omni-floating-title omni-history-header">
      <AppIcon :name="icon" :size="14" />
      <text>{{ label }}</text>
      <button
        class="omni-header-button"
        hover-class="none"
        role="button"
        data-omni-keyboard
        tabindex="0"
        :aria-label="'关闭' + label"
        @click="emit('close')"
      >
        <AppIcon name="close" :size="16" />
      </button>
    </view>
    <slot />
  </MotionPresence>
</template>
