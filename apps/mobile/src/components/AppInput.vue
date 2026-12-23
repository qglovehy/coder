<script setup lang="ts">
import { onMounted, ref } from 'vue'

const props = defineProps<{
  modelValue: string
  placeholder: string
  label: string
  password?: boolean
  disabled?: boolean
  numeric?: boolean
  maxlength?: number
  autofocus?: boolean
  underline?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  confirm: []
  focus: []
  blur: []
}>()
const browserInput = ref<HTMLInputElement>()

onMounted(() => {
  // #ifdef H5
  if (props.autofocus) {
    browserInput.value?.focus()
  }
  // #endif
})

/** 更新文本框值。
 * @param event uni-app 文本输入事件及当前文本。
 */
function onInput(event: Event) {
  const detail = (event as CustomEvent<{ value: string }>).detail

  emit(
    'update:modelValue',
    detail?.value ?? (event.target as HTMLInputElement)?.value ?? '',
  )
}
</script>

<template>
  <view
    class="app-input"
    :class="{
      'workspace-surface-control': !underline,
      'app-input-underline': underline,
      disabled,
    }"
  >
    <!-- #ifdef H5 -->
    <component
      :is="'input'"
      ref="browserInput"
      class="input-control"
      :value="modelValue"
      :type="password ? 'password' : numeric ? 'number' : 'text'"
      :inputmode="numeric ? 'numeric' : undefined"
      :placeholder="placeholder"
      :aria-label="label"
      :disabled="disabled"
      :maxlength="maxlength ?? 2048"
      autocomplete="off"
      @input="onInput"
      @focus="emit('focus')"
      @blur="emit('blur')"
      @keydown.enter="emit('confirm')"
    />
    <!-- #endif -->

    <!-- #ifndef H5 -->
    <input
      class="input-control"
      :value="modelValue"
      :placeholder="placeholder"
      :aria-label="label"
      :password="password"
      :type="numeric ? 'number' : 'text'"
      :disabled="disabled"
      :maxlength="maxlength ?? 2048"
      :focus="autofocus"
      placeholder-style="color: var(--neutral-77); font-family: inherit; font-size: inherit;"
      @input="onInput"
      @focus="emit('focus')"
      @blur="emit('blur')"
      @confirm="emit('confirm')"
    />
    <!-- #endif -->

    <slot name="suffix" />
  </view>
</template>

<style scoped lang="scss">
.app-input {
  display: flex;
  align-items: center;
  min-width: 0;
  min-height: 44px;
  padding: 0 13px;
  color: var(--neutral-dd);
  background: var(--surface-input);
  border: 1px solid var(--neutral-33);
  border-radius: var(--app-input-radius, var(--radius-pill));
  transition:
    border-color 180ms ease,
    box-shadow 180ms ease;
}
.app-input:focus-within {
  border-color: var(--neutral-66);
  box-shadow: 0 0 0 2px var(--hover-06);
}
.app-input-underline {
  border: 0;
  border-bottom: 1px solid var(--neutral-55);
  border-radius: var(--radius-none);
  background: var(--transparent);
}
.app-input-underline:focus-within {
  border-bottom-color: var(--focus-ring);
  box-shadow: none;
}
.app-input.disabled {
  opacity: 0.5;
}
.input-control {
  flex: 1;
  width: 100%;
  min-width: 0;
  height: 42px;
  font: inherit;
  background: var(--transparent);
  color: inherit;
  border: none;
  // 圆角由外框绘制，编辑层保持直角，避免裁切行首光标。
  border-radius: var(--radius-none);
  outline: none;
  padding: 0;
  appearance: none;
}
.input-control::placeholder {
  color: var(--neutral-77);
  font: inherit;
}
.input-control:-webkit-autofill {
  -webkit-text-fill-color: var(--neutral-dd);
  box-shadow: 0 0 0 1000px var(--surface-input) inset;
}
.input-control :deep(input) {
  padding: 0;
  border: none;
  border-radius: var(--radius-none);
  outline: none;
  background: var(--transparent);
  color: inherit;
  font: inherit;
  appearance: none;
}
</style>
