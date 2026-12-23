<script setup lang="ts" generic="Value extends string">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  modelValue: Value
  options: readonly { value: Value; label: string; icon?: string }[]
  label: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: Value] }>()
const selectedIndex = computed(() =>
  props.options.findIndex((option) => option.value === props.modelValue),
)
const indicatorStyle = computed(() => ({
  width: 100 / Math.max(1, props.options.length) + '%',
  transform: 'translateX(' + Math.max(0, selectedIndex.value) * 100 + '%)',
}))

/** 更新选中项，已选中或控件禁用时不重复提交。
 * @param value 用户点击的分段值。
 */
function select(value: Value) {
  if (!props.disabled && value !== props.modelValue) {
    emit('update:modelValue', value)
  }
}
</script>

<template>
  <view
    class="app-segmented-control workspace-surface-control"
    role="group"
    :aria-label="label"
  >
    <view class="segment-track" aria-hidden="true">
      <view
        v-if="selectedIndex >= 0"
        class="segment-indicator workspace-surface-control workspace-selection-surface"
        :style="indicatorStyle"
      />
    </view>

    <button
      v-for="option in options"
      :key="option.value"
      hover-class="none"
      class="segment-option"
      :class="{ selected: modelValue === option.value }"
      :disabled="disabled"
      role="button"
      :tabindex="disabled ? -1 : 0"
      :aria-label="option.label"
      :aria-pressed="modelValue === option.value"
      @click="select(option.value)"
      @keydown.enter.prevent="select(option.value)"
      @keydown.space.prevent="select(option.value)"
    >
      <AppIcon v-if="option.icon" :name="option.icon" :size="15" />
      {{ option.label }}
    </button>
  </view>
</template>

<style scoped lang="scss">
.app-segmented-control {
  position: relative;
  display: flex;
  flex-shrink: 0;
  min-width: 0;
  padding: 4px;
  border-radius: var(--radius-pill);
  background: var(--surface-dialog);
  overflow: hidden;
}
.segment-track {
  position: absolute;
  inset: 4px;
  pointer-events: none;
}
.segment-indicator {
  display: block;
  height: 100%;
  border-radius: var(--radius-pill);
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.segment-option {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  min-height: var(--segmented-option-height, 36px);
  padding: var(--segmented-option-padding, 6px 4px);
  border-radius: var(--radius-pill);
  font-size: 12px;
  line-height: 20px;
  white-space: nowrap;
  color: var(--neutral-99);
  transition: var(--workspace-button-transition, color 180ms ease);
}
.segment-option.selected {
  color: var(--neutral-ff);
  font-weight: 600;
}
.segment-option:not(.selected):not(:disabled):hover {
  background-color: var(
    --segmented-option-hover,
    var(--workspace-option-hover, var(--theme-option-hover))
  );
}
.segment-option.selected:not(:disabled):hover {
  background: var(--transparent);
}
@media (prefers-reduced-motion: reduce) {
  .segment-indicator,
  .segment-option {
    transition: none;
  }
}
</style>
