<script setup lang="ts">
defineProps<{ width: number }>()
const emit = defineEmits<{
  begin: [event: { clientX?: number; touches?: ArrayLike<{ clientX: number }> }]
  move: [event: { touches?: ArrayLike<{ clientX: number }> }]
  finish: []
  keydown: [event: KeyboardEvent]
}>()
</script>

<template>
  <!-- #ifdef H5 -->
  <component
    :is="'div'"
    class="sidebar-resizer"
    role="separator"
    tabindex="0"
    aria-label="调整项目侧栏宽度"
    aria-orientation="vertical"
    :aria-valuenow="Math.round(width)"
    @pointerdown="emit('begin', $event)"
    @keydown="emit('keydown', $event)"
  />
  <!-- #endif -->

  <!-- #ifndef H5 -->
  <view
    class="sidebar-resizer"
    @touchstart.stop.prevent="emit('begin', $event)"
    @touchmove.stop.prevent="emit('move', $event)"
    @touchend="emit('finish')"
    @touchcancel="emit('finish')"
  />
  <!-- #endif -->
</template>
