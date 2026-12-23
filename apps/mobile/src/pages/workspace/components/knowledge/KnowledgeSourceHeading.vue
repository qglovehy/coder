<script setup lang="ts">
import AppInput from '@/components/AppInput.vue'

defineProps<{ title: string; url: string; disabled?: boolean }>()
const emit = defineEmits<{
  'update:title': [value: string]
  'update:url': [value: string]
}>()
</script>

<template>
  <view class="source-heading">
    <AppInput
      class="source-title"
      underline
      :model-value="title"
      label="资料标题"
      placeholder="资料标题"
      :maxlength="160"
      :disabled="disabled"
      @update:model-value="emit('update:title', $event)"
    />
    <AppInput
      class="source-url"
      underline
      :model-value="url"
      label="原文链接"
      placeholder="粘贴链接"
      :disabled="disabled"
      @update:model-value="emit('update:url', $event)"
    />
  </view>
</template>

<style scoped>
.source-heading {
  display: grid;
  grid-template-columns: minmax(0, 66fr) minmax(0, 34fr);
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 12px;
}
.source-title,
.source-url {
  min-width: 0;
  min-height: 32px;
  padding: 0 2px;
  font-size: 15px;
  font-weight: 600;
}
.source-heading :deep(.input-control) {
  height: 32px;
}
</style>
