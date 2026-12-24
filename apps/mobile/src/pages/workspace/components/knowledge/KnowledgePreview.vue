<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppInput from '@/components/AppInput.vue'
import AppRichTextEditor from '@/components/AppRichTextEditor.vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import MarkdownContent from '@/components/MarkdownContent.vue'
import AppSelect from '@/components/AppSelect.vue'
import { dialogNotice } from '@/services/dialog'
import { useEditorAutosave } from '@/composables/useEditorAutosave'
import { useAttachments } from '@/composables/useAttachments'
import { useWebPage } from '@/composables/useWebPage'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import { exportUtf8 } from '@/services/exportArchive'
import {
  knowledgeFileBytes,
  knowledgeOriginalMaxBytes,
  type KnowledgeCitation,
  type KnowledgeOriginalFile,
  type KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import type { KnowledgeCapture } from './knowledgeCapture'
import { notePreviewBody } from './knowledgePreview'
import type {
  KnowledgePreviewEntry,
  KnowledgeNoteDraft,
  KnowledgeNoteSaveResult,
  KnowledgeSourceSaveOptions,
} from './knowledgePreview'
import KnowledgeImport from './KnowledgeImport.vue'
import KnowledgeSourceHeading from './KnowledgeSourceHeading.vue'
import KnowledgeNoteEditor from './KnowledgeNoteEditor.vue'
import KnowledgeProjectFolder from './KnowledgeProjectFolder.vue'
import KnowledgeArticleAttachments from './KnowledgeArticleAttachments.vue'

type NoteEditor = InstanceType<typeof KnowledgeNoteEditor>

const props = defineProps<{
  preview: KnowledgePreviewEntry
  sections: string[]
  sources: KnowledgeSource[]
  currentSource?: KnowledgeSource
  previewOnly?: boolean
  editingSource: boolean
  notePage: boolean
  dailyAvailable: boolean
  busy: boolean
  connected: boolean
  growth?: boolean
  persona?: boolean
  nativeOpen?: boolean
  articleAttachments?: boolean
  articleAttachmentEditing?: boolean
  sourceImages?: boolean
  error?: string
  notice?: string
  preferredFormatModel: string
  segmenting?: boolean
  persistNote: (
    draft: KnowledgeNoteDraft,
    id?: string,
  ) => Promise<KnowledgeNoteSaveResult>
}>()
const emit = defineEmits<{
  editing: [value: boolean]
  close: []
  saveEdit: [source: KnowledgeCapture, options?: KnowledgeSourceSaveOptions]
  deleteSource: [source: KnowledgeSource]
  source: [id: string]
  citation: [citation: KnowledgeCitation]
  original: [url: string]
  file: [id: string, file: KnowledgeOriginalFile, path?: string]
  native: [id: string, path?: string]
  folderFile: [id: string, path: string]
  daily: [source: KnowledgeSource, daily: boolean]
  reflection: [text: string]
  segment: [id: string]
}>()
const disabled = computed(() => props.busy || !props.connected)
const { articleFile } = useWebPage()
const canEditSource = computed(() => props.currentSource && !props.previewOnly)
const contentKey = computed(() =>
  JSON.stringify([
    props.preview.sourceId,
    props.preview.documentId,
    props.preview.folderEntry,
    props.editingSource,
  ]),
)

const editor = ref<NoteEditor>()
const sourceEditor = ref<InstanceType<typeof KnowledgeImport>>()
const creatingSection = ref(false)
const showGroupPicker = ref(props.sections.length > 0)
const sectionOptions = computed(() => [
  { value: '', label: '未分组' },
  ...props.sections.map((name) => ({
    value: 'group:' + name,
    label: name,
  })),
  { value: 'new', label: '新建分组' },
])

/** Apply the selected group or open a field for a new name.
 * @param value Selected menu value.
 */
function chooseSection(value: string) {
  creatingSection.value = value === 'new'

  section.value = value.startsWith('group:') ? value.slice(6) : ''
}

const noteTitle = ref('')
const section = ref('')
const savedNoteId = ref(props.preview.documentId)
const articleId = computed(() =>
  props.articleAttachments &&
  !props.preview.folder &&
  !props.preview.folderEntry
    ? savedNoteId.value || props.preview.sourceId
    : undefined,
)
const noteOriginals = useAttachments()
const removedNoteOriginals = ref<string[]>([])
const attachmentRevision = ref(0)
const attachmentDisplayRevision = ref(0)
const editingNoteAttachments = computed(
  () => props.notePage && !!props.articleAttachmentEditing && !formatted.value,
)
const initialBody = computed(() => {
  const prefix = '# ' + props.preview.title + '\n\n'

  return props.preview.text.startsWith(prefix)
    ? props.preview.text.slice(prefix.length).replace(new RegExp('\\n$'), '')
    : props.preview.text
})
const formatted = ref(false)
const readingBody = computed(() =>
  notePreviewBody(props.preview.text, props.preview.title),
)
const activeMarkdown = computed(() =>
  editor.value && editor.value.markdown === editor.value.initialMarkdown
    ? props.preview.formattedMarkdown
    : undefined,
)
const readingMarkdown = computed(() => {
  const markdown = props.notePage
    ? formatted.value && activeMarkdown.value
    : props.preview.formattedMarkdown

  return markdown
    ? notePreviewBody(
        markdown,
        props.notePage ? noteTitle.value : props.preview.title,
      )
    : markdown || undefined
})
const toolsDisabled = computed(
  () =>
    disabled.value || !!editor.value?.picking || noteOriginals.picking.value,
)
const canSave = computed(
  () =>
    props.notePage &&
    !toolsDisabled.value &&
    !!editor.value?.ready &&
    !!editor.value.markdown.trim() &&
    !editor.value.tooLong &&
    !!noteTitle.value.trim() &&
    (!creatingSection.value || !!section.value.trim()),
)
const revision = computed(() =>
  JSON.stringify([
    noteTitle.value.trim(),
    section.value.trim(),
    editor.value?.markdown.trim(),
    activeMarkdown.value,
    attachmentRevision.value,
  ]),
)
const closing = ref(false)
const {
  save,
  saved,
  saving,
  error: saveError,
} = useEditorAutosave(
  () => revision.value,
  () => canSave.value,
  persistDraft,
)
const saveStatus = computed(() =>
  saving.value
    ? '正在保存…'
    : saved.value === revision.value
      ? '条目已保存'
      : '',
)

watch(
  () => editor.value?.ready,
  (ready) => {
    if (ready && props.preview.documentId && editor.value) {
      saved.value = JSON.stringify([
        props.preview.title,
        props.preview.section || '',
        editor.value.initialMarkdown.trim(),
        props.preview.formattedMarkdown ?? undefined,
        0,
      ])
    }
  },
  { flush: 'post' },
)

/** Save a stable snapshot and keep the mounted editor and its history. */
async function persistDraft() {
  const surface = editor.value!
  const draft = surface.draft()
  const originals = [...noteOriginals.files.value]
  const savedNote = await props.persistNote(
    {
      ...draft,
      formattedMarkdown: activeMarkdown.value || undefined,
      title: noteTitle.value.trim(),
      section: section.value.trim(),
      ...(originals.length && {
        uploadOriginals: () =>
          noteOriginals.prepare(knowledgeNoteAttachmentScope, originals),
      }),
      ...(removedNoteOriginals.value.length && {
        removeOriginalAttachmentIds: [...removedNoteOriginals.value],
      }),
    },
    savedNoteId.value,
  )

  savedNoteId.value = savedNote.id

  surface.markSaved(savedNote, draft.uploadedSources)

  if (originals.length || removedNoteOriginals.value.length) {
    noteOriginals.clear()

    removedNoteOriginals.value = []

    attachmentDisplayRevision.value++
  }
}

/** Add desktop files to the pending note revision.
 * @param files Files dropped onto the editor.
 */
function dropNoteAttachments(files: File[]) {
  const count = noteOriginals.files.value.length

  noteOriginals.addBrowser(files)

  if (noteOriginals.files.value.length !== count) {
    attachmentRevision.value++
  }
}

/** Add files through the system picker. */
async function pickNoteAttachments() {
  const count = noteOriginals.files.value.length

  await noteOriginals.pick('file')

  if (noteOriginals.files.value.length !== count) {
    attachmentRevision.value++
  }
}

/** Remove an unsaved file from the current note revision.
 * @param key Draft file key.
 */
function removeNoteAttachment(key: string) {
  noteOriginals.remove(key)

  attachmentRevision.value++
}

/** Stage removal of an original for the note's next save.
 * @param id Saved attachment identifier.
 */
function removeSavedNoteAttachment(id: string) {
  removedNoteOriginals.value.push(id)

  attachmentRevision.value++
}

/** Persist pending edits before closing, keeping the dialog open on failure. */
async function saveAndClose() {
  if (closing.value) {
    return
  }

  closing.value = true

  if (await save()) {
    emit('close')
  }

  closing.value = false
}

/** Flush valid edits when dismissing a note; an empty draft can be dismissed. */
function closePreview() {
  if (canSave.value) {
    void saveAndClose()
  } else {
    emit('close')
  }
}

watch(
  () => props.preview,
  (entry) => {
    noteTitle.value = entry.documentId ? entry.title : ''

    section.value = entry.section ?? ''

    creatingSection.value = false

    formatted.value = false
  },
  { immediate: true },
)

const relatedRecords = computed(() => {
  const current = props.currentSource

  if (!current) {
    return []
  }
  const root = current.reflectionRoot || current.id

  return props.sources.filter(
    (item) =>
      item.id !== current.id &&
      (item.id === root || item.reflectionRoot === root),
  )
})
const writingReflection = ref(false)
const reflection = ref('')
const reflectionTooLong = computed(
  () => exportUtf8(reflection.value.trim()).length > knowledgeFileBytes,
)
const reflectionSaveDisabled = computed(
  () => disabled.value || !reflection.value.trim() || reflectionTooLong.value,
)
const historyLimit = ref(5)

watch(
  () => props.preview.sourceId,
  () => {
    writingReflection.value = false

    reflection.value = ''

    historyLimit.value = 5
  },
)
</script>

<template>
  <AppFormDialog
    visible
    fullscreen-on-narrow
    class="knowledge-preview"
    :class="{
      'knowledge-note-dialog': notePage,
      'knowledge-editor-dialog': notePage || (canEditSource && editingSource),
      'knowledge-source-edit': canEditSource && editingSource,
      'knowledge-preview-reading': !editingSource && (!notePage || formatted),
    }"
    :title="preview.title"
    :busy="busy || saving || closing"
    :scroll-body="!editingSource && (!notePage || formatted)"
    :escape-enabled="!dialogNotice && !articleFile"
    :close-on-backdrop="!editingSource && !notePage"
    @close="closePreview"
  >
    <template v-if="notePage" #heading>
      <view
        class="note-heading"
        :class="{ 'note-heading-new-group': creatingSection }"
      >
        <AppInput
          v-model="noteTitle"
          class="note-title"
          underline
          label="条目标题"
          placeholder="条目标题"
          :maxlength="160"
          :disabled="busy || closing"
        />
        <view
          class="note-group"
          :class="{ 'note-group-split': creatingSection }"
        >
          <AppSelect
            v-if="showGroupPicker"
            inline
            floating
            :align-end="!creatingSection"
            :model-value="
              creatingSection ? 'new' : section ? 'group:' + section : ''
            "
            :options="sectionOptions"
            label="选择分组"
            :disabled="busy || closing"
            @update:model-value="chooseSection"
          />
          <AppInput
            v-if="!showGroupPicker || creatingSection"
            v-model="section"
            label="自定义分组"
            placeholder="自定义分组"
            :maxlength="100"
            :disabled="busy || closing"
          />
        </view>
      </view>
    </template>
    <template v-else-if="canEditSource && editingSource" #heading>
      <KnowledgeSourceHeading
        :title="sourceEditor?.title ?? currentSource?.title ?? preview.title"
        :url="sourceEditor?.url ?? currentSource?.url ?? ''"
        :disabled="busy"
        @update:title="sourceEditor && (sourceEditor.title = $event)"
        @update:url="sourceEditor && (sourceEditor.url = $event)"
      />
    </template>
    <view
      :key="contentKey"
      class="knowledge-page knowledge-form knowledge-detail-content"
      :class="{ 'note-content': notePage }"
    >
      <KnowledgeImport
        v-if="canEditSource && editingSource && currentSource"
        :key="currentSource.id"
        ref="sourceEditor"
        title-in-heading
        :save-notice="notice"
        :source="{
          ...currentSource,
          text: preview.text,
          images: preview.images,
        }"
        :source-images="sourceImages"
        :article-attachments="articleAttachments"
        :article-attachment-editing="articleAttachmentEditing"
        :native-open="nativeOpen"
        :busy="busy"
        :connected="connected"
        :growth="growth"
        :persona="persona"
        @save="(source, options) => emit('saveEdit', source, options)"
        @cancel="emit('editing', false)"
        @link="emit('original', $event)"
      />
      <template v-else>
        <button
          v-for="citation in preview.citations"
          :key="citation.number"
          class="knowledge-secondary"
          :disabled="disabled"
          @click="emit('citation', citation)"
        >
          [{{ citation.number }}] {{ citation.title }}
        </button>
        <KnowledgeNoteEditor
          v-if="notePage || preview.images?.length"
          :key="preview.sourceId ? preview.text : undefined"
          ref="editor"
          :initial-text="notePage ? initialBody : readingBody"
          :images="preview.images ?? []"
          :note-id="savedNoteId"
          :source-id="preview.sourceId"
          :formatted-markdown="readingMarkdown"
          :readonly="formatted || !notePage"
          :disabled="
            disabled ||
            closing ||
            (saving && !!noteOriginals.files.value.length)
          "
          :allow-file-drop="editingNoteAttachments"
          :preferred-format-model="preferredFormatModel"
          :save-shortcut="notePage && !dialogNotice"
          :save-disabled="!canSave || saving"
          @save="save"
          @link="emit('original', $event)"
          @drop-files="dropNoteAttachments"
        />
        <AppRichTextEditor
          v-else-if="
            preview.text &&
            currentSource &&
            (!preview.markdown ||
              !preview.file ||
              currentSource.format === 'markdown')
          "
          :key="preview.text"
          :initial-markdown="readingBody"
          label="资料内容"
          readonly
          @link="emit('original', $event)"
        >
          <template #fallback>
            <MarkdownContent
              :source="readingBody"
              document-emphasis
              hide-webpage-action
              @link="emit('original', $event)"
            />
          </template>
        </AppRichTextEditor>
        <MarkdownContent
          v-else-if="preview.markdown && (readingMarkdown || readingBody)"
          :source="readingMarkdown || readingBody"
          document-emphasis
          @link="emit('original', $event)"
        />
        <text v-else-if="readingBody" class="knowledge-body">{{
          readingBody
        }}</text>
        <KnowledgeArticleAttachments
          v-if="articleId || editingNoteAttachments"
          :id="articleId"
          :key="attachmentDisplayRevision"
          class="knowledge-editor-attachments"
          :kind="notePage || preview.documentId ? 'document' : 'source'"
          :connected="connected"
          :native-open="nativeOpen"
          :editable="editingNoteAttachments"
          :pending="noteOriginals.files.value"
          :removed="removedNoteOriginals"
          :draft-error="noteOriginals.error.value"
          :disabled="toolsDisabled || saving || closing"
          @pick="pickNoteAttachments"
          @remove="removeSavedNoteAttachment"
          @discard="removeNoteAttachment"
        />
        <view v-if="preview.file && preview.sourceId" class="knowledge-actions">
          <button
            v-if="nativeOpen"
            class="knowledge-primary"
            hover-class="none"
            :disabled="disabled"
            @click="emit('native', preview.sourceId, preview.folderEntry)"
          >
            在电脑上打开
          </button>
          <button
            v-if="preview.file.size <= knowledgeOriginalMaxBytes"
            class="knowledge-secondary"
            hover-class="none"
            :disabled="disabled"
            @click="
              emit('file', preview.sourceId, preview.file, preview.folderEntry)
            "
          >
            下载原件 · {{ preview.file.name }}
          </button>
        </view>
        <KnowledgeProjectFolder
          v-if="preview.folder && preview.sourceId"
          :id="preview.sourceId"
          :key="preview.sourceId"
          :root="preview.folder.path"
          :connected="connected"
          :native-open="nativeOpen"
          @preview="emit('folderFile', preview.sourceId!, $event)"
          @open="emit('native', preview.sourceId!, $event)"
        />
        <view
          v-if="currentSource?.bytes && dailyAvailable && !previewOnly"
          class="knowledge-switch-row"
        >
          <text class="knowledge-muted">纳入每日总结</text>
          <AppSwitch
            :model-value="currentSource.daily"
            :label="'纳入每日总结：' + currentSource.title"
            :disabled="disabled"
            @update:model-value="emit('daily', currentSource!, $event)"
          />
        </view>
        <view
          v-if="preview.url || (currentSource && growth)"
          class="knowledge-actions"
        >
          <template v-if="currentSource && growth">
            <button
              v-if="!previewOnly"
              class="knowledge-secondary"
              :disabled="disabled"
              :aria-expanded="writingReflection"
              @click="writingReflection = !writingReflection"
            >
              {{ writingReflection ? '收起心得' : '记下新心得' }}
            </button>
            <text class="knowledge-muted">{{ currentSource.date }}</text>
          </template>
          <button
            v-if="preview.url"
            class="knowledge-primary knowledge-open-original"
            hover-class="none"
            @click="emit('original', preview.url)"
          >
            打开原文
          </button>
        </view>
        <template v-if="currentSource && growth">
          <template v-if="!previewOnly && writingReflection">
            <AppRichTextEditor
              class="knowledge-capture-editor"
              :initial-markdown="reflection"
              label="新心得"
              :maxlength="knowledgeFileBytes"
              placeholder="这一次，你的看法有了什么变化？"
              :disabled="busy"
              save-shortcut
              :save-disabled="reflectionSaveDisabled"
              @save="emit('reflection', reflection.trim())"
              @change="reflection = $event"
            />
            <text v-if="reflectionTooLong" class="error-text" role="alert"
              >心得最多 100 KB</text
            >
            <button
              class="knowledge-primary"
              :disabled="reflectionSaveDisabled"
              @click="emit('reflection', reflection.trim())"
            >
              保存心得
            </button>
          </template>
          <view v-if="relatedRecords.length" class="knowledge-history">
            <text class="knowledge-label">相关记录</text>
            <button
              v-for="item in relatedRecords.slice(0, historyLimit)"
              :key="item.id"
              class="knowledge-entry"
              :disabled="disabled"
              @click="emit('source', item.id)"
            >
              {{ item.date }} ·
              {{ item.reflectionRoot ? '后续心得' : '最初收录' }} ·
              {{ item.title }}
            </button>
            <button
              v-if="relatedRecords.length > historyLimit"
              class="knowledge-secondary"
              @click="historyLimit += 10"
            >
              更多记录
            </button>
          </view>
        </template>
      </template>
    </view>

    <template
      v-if="
        error ||
        (notice && !editingSource) ||
        (canEditSource && !editingSource) ||
        notePage
      "
      #footer
    >
      <view
        class="knowledge-page knowledge-detail-footer"
        :class="{ 'note-footer': notePage }"
      >
        <text
          v-if="saveError || error"
          class="error-text footer-message"
          role="alert"
          >{{ saveError || error }}</text
        >
        <text
          v-else-if="saveStatus || notice"
          class="knowledge-muted footer-message"
          role="status"
          >{{ saveStatus || notice }}</text
        >
        <view
          v-if="(canEditSource && !editingSource) || notePage"
          class="knowledge-actions"
        >
          <button
            v-if="canEditSource && !editingSource"
            class="knowledge-secondary"
            hover-class="none"
            :disabled="disabled"
            @click="emit('editing', true)"
          >
            编辑资料
          </button>
          <button
            v-if="canEditSource && currentSource && !editingSource"
            class="knowledge-secondary knowledge-delete"
            hover-class="none"
            :disabled="disabled"
            @click="emit('deleteSource', currentSource)"
          >
            删除资料
          </button>
          <button
            v-if="notePage && savedNoteId"
            class="knowledge-secondary"
            hover-class="none"
            :disabled="
              toolsDisabled || saving || segmenting || saved !== revision
            "
            @click="savedNoteId && emit('segment', savedNoteId)"
          >
            {{ segmenting ? '正在分段…' : '模型辅助分段' }}
          </button>
          <button
            v-if="notePage"
            class="knowledge-secondary"
            hover-class="none"
            :disabled="toolsDisabled || !editor?.ready"
            @click="formatted = !formatted"
          >
            {{ formatted ? '继续编辑' : '预览' }}
          </button>
          <button
            v-if="notePage"
            class="knowledge-primary"
            hover-class="none"
            :disabled="!canSave || saving"
            @click="saveAndClose"
          >
            保存并关闭
          </button>
        </view>
      </view>
    </template>
  </AppFormDialog>
</template>

<style scoped lang="scss">
.knowledge-preview {
  --app-form-dialog-width: 960px;
  --app-form-dialog-height: 100%;
  --app-form-dialog-body-flex: 1;
  --app-form-dialog-body-padding: 0;
  --app-form-dialog-gap: 12px;
  --knowledge-preview-inset: clamp(16px, 4vw, 20px);
}
.knowledge-preview:not(.knowledge-note-dialog) :deep(.app-form-dialog-heading),
.knowledge-preview:not(.knowledge-note-dialog) :deep(.app-form-dialog-footer) {
  padding-inline: var(--knowledge-preview-inset);
}
.note-heading {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(100px, 26%);
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 10px;
}
.note-heading-new-group {
  grid-template-columns: minmax(0, 1fr) minmax(148px, 44%);
}
.note-group-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: 6px;
}
.note-group-split :deep(.app-input) {
  padding-inline: 8px;
}
.note-heading .note-title,
.note-heading .note-group {
  min-height: 32px;
}
.note-heading .note-title {
  padding: 0 2px;
  font-size: 17px;
  font-weight: 600;
}
.note-heading .note-group {
  font-size: 12px;
  font-weight: 400;
  color: var(--neutral-aa);
}
.note-heading :deep(.input-control) {
  height: 32px;
}
.note-heading :deep(.app-input) {
  min-height: 32px;
}
.note-group :deep(.select-trigger) {
  min-height: 32px;
  padding: 4px 7px;
  font-size: 12px;
  gap: 4px;
}
.note-group :deep(.select-label) {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.note-group :deep(.select-chevron) {
  flex-shrink: 0;
}
.knowledge-note-dialog {
  --app-form-dialog-border: 0;
  --app-form-dialog-gap: 0;
  --app-form-dialog-padding: 0;
}
.knowledge-source-edit .knowledge-detail-content {
  display: flex;
  flex-direction: column;
  height: 100%;
  --rich-text-body-max-height: none;
}
.knowledge-source-edit .knowledge-detail-content > .knowledge-form {
  display: flex;
  flex: 1 0 0;
  flex-direction: column;
}
.knowledge-source-edit :deep(.knowledge-capture-body) {
  display: flex;
  flex: 1 0 0;
  flex-direction: column;
}
.knowledge-source-edit
  .knowledge-detail-content
  :deep(.knowledge-capture-editor) {
  --source-editor-inset: 12px;
  padding-inline: 0;
}
.knowledge-source-edit :deep(.rich-text-toolbar),
.knowledge-source-edit :deep(.tiptap),
.knowledge-source-edit :deep(.rich-text-fallback) {
  box-sizing: border-box;
  padding-inline: var(--source-editor-inset);
}
.knowledge-source-edit :deep(.rich-text-body) {
  /* 长文在正文区内滚动，不把日期和保存按钮挤出弹窗。 */
  contain: size;
  min-height: var(--rich-text-body-min-height);
}
.knowledge-note-dialog :deep(.app-form-dialog-heading) {
  position: relative;
  z-index: 2;
  min-height: 54px;
  padding-inline: clamp(12px, 3vw, 24px);
}
.knowledge-note-dialog :deep(.app-form-dialog-footer) {
  padding: 8px clamp(12px, 3vw, 24px);
}
.knowledge-page.knowledge-detail-content.note-content {
  display: flex;
  flex-direction: column;
  padding: 16px clamp(16px, 4vw, 32px);
}
.knowledge-note-dialog:not(.knowledge-preview-reading)
  .knowledge-detail-content.note-content {
  height: 100%;
  padding: 0;
}
.knowledge-detail-content {
  --rich-text-body-min-height: 0px;
}
.knowledge-note-dialog:not(.knowledge-preview-reading)
  .knowledge-editor-attachments {
  flex: 0 0 auto;
  padding-inline: var(--knowledge-preview-inset);
}
.knowledge-source-edit :deep(.source-editor-attachments) {
  padding-inline: var(--source-editor-inset);
}
.knowledge-note-dialog .note-content,
.knowledge-preview-reading .knowledge-detail-content {
  --rich-text-body-max-height: none;
}
.knowledge-preview-reading .knowledge-detail-content :deep(.rich-text-body) {
  overflow-y: visible;
}
.knowledge-preview-reading
  .knowledge-detail-content
  :deep(:is(.markdown-html, .tiptap) > :is(h1, h2, h3, h4, h5, h6)) {
  margin-block: 1em 0.45em;
}
.knowledge-preview-reading .knowledge-detail-content :deep(.tiptap > p) {
  margin-block: 0.6em;
}
.knowledge-preview-reading
  .knowledge-detail-content
  :deep(:is(.markdown-html, .tiptap) > :first-child) {
  margin-block-start: 0;
}
.knowledge-preview-reading
  .knowledge-detail-content
  :deep(:is(.markdown-html, .tiptap) > :last-child) {
  margin-block-end: 0;
}
.knowledge-page.knowledge-detail-content,
.knowledge-page.knowledge-detail-footer {
  width: 100%;
  margin: 0;
  gap: 12px;
}
.knowledge-page.knowledge-detail-content {
  grid-template-columns: minmax(0, 1fr);
  padding: 0 var(--knowledge-preview-inset) 4px;
}
.knowledge-page .knowledge-open-original {
  margin-inline-start: auto;
}
.knowledge-page.knowledge-detail-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  padding: 0;
}
.knowledge-detail-footer .knowledge-actions {
  margin-inline-start: auto;
}
.knowledge-page.knowledge-detail-footer.note-footer {
  gap: 4px 12px;
}
.note-footer .footer-message {
  flex: 1 1 5em;
  min-width: 0;
  overflow-wrap: anywhere;
}
.note-footer .knowledge-actions {
  max-width: 100%;
  justify-content: flex-end;
  gap: 6px;
}
.note-footer
  .knowledge-actions
  > :is(.knowledge-primary, .knowledge-secondary) {
  padding-inline: 8px;
  white-space: nowrap;
}
</style>
