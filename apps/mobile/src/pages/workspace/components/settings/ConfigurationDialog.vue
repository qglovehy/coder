<script setup lang="ts">
import { ref } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'

defineProps<{
  visible: boolean
  title: string
  saving: boolean
  loading: boolean
  saveDisabled: boolean
  readDisabled: boolean
  saveLabel: string
}>()
const emit = defineEmits<{ close: []; save: []; read: [] }>()
const dialog = ref<InstanceType<typeof AppFormDialog> | null>(null)

/** 保存期间保留弹窗，其他时候关闭并交由配置表单清理草稿。 */
function close() {
  dialog.value?.close()
}

defineExpose({ close })
</script>

<template>
  <AppFormDialog
    ref="dialog"
    :visible="visible"
    :title="title"
    :busy="saving"
    :close-on-backdrop="false"
    class="configuration-backdrop"
    @close="emit('close')"
  >
    <view class="configuration-fields">
      <slot />
    </view>

    <template #footer>
      <view class="configuration-actions">
        <button
          hover-class="none"
          class="configuration-retry"
          :disabled="readDisabled || loading || saving"
          @click="emit('read')"
        >
          {{ loading ? '读取中…' : '重新读取' }}
        </button>

        <button
          hover-class="none"
          class="configuration-cancel"
          :disabled="saving"
          @click="close"
        >
          取消
        </button>

        <button
          hover-class="none"
          class="primary-button configuration-save"
          :disabled="saveDisabled || loading || saving"
          @click="emit('save')"
        >
          {{ saving ? '保存中…' : saveLabel }}
        </button>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped lang="scss">
.configuration-fields,
.configuration-fields :deep(.configuration-field) {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 10px;
}
.configuration-fields {
  flex-shrink: 0;
  gap: 14px;
}
.configuration-fields :deep(.configuration-label) {
  font-size: 13px;
  color: var(--neutral-dd);
}
.configuration-fields :deep(.configuration-note) {
  font-size: 12px;
  line-height: 1.6;
  color: var(--neutral-88);
  overflow-wrap: anywhere;
}
.configuration-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
  flex-shrink: 0;
}
.configuration-actions > .configuration-retry,
.configuration-actions > .configuration-cancel,
.configuration-actions > .configuration-save {
  min-height: 44px;
  padding-top: 0;
  padding-bottom: 0;
  line-height: 20px;
}
.configuration-retry {
  margin-right: auto;
  padding: 0;
  border-radius: var(--radius-none);
  color: var(--text-link);
  font-size: 12px;
}
.configuration-retry:not(:disabled):is(:hover, :active) {
  background: var(--transparent);
}
.configuration-cancel {
  min-width: 48px;
  padding-inline: 12px;
  border: 0;
  border-radius: var(--radius-pill);
  font-size: calc(13px + var(--popup-font-size-offset, 0px));
}
.configuration-cancel:not([disabled]):is(:hover, :active) {
  background-color: var(--workspace-option-hover, var(--theme-option-hover));
}
.configuration-cancel[disabled] {
  opacity: 0.5;
}
.configuration-save {
  min-height: 44px;
  font-weight: 700;
}
</style>
