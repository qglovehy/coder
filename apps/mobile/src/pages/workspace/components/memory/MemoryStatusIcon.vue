<script setup lang="ts">
withDefaults(defineProps<{ level?: string; size?: number }>(), {
  level: '',
  size: 20,
})
</script>

<template>
  <view
    class="memory-symbol"
    :class="level"
    :style="{ width: size + 'px', height: size + 'px' }"
    aria-hidden="true"
  />
</template>

<style scoped>
.memory-symbol {
  position: relative;
  flex: none;
}
.memory-symbol::before,
.memory-symbol::after {
  position: absolute;
  content: '';
}
.memory-symbol::before {
  inset: 0;
  background: var(--neutral-ff);
  mask: url('/static/icons/memory-status.svg') center / contain no-repeat;
}
.memory-symbol::after {
  inset: 45% 35%;
  border-radius: var(--radius-pill);
  background: var(--neutral-aa);
}
.memory-symbol.normal::after {
  background: var(--quota-full);
}
.memory-symbol.warning::after {
  background: var(--toast-warning-text);
}
.memory-symbol.critical::after {
  background: var(--toast-error-text);
}
</style>
