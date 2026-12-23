<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'

defineProps<{
  saved: boolean
  saving: boolean
  reading: boolean
  disabled: boolean
}>()

defineEmits<{ toggle: [] }>()
</script>

<template>
  <button
    class="turn-knowledge-button workspace-surface-control"
    hover-class="none"
    role="button"
    :disabled="disabled"
    :tabindex="disabled ? -1 : 0"
    @click="$emit('toggle')"
    @keydown.enter.prevent="$emit('toggle')"
    @keydown.space.prevent="$emit('toggle')"
  >
    <AppIcon :name="saved ? 'check-bold' : 'folder-plus'" :size="15" />
    <text>{{
      saving
        ? '处理中…'
        : reading
          ? '检查中…'
          : saved
            ? '取消添加'
            : '添加到资料库'
    }}</text>
  </button>
</template>

<style scoped>
.turn-knowledge-button {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  margin: 0;
  padding: 0 8px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-pill);
  background: var(--surface-input);
  color: var(--neutral-bb);
  font-size: 12px;
  line-height: 18px;
}
@media (hover: hover) and (pointer: fine) {
  .turn-knowledge-button:not([disabled]):hover {
    border-color: var(--neutral-66);
    background: var(--surface-input);
    color: var(--neutral-e8);
  }
}
@media (pointer: coarse) {
  .turn-knowledge-button {
    min-height: 32px;
  }
}
.turn-knowledge-button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.turn-knowledge-button:disabled {
  opacity: 0.55;
}
</style>
