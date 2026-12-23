<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
const props = defineProps<{
  promptCategory: string
  defaultPromptCategory: string
  promptChoices?: { id: string; name: string }[]
  promptDisabled?: boolean
}>()
const emit = defineEmits<{ selectPrompt: [id: string] }>()
const promptOptions = computed(() => {
  const choices = props.promptChoices ?? []
  const defaultName = choices.find(
    (choice) => choice.id === props.defaultPromptCategory,
  )?.name

  return [
    {
      value: '',
      label: defaultName ? '跟随默认 · ' + defaultName : '跟随默认',
    },
    ...choices.map(({ id, name }) => ({ value: id, label: name })),
  ]
})
</script>
<template>
  <view class="right-panel-prompts">
    <button
      v-for="option in promptOptions"
      :key="option.value"
      class="right-panel-prompt text-button"
      hover-class="none"
      :disabled="promptDisabled"
      :aria-pressed="promptCategory === option.value"
      @click="emit('selectPrompt', option.value)"
    >
      <text>{{ option.label }}</text>

      <AppIcon v-if="promptCategory === option.value" name="check" :size="14" />
    </button>
  </view>
</template>
<style scoped>
.right-panel-prompts {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: min(32vh, 260px);
  padding-inline: 12px 20px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.right-panel-prompt {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  width: 100%;
  flex-shrink: 0;
  min-height: 40px;
  padding: 6px 10px;
  border-radius: var(--radius-6);
  color: var(--neutral-dd);
  font-size: 13px;
  text-align: left;
  overflow-wrap: anywhere;
}
.right-panel-prompt[aria-pressed='true'] {
  background: var(--hover-08);
  color: var(--control-accent);
}

.right-panel-prompt:not([aria-pressed='true']):hover {
  background: transparent;
}
.right-panel-prompt:not(:disabled):hover {
  color: var(--text-link);
}
</style>
