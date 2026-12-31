<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import type { PickedAttachment } from '@/services/attachmentPicker'
import {
  splitCaptureContent,
  splitRichCaptureContent,
  richCaptureTitle,
  richCaptureMediaTitleLine,
  parseBookmark,
  knowledgeCaptureDate,
  type KnowledgeCapture,
  sourceTypeOptions,
} from './knowledgeCapture'
import AppDateTimePicker from '@/components/AppDateTimePicker.vue'
import AppFileUpload from '@/components/AppFileUpload.vue'
import AppInput from '@/components/AppInput.vue'
import AppRichTextEditor from '@/components/AppRichTextEditor.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import KnowledgeArticleAttachments from './KnowledgeArticleAttachments.vue'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import { useAttachments } from '@/composables/useAttachments'
import { exportUtf8 } from '@/services/exportArchive'
import { useKnowledgeImages } from './useKnowledgeImages'
import type { KnowledgeSourceSaveOptions } from './knowledgePreview'
import {
  knowledgeFileBytes,
  knowledgeSourceCategory,
  knowledgeSourceCategoryLabel,
  isKnowledgeMedia,
  compactKnowledgeTitle,
  type KnowledgeSource,
  type KnowledgeSourceType,
} from '@coder/protocol/personalKnowledge'

const props = defineProps<{
  initialType?: KnowledgeSourceType
  growth?: boolean
  persona?: boolean
  forProfile?: boolean
  busy: boolean
  connected: boolean
  progress?: number
  chatFolderAvailable?: boolean
  chatFolderRunning?: boolean
  source?: KnowledgeSource & { text: string }
  sourceImages?: boolean
  articleAttachments?: boolean
  articleAttachmentEditing?: boolean
  nativeOpen?: boolean
  titleInHeading?: boolean
  saveNotice?: string
  contained?: boolean
  categoryInFooter?: boolean
}>()
const emit = defineEmits<{
  save: [source: KnowledgeCapture, options?: KnowledgeSourceSaveOptions]
  cancel: []
  chatFolder: [selfSpeaker: string]
  link: [url: string]
}>()
const canChangeCategory = computed(
  () => props.source && !props.source.folder && props.source.type !== 'chatTurn',
)
const options = computed(() => {
  const available = sourceTypeOptions(props.growth, props.persona)

  if (!props.source) {
    return available
  }

  const current = knowledgeSourceCategory(props.source.type)
  const editable = available.filter(({ value }) => value !== 'chatTurn')

  return editable.some(({ value }) => value === current)
    ? editable
    : [{ value: current, label: knowledgeSourceCategoryLabel(current) }, ...editable]
})
const title = ref(props.source?.title ?? '')
const category = ref<KnowledgeSourceType>(
  props.source?.type ?? props.initialType ?? 'other',
)
const date = ref(props.source?.date ?? knowledgeCaptureDate())
const daily = ref(props.source?.daily ?? false)
const content = ref(props.source?.text ?? '')
const editor = ref<InstanceType<typeof AppRichTextEditor>>()
const images = useKnowledgeImages(
  'source',
  props.source?.id,
  props.source?.images ?? [],
  (sources) => editor.value?.insertImages(sources),
)
const {
  imageSources,
  formatImageStorage,
  insertImages,
  failed: imageFailed,
  retry: retryImages,
  picking: pickingImages,
  error: imageError,
} = images
const allowImages = computed(
  () => props.sourceImages === true || !!props.source?.images?.length,
)
const format = ref(props.source?.format)
const editorKey = ref(0)
const editorPreview = ref(false)
const originals = useAttachments()
const removedOriginals = ref<string[]>([])
const attachmentRevision = ref(0)
const canAddOriginals = computed(
  () => !!props.source && !!props.articleAttachmentEditing,
)
const originalActionsDisabled = computed(
  () =>
    !props.connected ||
    props.busy ||
    originals.picking.value ||
    originals.uploading.value,
)
const selfSpeaker = ref(props.source?.selfSpeaker ?? '')
const isChat = computed(() => category.value === 'conversation')
const url = ref(props.source?.url ?? '')
const original = shallowRef<PickedAttachment>()
const capturedBookmark = computed(() =>
  props.source || isChat.value
    ? { ...parseBookmark(url.value), text: content.value.trim() }
    : format.value === 'markdown'
      ? splitRichCaptureContent(content.value)
      : splitCaptureContent(content.value),
)
const bookmark = computed(() => ({
  ...capturedBookmark.value,
  ...(url.value.trim() ? { link: parseBookmark(url.value).link } : {}),
}))
const explicitType = ref(Boolean(props.source || props.initialType))
const effectiveType = computed(() => {
  if (explicitType.value || category.value !== 'other') {
    return category.value
  }

  if (original.value) {
    return 'document'
  }

  return 'other'
})
const selectedCategory = computed(() =>
  knowledgeSourceCategory(effectiveType.value),
)
const media = computed(() => isKnowledgeMedia(effectiveType.value))
const mediaTitleLine = computed(() => {
  if (!media.value || props.source || bookmark.value.link || original.value) {
    return ''
  }
  const firstLine =
    format.value === 'markdown'
      ? richCaptureMediaTitleLine(bookmark.value.text)
      : bookmark.value.text.split(new RegExp('\\r?\\n'), 1)[0]

  return firstLine.length <= 160 ? firstLine : ''
})
const mediaTitle = computed(() =>
  format.value === 'markdown' && mediaTitleLine.value
    ? richCaptureTitle(mediaTitleLine.value)
    : mediaTitleLine.value,
)
const body = computed(() =>
  mediaTitle.value
    ? bookmark.value.text.slice(mediaTitleLine.value.length).trim()
    : bookmark.value.text,
)
const suggestedTitle = computed(() =>
  compactKnowledgeTitle(
    original.value?.name ||
      bookmark.value.title ||
      mediaTitle.value ||
      (format.value === 'markdown'
        ? richCaptureTitle(body.value)
        : body.value) ||
      bookmark.value.link.split(new RegExp('[?#]'), 1)[0],
  ),
)
const existingOriginal = computed(() =>
  Boolean(props.source?.file || props.source?.folder),
)
const error = ref('')
const reading = ref(false)
const bodyLabel = computed(() => (isChat.value ? '聊天正文' : '资料内容'))
const bodyPlaceholder = computed(() =>
  isChat.value
    ? '粘贴对话，保留发言人和时间'
    : props.source
      ? '资料正文'
      : media.value
        ? '粘贴作品链接，或在首行写作品名，下一行可写心得'
        : '粘贴正文或链接，也可以直接上传文件',
)

/** Keep the draft in the shared editor's Markdown format.
 * @param markdown Current body serialized by Tiptap.
 */
function updateContent(markdown: string) {
  content.value = markdown

  format.value = 'markdown'

  error.value = ''
}

/** Release the selected file after saving or closing the form. */
function clearFile() {
  original.value?.dispose()

  original.value = undefined
}

onBeforeUnmount(clearFile)

/** Keep the original bytes and suggest the filename as the title.
 * @param file 浏览器或原生选择器返回的原件。
 */
function selectFile(file: PickedAttachment) {
  error.value = ''

  clearFile()

  original.value = file
}

const saveDisabled = computed(
  () =>
    !props.connected ||
    props.busy ||
    reading.value ||
    pickingImages.value ||
    originals.picking.value ||
    originals.uploading.value ||
    !date.value ||
    (!title.value.trim() && !suggestedTitle.value) ||
    (!content.value.trim() &&
      !original.value &&
      !existingOriginal.value &&
      !media.value &&
      (!bookmark.value.link || (isChat.value && props.forProfile))),
)

/** Submit source metadata and text for import.
 * @param keepEditing Whether the shortcut should keep the draft open.
 */
function save(keepEditing = false) {
  if (saveDisabled.value) {
    return
  }
  const text = body.value

  if (
    text.length > knowledgeFileBytes ||
    exportUtf8(text).length > knowledgeFileBytes
  ) {
    error.value = isChat.value
      ? '聊天正文超过 100 KB，请按时间或话题分段保存。'
      : '资料正文超过 100 KB，请分段保存。'

    return
  }

  const imageDraft = allowImages.value ? images.draft(text) : undefined
  const originalFiles = [...originals.files.value]

  emit(
    'save',
    {
      title: title.value.trim() || mediaTitle.value || suggestedTitle.value,
      type: effectiveType.value,
      date: date.value,
      daily: daily.value,
      text: imageDraft?.markdown ?? text,
      ...(text && format.value ? { format: format.value } : {}),
      ...(isChat.value && selfSpeaker.value.trim()
        ? { selfSpeaker: selfSpeaker.value.trim() }
        : {}),
      url: bookmark.value.link,
      file: original.value,
      ...(originalFiles.length &&
        canAddOriginals.value && {
          uploadOriginals: () =>
            originals.prepare(knowledgeNoteAttachmentScope, originalFiles),
        }),
      ...(removedOriginals.value.length && {
        removeOriginalAttachmentIds: [...removedOriginals.value],
      }),
      ...(imageDraft && {
        images: {
          keepImages: imageDraft.keepImages,
          knownImages: imageDraft.knownImages,
          upload: imageDraft.upload,
        },
      }),
    },
    keepEditing
      ? {
          keepEditing: true,
          /** 更新图片引用，并清理已保存的待导入原件。
           * @param result 保存后的知识条目。
           */
          onSaved(result) {
            images.markSaved(result, imageDraft?.uploadedSources ?? [])

            originals.clear()

            removedOriginals.value = []

            attachmentRevision.value++
          },
        }
      : undefined,
  )
}

/** Clear the form after a successful save. */
function reset() {
  title.value = ''

  explicitType.value = Boolean(props.initialType)

  category.value = props.initialType ?? 'other'

  content.value = ''

  format.value = undefined

  editorPreview.value = false

  editorKey.value++

  selfSpeaker.value = ''

  url.value = ''

  error.value = ''

  daily.value = false

  clearFile()

  images.clear()
}

/** Use the selected library category, preserving the original type within its category.
 * @param value Category selected by the user.
 */
function chooseCategory(value: string) {
  const option = options.value.find((item) => item.value === value)

  if (!option) {
    return
  }

  const originalType = props.source?.type

  category.value =
    originalType && knowledgeSourceCategory(originalType) === option.value
      ? originalType
      : option.value

  explicitType.value = true
}

defineExpose({ reset, title, url })
</script>

<template>
  <view
    class="knowledge-form"
    :class="{ 'knowledge-capture-contained': contained }"
  >
    <view v-if="source && !titleInHeading" class="knowledge-fields">
      <view v-if="!titleInHeading">
        <AppInput
          v-model="title"
          underline
          :label="media ? '作品名' : '资料标题'"
          :placeholder="media ? '作品名' : '资料标题'"
          :maxlength="160"
          :disabled="busy"
        />
      </view>
      <view>
        <AppInput
          v-model="url"
          label="原文链接"
          placeholder="粘贴链接"
          :disabled="busy"
        />
      </view>
    </view>
    <view class="knowledge-capture-body">
      <view v-if="!source && !categoryInFooter" class="knowledge-heading">
        <slot name="heading" />
        <view class="knowledge-actions">
          <text class="knowledge-label">选择分类</text>
          <AppSelect
            :model-value="selectedCategory"
            label="选择分类"
            floating
            :options="options"
            :disabled="busy || reading"
            @update:model-value="chooseCategory"
          />
          <slot name="heading-actions" />
        </view>
      </view>
      <AppRichTextEditor
        ref="editor"
        :key="editorKey"
        class="knowledge-capture-editor"
        :class="{ 'knowledge-capture-editor-expanded': !source }"
        :initial-markdown="content"
        :label="bodyLabel"
        :placeholder="bodyPlaceholder"
        :allow-images="allowImages"
        :allow-file-drop="canAddOriginals"
        :images="imageSources"
        :format-image-storage="allowImages ? formatImageStorage : undefined"
        :maxlength="isChat ? -1 : knowledgeFileBytes"
        :preview="editorPreview"
        :disabled="busy || reading"
        save-shortcut
        :save-disabled="saveDisabled"
        @change="updateContent"
        @save="save(true)"
        @link="emit('link', $event)"
        @drop-files="!originalActionsDisabled && originals.addBrowser($event)"
        @paste-images="insertImages($event)"
        @pick-images="insertImages()"
      >
        <template #attachments>
          <KnowledgeArticleAttachments
            v-if="source && (articleAttachments || canAddOriginals)"
            :id="source.id"
            :key="attachmentRevision"
            class="source-editor-attachments"
            kind="source"
            :connected="connected"
            :native-open="nativeOpen"
            :editable="canAddOriginals"
            :pending="originals.files.value"
            :removed="removedOriginals"
            :draft-error="originals.error.value"
            :disabled="originalActionsDisabled"
            @pick="originals.pick('file')"
            @remove="removedOriginals.push($event)"
            @discard="originals.remove"
          />
        </template>
      </AppRichTextEditor>
      <button
        v-if="imageFailed"
        class="knowledge-secondary"
        @click="retryImages++"
      >
        重新读取图片
      </button>
      <text v-if="imageError" class="error-text" role="alert">{{
        imageError
      }}</text>
    </view>
    <view
      class="knowledge-capture-footer"
      :class="
        source || titleInHeading ? 'source-edit-footer' : 'capture-footer'
      "
    >
      <view
        v-if="source || titleInHeading || isChat"
        class="knowledge-fields"
        :class="{ 'source-edit-fields': source || titleInHeading }"
      >
        <view v-if="isChat">
          <AppInput
            v-model="selfSpeaker"
            label="我在记录中的昵称"
            placeholder="填写聊天记录里显示的名字"
            :maxlength="100"
            :disabled="busy"
          />
        </view>
        <view v-if="source || titleInHeading">
          <AppDateTimePicker
            v-model="date"
            mode="date"
            label="资料日期"
            :disabled="busy"
          />
        </view>
        <view
          v-if="source || titleInHeading"
          class="knowledge-switch-row knowledge-capture-daily"
        >
          <text>纳入该日自动总结</text>
          <AppSwitch
            v-model="daily"
            label="纳入该日自动总结"
            :disabled="busy || (!content.trim() && !original)"
          />
        </view>
        <text v-if="existingOriginal" class="knowledge-muted"
          >保留现有原件</text
        >
      </view>
      <AppFileUpload
        v-if="!source"
        v-slot="{ pick, picking }"
        label="添加附件"
        :disabled="busy"
        :max-bytes="Number.MAX_SAFE_INTEGER"
        @selected="selectFile"
        @picking="reading = $event"
        @error="error = $event"
      >
        <KnowledgeArticleAttachments
          class="capture-attachments"
          kind="source"
          :connected="connected"
          editable
          :pending="original ? [{ key: 'original', name: original.name }] : []"
          :disabled="busy || picking"
          @pick="pick"
          @discard="clearFile"
        />
      </AppFileUpload>
      <view class="knowledge-actions knowledge-capture-actions">
        <text
          v-if="source && saveNotice"
          class="knowledge-muted source-save-notice"
          role="status"
          >{{ saveNotice }}</text
        >
        <button
          v-if="isChat && !source && chatFolderAvailable"
          class="knowledge-secondary"
          hover-class="none"
          :disabled="!connected || busy || reading || chatFolderRunning"
          @click="emit('chatFolder', selfSpeaker)"
        >
          选择目录生成画像资料
        </button>
        <AppSelect
          v-if="canChangeCategory || (!source && categoryInFooter)"
          class="knowledge-capture-category"
          :model-value="selectedCategory"
          label="选择分类"
          placement="above"
          floating
          :options="options"
          :disabled="!connected || busy || reading"
          @update:model-value="chooseCategory"
        />
        <!-- #ifdef H5 || APP-PLUS -->
        <button
          v-if="source || titleInHeading"
          class="knowledge-secondary knowledge-capture-option"
          hover-class="none"
          :aria-pressed="editorPreview"
          :disabled="busy || reading"
          @click="editorPreview = !editorPreview"
        >
          {{ editorPreview ? '继续编辑' : '预览' }}
        </button>
        <!-- #endif -->
        <button
          class="knowledge-primary knowledge-capture-save"
          hover-class="none"
          :disabled="saveDisabled"
          @click="save()"
        >
          {{
            progress !== undefined
              ? '保存中 ' + progress + '%'
              : source
                ? '保存修改'
                : isChat && forProfile
                  ? '保存并选择分析资料'
                  : '保存资料'
          }}
        </button>
        <button
          v-if="source || titleInHeading"
          class="knowledge-secondary"
          hover-class="none"
          :disabled="busy || !connected"
          @click="emit('cancel')"
        >
          {{ source ? '取消编辑' : '取消新建' }}
        </button>
      </view>
    </view>
    <text v-if="error" role="alert" class="error-text">{{ error }}</text>
  </view>
</template>

<style scoped>
.source-editor-attachments {
  flex: none;
  padding-block: 4px;
}
.source-save-notice {
  white-space: normal;
  overflow-wrap: anywhere;
}
.source-edit-footer .knowledge-capture-save {
  margin-inline-start: 0;
}
.capture-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  flex: none;
}
.capture-attachments {
  flex: 1;
  min-width: 0;
}
.capture-footer .knowledge-capture-actions {
  width: auto;
  margin-inline-start: auto;
}
.knowledge-form.knowledge-capture-contained {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.knowledge-capture-contained .knowledge-capture-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.knowledge-capture-contained .knowledge-heading {
  flex: none;
}
.knowledge-capture-contained .knowledge-capture-editor {
  --rich-text-padding-inline: var(--knowledge-capture-inset);
  --rich-text-body-min-height: 0px;
  --rich-text-body-max-height: none;
  margin-inline: calc(-1 * var(--knowledge-capture-inset));
  padding-inline: 0;
}
.knowledge-capture-contained :deep(.rich-text-body) {
  flex: 1;
  contain: size;
}
.knowledge-capture-contained .source-editor-attachments {
  padding-inline: var(--knowledge-capture-inset);
}
.source-edit-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px 16px;
  width: 100%;
  flex: none;
}
.source-edit-footer > .capture-attachments {
  order: -1;
  flex: 0 0 100%;
}
.source-edit-footer .source-edit-fields {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: flex-end;
  width: auto;
  min-width: 0;
}
.source-edit-fields .knowledge-capture-daily {
  min-height: 44px;
}
.source-edit-footer .knowledge-capture-actions {
  flex-wrap: wrap;
  width: auto;
  margin-inline-start: auto;
  white-space: nowrap;
  gap: 6px;
}
.knowledge-capture-category :deep(.select-panel) {
  --liquid-glass-tint: var(--surface-raised);
  overscroll-behavior-y: contain;
}
.source-edit-footer
  .knowledge-capture-actions
  > :is(.knowledge-primary, .knowledge-secondary) {
  border-radius: var(--radius-pill);
}
</style>
