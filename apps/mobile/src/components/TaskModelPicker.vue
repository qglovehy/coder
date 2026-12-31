<script setup lang="ts">
import { computed, inject } from 'vue'
import { usePreferencesStore } from '@/store/preferences'
import {
  taskModelPickerActions,
  taskPickerModels,
  type TaskPickerModel,
} from '@/services/taskModelPicker'
import ModelControls from './ModelControls.vue'

const props = defineProps<{
  label: string
  models: TaskPickerModel[]
  model: string
  effort?: string
  agent?: string
  fallbackToDefaultAgent?: boolean
  loading?: boolean
  catalogError?: string
  disabled?: boolean
  saving?: boolean
  defaultLabel?: string
}>()
const emit = defineEmits<{
  model: [id: string]
  effort: [value: string]
  agent: [id: string]
  refresh: []
}>()
const actions = inject(taskModelPickerActions, undefined)
const preferences = usePreferencesStore()
const promptChoices = computed(() =>
  preferences.promptCategories.categories.map(({ id, name }) => ({ id, name })),
)
const selectedAgent = computed(() =>
  props.fallbackToDefaultAgent &&
  props.agent &&
  !promptChoices.value.some(({ id }) => id === props.agent)
    ? ''
    : props.agent,
)
const options = computed(() => taskPickerModels(props.models))
</script>

<template>
  <ModelControls
    selection-only
    :selection-effort="effort !== undefined"
    :label="label"
    :follow-default-label="defaultLabel"
    :models="options"
    :connections="actions?.connections?.()"
    :model="model"
    :effort="effort ?? ''"
    :fast="false"
    :disabled="Boolean(disabled || saving)"
    :prompt-disabled="disabled || saving"
    :keep-open-on-disable="saving && !disabled"
    :catalog-loading="loading"
    :catalog-error="catalogError"
    :prompt-choices="agent === undefined ? undefined : promptChoices"
    :prompt-category="selectedAgent"
    :default-prompt-category="preferences.promptCategories.activeId"
    :show-model-management="Boolean(actions)"
    :show-prompt-management="Boolean(actions)"
    @model="emit('model', $event)"
    @effort="emit('effort', $event)"
    @select-prompt="emit('agent', $event)"
    @refresh-catalog="emit('refresh')"
    @configure-models="actions?.configureModels()"
    @manage-prompts="actions?.manageAgents()"
  />
</template>
