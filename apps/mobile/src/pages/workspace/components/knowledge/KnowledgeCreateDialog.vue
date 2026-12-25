<script setup lang="ts">
import { ref } from 'vue'
import type { KnowledgeSourceType } from '@coder/protocol/personalKnowledge'
import AppFormDialog from '@/components/AppFormDialog.vue'
import { dialogNotice } from '@/services/dialog'
import { useWebPage } from '@/composables/useWebPage'
import KnowledgeImport from './KnowledgeImport.vue'
import KnowledgeSourceHeading from './KnowledgeSourceHeading.vue'
import type { KnowledgeCapture } from './knowledgeCapture'

defineProps<{
  initialType?: KnowledgeSourceType
  busy: boolean
  connected: boolean
  growth?: boolean
  persona?: boolean
  progress?: number
  sourceImages?: boolean
  chatFolderAvailable?: boolean
  chatFolderRunning?: boolean
  error?: string
}>()
const emit = defineEmits<{
  save: [source: KnowledgeCapture]
  close: []
  link: [url: string]
  chatFolder: [selfSpeaker: string]
}>()
const form = ref<InstanceType<typeof KnowledgeImport>>()
const { articleFile } = useWebPage()
</script>

<template>
  <AppFormDialog
    visible
    fullscreen-on-narrow
    class="knowledge-create-dialog knowledge-editor-dialog"
    title="新建资料"
    :busy="busy"
    :scroll-body="false"
    :close-on-backdrop="false"
    :escape-enabled="!dialogNotice && !articleFile"
    @close="emit('close')"
  >
    <template #heading>
      <KnowledgeSourceHeading
        :title="form?.title ?? ''"
        :url="form?.url ?? ''"
        :disabled="busy"
        @update:title="form && (form.title = $event)"
        @update:url="form && (form.url = $event)"
      />
    </template>
    <view class="knowledge-page knowledge-create-content">
      <KnowledgeImport
        ref="form"
        contained
        title-in-heading
        category-in-footer
        :initial-type="initialType"
        :busy="busy"
        :connected="connected"
        :growth="growth"
        :persona="persona"
        :progress="progress"
        :source-images="sourceImages"
        :chat-folder-available="chatFolderAvailable"
        :chat-folder-running="chatFolderRunning"
        @save="emit('save', $event)"
        @cancel="emit('close')"
        @link="emit('link', $event)"
        @chat-folder="emit('chatFolder', $event)"
      />
      <text v-if="error" class="error-text" role="alert">{{ error }}</text>
    </view>
  </AppFormDialog>
</template>

<style scoped>
.knowledge-create-dialog {
  --app-form-dialog-width: 960px;
  --app-form-dialog-height: 100%;
  --app-form-dialog-body-flex: 1;
  --app-form-dialog-body-padding: 0;
  --app-form-dialog-gap: 12px;
  --knowledge-capture-inset: clamp(16px, 4vw, 20px);
}
.knowledge-create-content.knowledge-page {
  display: flex;
  flex: 1;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  margin: 0;
  padding: 0 var(--knowledge-capture-inset);
}
.knowledge-create-content > .error-text {
  flex: none;
}
</style>
