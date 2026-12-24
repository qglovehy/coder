<script setup lang="ts">
defineProps<{
  traffic: { download: string; upload: string } | null
  stacked?: boolean
}>()
const emit = defineEmits<{ open: [] }>()
</script>

<template>
  <button
    type="button"
    class="desktop-network"
    :class="{ 'desktop-network-stacked': stacked }"
    aria-label="查看上下行网速"
    aria-haspopup="dialog"
    hover-class="none"
    @click="emit('open')"
  >
    <text class="desktop-network-down">↓ {{ traffic?.download ?? '—' }}</text>
    <text class="desktop-network-up">↑ {{ traffic?.upload ?? '—' }}</text>
  </button>
</template>

<style scoped>
.desktop-network {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 6px;
  flex: none;
  min-height: 24px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  transform: translateY(-2px);
}

.desktop-network-stacked {
  flex-direction: column;
  align-items: flex-start;
  gap: 0;
  min-width: 78px;
  line-height: 16px;
}

.desktop-network-down {
  color: var(--quota-full);
}

.desktop-network-up {
  color: var(--quota-mid);
}
</style>
