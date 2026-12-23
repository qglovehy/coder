<script setup lang="ts">
import AppIcon from './AppIcon.vue'

defineProps<{ loading: boolean; disabled?: boolean; label: string }>()
const emit = defineEmits<{ refresh: [] }>()
</script>

<template>
  <button
    hover-class="none"
    class="icon-button refresh-button"
    :disabled="loading || disabled"
    :aria-label="label"
    :aria-busy="loading"
    @click="emit('refresh')"
  >
    <AppIcon name="refresh" :size="16" :class="{ spinning: loading }" />
  </button>
</template>

<style scoped lang="scss">
.refresh-button {
  background: var(--transparent) !important;
}
.spinning {
  animation: spin 900ms linear infinite;
}
</style>
