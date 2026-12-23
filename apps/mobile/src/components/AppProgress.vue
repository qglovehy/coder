<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  label: string
  value: number
  total: number
  unit?: string | null
}>()
const percent = computed(() =>
  props.total > 0
    ? Math.max(0, Math.min(100, Math.round((props.value / props.total) * 100)))
    : 0,
)
</script>

<template>
  <view class="app-progress">
    <view class="app-progress-label">
      <text selectable>{{ label }}</text>
      <text selectable
        >{{ value }} / {{ total }}{{ unit ? ' ' + unit : '' }}</text
      >
    </view>

    <view
      class="app-progress-track"
      role="progressbar"
      :aria-label="label"
      :aria-valuenow="percent"
      :aria-valuetext="percent + '%'"
    >
      <view class="app-progress-fill" :style="{ width: percent + '%' }" />
    </view>
  </view>
</template>

<style scoped>
.app-progress {
  display: grid;
  gap: 6px;
  font-size: 13px;
}
.app-progress-label {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 12px;
  font-variant-numeric: tabular-nums;
}
.app-progress-track {
  height: 6px;
  border-radius: var(--radius-6);
  background: var(--neutral-33);
}
.app-progress-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--control-accent);
}
</style>
