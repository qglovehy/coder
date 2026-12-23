<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'

defineProps<{ disabled: boolean; sending?: boolean }>()
const emit = defineEmits<{ send: [] }>()
</script>

<template>
  <button
    class="queue-steer-all workspace-surface-control"
    hover-class="none"
    role="button"
    :disabled="disabled"
    @click.stop="emit('send')"
  >
    <AppIcon name="steer" :size="16" />
    <text>{{ sending ? '正在发送引导…' : '发送全部引导' }}</text>
  </button>
</template>

<style scoped>
.queue-steer-all {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 30px;
  margin: 0;
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--surface-model);
  color: var(--neutral-dd);
  font-size: 12px;
  white-space: nowrap;
  pointer-events: auto;
}

.queue-steer-all:hover:not(:disabled) {
  background: var(--hover-08);
}

.queue-steer-all:disabled {
  opacity: 0.4;
}
</style>
