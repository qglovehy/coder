<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  assistantNameLimit,
  defaultAssistantName,
} from '@coder/protocol/assistant'
import AppInput from '@/components/AppInput.vue'
import TaskModelPicker from '@/components/TaskModelPicker.vue'
import type { AssistantClient } from './useAssistant'
import AssistantMark from './AssistantMark.vue'
import { assistantAttachmentScope } from '@coder/protocol/attachments'
import { uploadAttachment } from '@/services/attachments'
import { attachmentMime } from '@/services/attachmentPicker'
const props = defineProps<{ client: AssistantClient }>()
const {
  state,
  avatarImage,
  models,
  loading,
  modelCatalogError,
  saving,
  error,
  apply,
  catalog,
} = props.client
const id = ref('')
const effort = ref('')
const agent = ref('')
const displayName = ref('')
const avatar = ref('')
const avatarChanged = ref(false)
const avatarUploading = ref(false)
const avatarError = ref('')
const saved = ref(false)

watch(
  [
    () => state.value?.model.id,
    () => state.value?.model.effort,
    () => state.value?.model.agentId,
  ],
  ([model, strength, agentId]) => {
    id.value = model || ''

    effort.value = id.value ? strength || '' : ''

    agent.value = agentId || ''
  },
  { immediate: true },
)

watch(
  () => state.value?.displayName,
  (name) => {
    displayName.value = name || defaultAssistantName
  },
  { immediate: true },
)

watch(
  avatarImage,
  (value) => {
    if (avatarChanged.value) {
      return
    }

    avatar.value = value || ''
  },
  { immediate: true },
)

watch([id, effort, agent, displayName], () => {
  saved.value = false
})

void catalog()
/** 采用所选模型的默认思考强度。
 * @param value 模型来源与标识。
 */
function select(value: string) {
  id.value = value

  effort.value = models.value.find((m) => m.id === value)?.defaultEffort || ''
}
/** 一起保存显示名称和模型选择。 */
async function save() {
  if (!state.value || saving.value || loading.value || avatarUploading.value) {
    return
  }

  let avatarAttachmentId: string | null | undefined

  if (avatarChanged.value) {
    if (avatar.value) {
      const [header, base64] = avatar.value.split(',')
      const mime = new RegExp(
        '^data:(image/(?:gif|png|jpeg|webp));base64$',
        'i',
      ).exec(header)?.[1]

      if (!mime || !base64 || !state.value.attachmentsSupported) {
        avatarError.value = '当前电脑代理无法上传头像，请更新后重试'

        return
      }

      avatarUploading.value = true

      try {
        const padding = base64.endsWith('==')
          ? 2
          : base64.endsWith('=')
            ? 1
            : 0
        const extension: Record<string, string> = {
          'image/gif': 'gif',
          'image/png': 'png',
          'image/jpeg': 'jpg',
          'image/webp': 'webp',
        }
        const uploaded = await uploadAttachment(
          assistantAttachmentScope,
          {
            name: '小R头像.' + extension[mime],
            size: (base64.length / 4) * 3 - padding,
            mime,
          },
          base64,
          () => false,
          () => {},
        )

        avatarAttachmentId = uploaded.id
      } catch (cause) {
        avatarError.value =
          cause instanceof Error ? cause.message : '头像上传失败，请重试'

        return
      } finally {
        avatarUploading.value = false
      }
    } else {
      avatarAttachmentId = null
    }
  }

  saved.value = await apply({
    kind: 'model',
    model: { id: id.value, effort: effort.value, agentId: agent.value },
    displayName: displayName.value,
    ...(avatarChanged.value && { avatarAttachmentId }),
  })

  if (saved.value) {
    avatarChanged.value = false
  }
}

/** 选择并读取小R头像。
 * @param event 文件选择变化事件。
 */
function readAvatar(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  const mime = file ? attachmentMime(file.name, file.type) : ''

  avatarError.value = ''

  saved.value = false

  if (!file) {
    return
  }

  if (!['image/gif', 'image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
    avatarError.value = '请选择 GIF、PNG、JPG 或 WebP 图片'

    return
  }

  if (file.size > 2 * 1024 * 1024) {
    avatarError.value = '图片不能超过 2 MB'

    return
  }

  const reader = new FileReader()

  reader.onload = () => {
    if (typeof reader.result === 'string') {
      avatar.value = reader.result.replace(
        new RegExp('^data:[^;]+;'),
        'data:' + mime + ';',
      )

      avatarChanged.value = true
    }
  }

  reader.onerror = () => {
    avatarError.value = '图片读取失败，请重试'
  }

  reader.readAsDataURL(file)
}

/** 打开系统图片选择窗口。 */
function chooseAvatar() {
  // #ifdef H5
  const picker = document.createElement('input')

  picker.type = 'file'

  picker.accept = 'image/gif,image/png,image/jpeg,image/webp'

  picker.onchange = readAvatar

  picker.click()
  // #endif
}

/** 移除自定义头像，并在保存时恢复默认图标。 */
function clearAvatar() {
  avatar.value = ''

  avatarChanged.value = true

  avatarError.value = ''

  saved.value = false
}
</script>
<template>
  <view class="assistant-settings">
    <view class="avatar-setting">
      <text>小R头像</text>
      <view class="avatar-row">
        <AssistantMark class="avatar-preview" :avatar="avatar" />
        <button
          class="avatar-action"
          :disabled="saving || avatarUploading"
          @click="chooseAvatar"
          >选择图片</button
        >
        <button
          v-if="avatar"
          class="avatar-action"
          :disabled="saving || avatarUploading"
          @click="clearAvatar"
        >
          恢复默认
        </button>
      </view>
      <text class="avatar-help">支持 GIF、PNG、JPG、WebP，图片最大 2 MB</text>
      <text v-if="avatarUploading" class="avatar-help" role="status"
        >正在上传头像…</text
      >
      <text v-if="avatarError" class="avatar-error" role="alert"
        >{{ avatarError }}</text
      >
    </view>
    <view class="assistant-name-setting">
      <text>显示名称</text>
      <AppInput
        v-model="displayName"
        label="显示名称"
        :placeholder="defaultAssistantName"
        :maxlength="assistantNameLimit"
        :disabled="!state || saving"
        @confirm="save"
      />
    </view>
    <view class="assistant-model-setting">
      <text>模型与智能体</text>
      <TaskModelPicker
        label="模型与智能体"
        :models="models"
        default-label="跟随默认模型"
        :model="id"
        :effort="effort"
        :agent="agent"
        :loading="loading"
        :catalog-error="modelCatalogError"
        :saving="saving"
        @model="select"
        @effort="effort = $event"
        @agent="agent = $event"
        @refresh="catalog"
      />
    </view>
    <button
      class="primary-button settings-save save-assistant-model"
      hover-class="none"
      :disabled="!state || saving || loading || avatarUploading"
      @click="save"
    >
      保存
    </button>
    <text v-if="error || saved">{{ error || '已保存' }}</text>
  </view>
</template>
<style scoped>
.assistant-settings {
  display: flex;
  flex-direction: column;
  gap: 16px;
  font-size: 14px;
}
.save-assistant-model {
  padding: 8px 20px;
  align-self: flex-end;
}
.assistant-name-setting,
.assistant-model-setting,
.avatar-setting {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 360px;
}
.avatar-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.avatar-preview {
  font-size: 108px;
}
.avatar-action {
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
  padding: 7px 12px;
  color: var(--neutral-dd);
}
.avatar-help,
.avatar-error {
  font-size: 12px;
  color: var(--neutral-99);
}
.avatar-error {
  color: var(--text-error);
}
.assistant-model-setting :deep(.model-settings) {
  max-width: 100%;
}
.assistant-model-setting :deep(.model-settings-trigger) {
  width: 100%;
  min-height: 44px;
  gap: 8px;
  padding: 0 13px;
  border: 1px solid var(--neutral-33);
  background: var(--surface-input);
  color: var(--neutral-dd);
  font-size: 13px;
  text-align: left;
}
.assistant-model-setting :deep(.model-settings-trigger:not(:disabled):hover),
.assistant-model-setting :deep(.model-settings-trigger:not(:disabled):active),
.assistant-model-setting :deep(.model-settings-trigger.is-open) {
  background: var(--surface-raised);
}
.assistant-model-setting :deep(.model-settings-trigger:focus-visible) {
  border-color: var(--neutral-66);
  box-shadow: 0 0 0 2px var(--hover-06);
}
</style>
