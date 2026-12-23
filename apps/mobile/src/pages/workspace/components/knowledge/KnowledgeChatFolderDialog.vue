<script setup lang="ts">
import { computed, ref } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppInput from '@/components/AppInput.vue'
import AppSelect from '@/components/AppSelect.vue'

const props = defineProps<{
  directory: string
  initialSpeaker: string
  models: { value: string; label: string }[]
  preferredModel: string
  loadingModels: boolean
  busy: boolean
  connected: boolean
  error: string
}>()
const emit = defineEmits<{
  close: []
  analyze: [input: { selfSpeaker: string; modelId: string }]
}>()
const selfSpeaker = ref(props.initialSpeaker)
const selectedModel = ref('')
const modelId = computed(
  () =>
    props.models.find(({ value }) => value === selectedModel.value)?.value ||
    props.models.find(({ value }) => value === props.preferredModel)?.value ||
    props.models[0]?.value ||
    '',
)
</script>

<template>
  <AppFormDialog
    visible
    class="chat-folder-dialog"
    title="分析聊天目录前确认"
    :busy="busy"
    @close="emit('close')"
  >
    <view class="chat-folder-form">
      <view class="chat-folder-directory">
        <text class="chat-folder-caption">聊天目录</text>
        <text class="chat-folder-path">{{ directory }}</text>
      </view>

      <view class="chat-folder-field">
        <text class="chat-folder-label">我在记录中的昵称</text>
        <AppInput
          v-model="selfSpeaker"
          label="我在记录中的昵称"
          placeholder="填写记录中显示的名字"
          :maxlength="100"
          :disabled="busy"
        />
      </view>
      <view class="chat-folder-field">
        <text class="chat-folder-label">分析模型</text>
        <AppSelect
          inline
          :model-value="modelId"
          label="分析模型"
          :options="models"
          :disabled="busy || loadingModels"
          @update:model-value="selectedModel = $event"
        />
        <text v-if="!modelId" class="chat-folder-caption" role="status">
          {{ loadingModels ? '正在读取模型…' : '请先配置可用的分析模型' }}
        </text>
      </view>
      <text class="chat-folder-caption">
        目录内的 TXT、Markdown、CSV、TSV、JSON 和 HTML
        聊天正文会发送给所选模型，文本文件合计最多 1
        MB。请仅选择你有权处理的记录，并先遮去联系方式、地址和账号等私密信息。CodeR
        只在 .coder 保存生成的 Markdown，可在资料库删除。
      </text>
      <text v-if="error" class="error-text" role="alert">{{ error }}</text>
    </view>

    <template #footer>
      <view class="chat-folder-actions">
        <button
          class="secondary-button"
          hover-class="none"
          :disabled="busy"
          @click="emit('close')"
        >
          取消
        </button>

        <button
          class="primary-button"
          hover-class="none"
          :disabled="
            !connected ||
            busy ||
            loadingModels ||
            !modelId ||
            !selfSpeaker.trim()
          "
          @click="emit('analyze', { selfSpeaker: selfSpeaker.trim(), modelId })"
        >
          确认并分析
        </button>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped>
.chat-folder-dialog {
  --app-form-dialog-width: 580px;
}
.chat-folder-dialog :deep(.app-form-dialog-heading) {
  font-size: 17px;
}
.chat-folder-form,
.chat-folder-directory,
.chat-folder-field {
  display: grid;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
}
.chat-folder-form {
  gap: 12px;
}
.chat-folder-directory,
.chat-folder-field {
  gap: 6px;
}
.chat-folder-directory {
  padding-bottom: 8px;
  border-bottom: 1px solid var(--neutral-33);
}
.chat-folder-path,
.chat-folder-label {
  color: var(--neutral-e8);
  font-size: 14px;
  line-height: 1.45;
}
.chat-folder-path {
  overflow-wrap: anywhere;
}
.chat-folder-label {
  font-weight: 600;
}
.chat-folder-caption {
  color: var(--neutral-aa);
  font-size: 13px;
  line-height: 1.55;
}
.chat-folder-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--neutral-33);
}
.chat-folder-actions > .secondary-button,
.chat-folder-actions > .primary-button {
  width: 100%;
  min-height: 44px;
  padding: 8px;
  font-size: 14px;
}
.chat-folder-actions > .primary-button {
  border: 1px solid transparent;
  font-weight: 600;
}
.chat-folder-actions > .primary-button[disabled],
.chat-folder-actions > .primary-button:disabled {
  --button-color: var(--neutral-88);
  border-color: var(--neutral-33);
}
.chat-folder-actions > :focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -3px;
}
@media (min-width: 700px) {
  .chat-folder-directory {
    grid-template-columns: auto minmax(0, 1fr);
    align-items: baseline;
    column-gap: 10px;
  }
}
</style>
