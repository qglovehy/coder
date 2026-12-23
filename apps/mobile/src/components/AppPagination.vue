<script setup lang="ts">
import AppIcon from './AppIcon.vue'

defineProps<{
  page: number
  pageCount: number
  disabled?: boolean
}>()
const emit = defineEmits<{ change: [page: number] }>()
</script>

<template>
  <view
    v-if="pageCount > 1"
    class="app-pagination"
    role="navigation"
    aria-label="分页"
  >
    <button
      class="icon-button app-pagination-button"
      hover-class="none"
      aria-label="上一页"
      data-tooltip="上一页"
      :disabled="disabled || page <= 1"
      @click="emit('change', page - 1)"
    >
      <AppIcon class="app-pagination-previous" name="chevron" :size="18" svg />
    </button>

    <text class="app-pagination-position" role="status"
      >第 {{ page }} / {{ pageCount }} 页</text
    >

    <button
      class="icon-button app-pagination-button"
      hover-class="none"
      aria-label="下一页"
      data-tooltip="下一页"
      :disabled="disabled || page >= pageCount"
      @click="emit('change', page + 1)"
    >
      <AppIcon name="chevron" :size="18" svg />
    </button>
  </view>
</template>

<style scoped lang="scss">
.app-pagination {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 0;
}
.app-pagination-button {
  width: 36px;
  min-height: 36px;
}
.app-pagination-button:is(:disabled, [disabled]) :deep(.app-icon) {
  opacity: 0.35;
}
.app-pagination-previous {
  transform: rotate(180deg);
}
.app-pagination-position {
  color: var(--neutral-aa);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
