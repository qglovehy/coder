<script setup lang="ts">
import { computed } from 'vue'
import type { RemoteMemory } from '@coder/protocol/computerMemory'
import { computerResourceLabels } from './computerResourceLabels'
import MemoryStatusIcon from './MemoryStatusIcon.vue'

const props = defineProps<{
  snapshot: RemoteMemory | null
  compact: boolean
}>()

const emit = defineEmits<{ open: [] }>()
const current = computed(() => props.snapshot?.host ?? props.snapshot)
const resourceLabel = computed(() =>
  props.snapshot?.scope === 'container'
    ? current.value?.scope === 'host'
      ? '服务器资源'
      : '容器资源'
    : '电脑资源',
)
const labels = computed(() => computerResourceLabels(current.value))
</script>

<template>
  <button
    hover-class="none"
    class="icon-button header-metric-button computer-memory"
    :class="[
      {
        'header-metric-icon': compact,
      },
      labels.level && 'memory-' + labels.level,
    ]"
    :aria-label="'查看' + resourceLabel + ' · 内存 ' + labels.usage"
    :data-tooltip="resourceLabel"
    @click="emit('open')"
  >
    <MemoryStatusIcon :level="labels.level" />

    <text v-if="!compact" class="memory-usage">{{ labels.usage }}</text>
  </button>
</template>

<style scoped>
.memory-usage {
  flex: none;
  width: 4.75ch;
  color: var(--neutral-aa);
  font-size: 12px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-align: left;
}
.memory-normal .memory-usage {
  color: var(--quota-full);
}
.memory-warning .memory-usage {
  color: var(--toast-warning-text);
}
.memory-critical .memory-usage {
  color: var(--toast-error-text);
}
</style>
