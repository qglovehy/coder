<script setup lang="ts">
const props = defineProps<{
  modelValue: boolean
  label: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

/** 仅提交切换意图，实际状态由调用方确认；禁用时不触发操作。 */
function toggle() {
  if (!props.disabled) {
    emit('update:modelValue', !props.modelValue)
  }
}
</script>

<template>
  <button
    hover-class="none"
    class="app-switch"
    :class="{
      'app-switch--enabled': modelValue,
      'app-switch--disabled': disabled,
    }"
    role="switch"
    :aria-label="label"
    :aria-checked="modelValue"
    :aria-disabled="Boolean(disabled)"
    :disabled="disabled"
    :tabindex="disabled ? -1 : 0"
    @click="toggle"
    @keydown.enter.prevent="toggle"
    @keydown.space.prevent="toggle"
  >
    <view class="app-switch-track" aria-hidden="true">
      <view class="app-switch-thumb" />
    </view>
  </button>
</template>

<style scoped lang="scss">
.app-switch {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 44px;
  width: 44px;
  min-width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  background: var(--transparent);
}
.app-switch:not(:disabled):is(:hover, :active, :focus) {
  background: var(--transparent);
}
.app-switch:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.app-switch-track {
  position: relative;
  flex-shrink: 0;
  width: 36px;
  height: 22px;
  border-radius: var(--radius-pill);
  background: var(--neutral-60);
  pointer-events: none;
}
.app-switch-thumb {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-circle);
  background: var(--switch-thumb);
  transition: transform 160ms ease;
}
.app-switch--enabled .app-switch-track {
  background: var(--control-accent);
}
.app-switch--enabled .app-switch-thumb {
  transform: translateX(14px);
}
.app-switch--disabled .app-switch-track {
  opacity: 0.5;
}
@media (prefers-reduced-motion: reduce) {
  .app-switch-thumb {
    transition: none;
  }
}
</style>
