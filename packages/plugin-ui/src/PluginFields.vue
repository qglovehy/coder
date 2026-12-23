<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { PluginField } from '../../plugin-sdk/src/index'
import AppDateTimePicker from '@/components/AppDateTimePicker.vue'
import AppIcon from '@/components/AppIcon.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import { fieldVisible } from './view'

const props = defineProps<{
  fields: PluginField[]
  values: Record<string, string>
  disabled: boolean
}>()
const emit = defineEmits<{
  change: [key: string, value: string]
  paste: [event: ClipboardEvent]
  drop: [event: DragEvent]
}>()
const visibleFields = computed(() =>
  props.fields.filter((field) => fieldVisible(field, props.values)),
)
const attachmentField = computed(
  () => visibleFields.value.find((field) => field.type === 'textarea')?.key,
)
const visibleSecrets = ref<Record<string, boolean>>({})

watch(
  () => props.fields,
  () => {
    visibleSecrets.value = {}
  },
)

/** 仅切换当前字段的显示状态，保留草稿且不触发表单提交。
 * @param key 当前密码字段标识。
 */
function toggleSecret(key: string) {
  if (!props.disabled) {
    visibleSecrets.value[key] = !visibleSecrets.value[key]
  }
}

/** 开启一个开关时同步关闭与它互斥的开关。
 * @param field 当前操作的开关字段。
 * @param enabled 切换后的状态。
 */
function changeSwitch(field: PluginField, enabled: boolean) {
  if (enabled) {
    for (const key of field.turnOffSwitches || []) {
      if (props.values[key] === 'true') {
        emit('change', key, 'false')
      }
    }
  }

  emit('change', field.key, String(enabled))
}

/** 统一读取 uni 输入事件，不让插件绑定宿主对象。
 * @param event 平台输入事件。
 */
function inputValue(event: Event) {
  return (
    (event as unknown as { detail?: { value: string } }).detail?.value ??
    (event.target as HTMLInputElement).value
  )
}
</script>

<template>
  <view
    v-for="field in visibleFields"
    :key="field.key"
    class="plugin-field"
    :class="{ 'plugin-field-switch': field.type === 'switch' }"
  >
    <text class="plugin-label">{{ field.label }}</text>

    <view
      v-if="field.type === 'textarea'"
      class="plugin-editor workspace-surface-control"
    >
      <slot v-if="field.key === attachmentField" name="attachments" />

      <!-- #ifdef H5 -->
      <component
        :is="'textarea'"
        class="plugin-textarea"
        :value="values[field.key]"
        :aria-label="field.label"
        :placeholder="field.placeholder"
        :disabled="disabled"
        :maxlength="50000"
        rows="3"
        @input="emit('change', field.key, inputValue($event))"
        @paste="emit('paste', $event)"
        @drop="emit('drop', $event)"
        @dragover.prevent
      />
      <!-- #endif -->

      <!-- #ifndef H5 -->
      <textarea
        class="plugin-textarea"
        :value="values[field.key]"
        :aria-label="field.label"
        :placeholder="field.placeholder"
        :disabled="disabled"
        :maxlength="50000"
        auto-height
        @input="emit('change', field.key, inputValue($event))"
      />
      <!-- #endif -->
    </view>

    <AppDateTimePicker
      v-else-if="field.type === 'datetime'"
      :model-value="values[field.key] || ''"
      :label="field.label"
      :disabled="disabled"
      @update:model-value="emit('change', field.key, $event)"
    />

    <AppSwitch
      v-else-if="field.type === 'switch'"
      :model-value="values[field.key] === 'true'"
      :label="field.label"
      :disabled="disabled"
      @update:model-value="changeSwitch(field, $event)"
    />

    <view v-else class="plugin-input-wrap">
      <input
        class="plugin-input workspace-surface-control"
        :class="{ 'plugin-secret-input': field.type === 'secret' }"
        :value="values[field.key]"
        :aria-label="field.label"
        :placeholder="field.placeholder"
        :password="field.type === 'secret' && !visibleSecrets[field.key]"
        :disabled="disabled"
        :maxlength="8192"
        @input="emit('change', field.key, inputValue($event))"
      />

      <button
        v-if="field.type === 'secret'"
        type="button"
        hover-class="none"
        class="plugin-secret-toggle"
        :aria-label="
          (visibleSecrets[field.key] ? '隐藏' : '显示') + field.label
        "
        :data-tooltip="visibleSecrets[field.key] ? '隐藏' : '显示'"
        :aria-pressed="!!visibleSecrets[field.key]"
        :disabled="disabled"
        @mousedown.prevent
        @click.stop="toggleSecret(field.key)"
      >
        <AppIcon
          :name="visibleSecrets[field.key] ? 'eye-off' : 'eye'"
          :size="18"
        />
      </button>
    </view>
  </view>
</template>

<style scoped>
.plugin-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
}
.plugin-label {
  color: var(--neutral-aa);
  font-size: 12px;
}
.plugin-field-switch {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
}
.plugin-input,
.plugin-textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid var(--hover-08);
  border-radius: var(--radius-6);
  color: var(--neutral-ee);
  background: var(--surface-input);
  font-size: 13px;
}
.plugin-input {
  height: 44px;
  min-height: 44px;
  line-height: 24px;
}
.plugin-input-wrap {
  position: relative;
  min-width: 0;
}
.plugin-secret-input {
  padding-right: 44px;
}
.plugin-secret-toggle {
  position: absolute;
  top: 1px;
  right: 1px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--radius-none) var(--radius-5) var(--radius-5)
    var(--radius-none);
  background: var(--transparent);
  cursor: pointer;
}
.plugin-secret-toggle::after {
  border: 0;
}
.plugin-secret-toggle:hover,
.plugin-secret-toggle:focus-visible {
  background: var(--hover-08);
}
.plugin-secret-toggle:disabled {
  opacity: 0.45;
  cursor: default;
}
.plugin-input:focus-within,
.plugin-editor:focus-within {
  border-color: var(--neutral-aa);
}
.plugin-textarea {
  display: block;
  min-height: 64px;
  max-height: 160px;
  border: 0;
  outline: none;
  background: var(--transparent);
  line-height: 1.6;
  resize: none;
}
.plugin-editor {
  min-width: 0;
  border: 1px solid var(--hover-08);
  border-radius: var(--radius-6);
  background: var(--surface-input);
}
.plugin-editor :deep(.attachment-strip) {
  padding: 10px 10px 4px;
}
</style>
