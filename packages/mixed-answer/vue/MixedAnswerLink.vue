<script setup lang="ts">
import { useMixedHost } from './host'

const { AppIcon } = useMixedHost()

defineProps<{ label: string; url: string }>()
const emit = defineEmits<{ link: [url: string] }>()
</script>

<template>
  <button
    class="mixed-link text-button workspace-surface-control"
    hover-class="none"
    role="link"
    tabindex="0"
    :title="url"
    @click="emit('link', url)"
    @keydown.enter.prevent="emit('link', url)"
  >
    <AppIcon name="link" :size="15" />
    <text>{{ label }}</text>
  </button>
</template>

<style scoped>
.mixed-link {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  color: var(--text-link);
  text-align: left;
}

.mixed-link > text {
  overflow-wrap: anywhere;
}
</style>
