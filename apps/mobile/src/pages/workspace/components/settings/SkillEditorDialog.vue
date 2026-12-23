<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppInput from '@/components/AppInput.vue'
import AppRichTextEditor from '@/components/AppRichTextEditor.vue'
import {
  skillDescriptionLimit,
  skillNameLimit,
} from '@coder/protocol/skillManagement'
import type { useSkillManagement } from '@/composables/useSkillManagement'

const props = defineProps<{
  management: ReturnType<typeof useSkillManagement>
}>()
const skills = props.management
const editing = computed(
  () => skills.mode.value !== null && skills.mode.value !== 'preview',
)
const raw = ref(false)
const title = computed(() =>
  skills.mode.value === 'create'
    ? '新增技能'
    : skills.mode.value === 'edit'
      ? '编辑技能'
      : (skills.selected.value?.name ?? '技能'),
)
const editorKey = computed(() => skills.document.value?.revision ?? 'new-skill')

watch(skills.mode, () => {
  raw.value = false
})
</script>

<template>
  <AppFormDialog
    class="skill-editor-dialog"
    :visible="Boolean(skills.mode.value)"
    :title="title"
    :busy="skills.saving.value"
    :close-on-backdrop="!editing"
    @close="skills.close()"
  >
    <view class="skill-editor-content">
      <text v-if="skills.reading.value" role="status">正在读取 SKILL.md…</text>
      <text
        v-if="skills.dialogError.value"
        class="skill-editor-error"
        role="alert"
        >{{ skills.dialogError.value }}</text
      >
      <template
        v-if="
          editing && (skills.mode.value === 'create' || skills.document.value)
        "
      >
        <view class="skill-fields">
          <view class="skill-field">
            <text>技能名称</text>
            <AppInput
              v-model="skills.draft.value.name"
              label="技能名称"
              placeholder="例如 weekly-report"
              :maxlength="skillNameLimit"
              :disabled="skills.saving.value"
            />
          </view>
          <view class="skill-field">
            <text>技能说明</text>
            <AppInput
              v-model="skills.draft.value.description"
              label="技能说明"
              placeholder="描述 CLI 应在什么时候使用这个技能"
              :maxlength="skillDescriptionLimit"
              :disabled="skills.saving.value"
            />
          </view>
        </view>
        <AppRichTextEditor
          :key="editorKey"
          class="skill-rich-text"
          label="技能正文"
          placeholder="输入技能步骤和使用说明"
          :initial-markdown="skills.draft.value.body"
          :disabled="skills.saving.value"
          save-shortcut
          @save="skills.save()"
          @change="skills.draft.value.body = $event"
        />
      </template>
      <template
        v-else-if="skills.mode.value === 'preview' && skills.document.value"
      >
        <view class="skill-preview-header">
          <text
            v-if="skills.document.value.description"
            class="skill-preview-description"
            >{{ skills.document.value.description }}</text
          >
          <button
            class="secondary-button skill-raw"
            hover-class="none"
            :aria-pressed="raw"
            @click="raw = !raw"
          >
            {{ raw ? '预览' : 'Markdown 源文' }}
          </button>
        </view>
        <text v-if="raw" class="skill-source-text" selectable>{{
          skills.document.value.markdown
        }}</text>
        <AppRichTextEditor
          v-else
          :key="'preview-' + editorKey"
          class="skill-rich-text"
          label="技能正文"
          :initial-markdown="skills.document.value.body"
          readonly
        />
      </template>
    </view>
    <template v-if="editing" #footer>
      <view class="skill-dialog-actions">
        <button
          class="secondary-button"
          hover-class="none"
          :disabled="skills.saving.value"
          @click="skills.close()"
        >
          取消
        </button>
        <button
          class="primary-button"
          hover-class="none"
          :disabled="
            skills.saving.value ||
            skills.reading.value ||
            (skills.mode.value === 'edit' && !skills.document.value)
          "
          @click="skills.save()"
        >
          {{ skills.saving.value ? '正在保存…' : '保存' }}
        </button>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped lang="scss">
.skill-editor-dialog.app-form-dialog-backdrop {
  --app-form-dialog-width: 850px;
  --app-form-dialog-height: min(690px, 88vh);
  --app-form-dialog-body-flex: 1;
  z-index: 125;
}
.skill-editor-content {
  display: grid;
  align-content: start;
  min-width: 0;
  gap: 16px;
  color: var(--neutral-dd);
  font-size: 13px;
}
.skill-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: 12px;
}
.skill-field {
  display: grid;
  min-width: 0;
  gap: 5px;
}
.skill-field :deep(.app-input) {
  min-height: 38px;
  --app-input-radius: var(--radius-9);
}
.skill-rich-text {
  --rich-text-body-min-height: 280px;
}
.skill-preview-header {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: 12px;
}
.skill-preview-description {
  line-height: 1.6;
  color: var(--neutral-aa);
}
.skill-raw {
  flex-shrink: 0;
  margin-inline-start: auto;
  min-height: 32px;
  font-size: 12px;
}
.skill-source-text {
  display: block;
  padding: 14px;
  border-radius: var(--radius-9);
  background: var(--surface-dialog);
  font-family: monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
.skill-editor-error {
  color: var(--error);
}
.skill-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
@media (max-width: 560px) {
  .skill-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .skill-rich-text {
    --rich-text-body-min-height: 190px;
  }
}
</style>
