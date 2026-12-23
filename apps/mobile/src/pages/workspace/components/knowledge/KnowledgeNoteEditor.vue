<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  knowledgeNoteMaxLength,
  type KnowledgeNoteImage,
} from '@coder/protocol/personalKnowledge'
import AppRichTextEditor from '@/components/AppRichTextEditor.vue'
import MarkdownContent from '@/components/MarkdownContent.vue'
import { noteImages, restoreNoteMarkdown } from './noteMarkdown'
import { useKnowledgeImages } from './useKnowledgeImages'

const props = defineProps<{
  initialText: string
  images: KnowledgeNoteImage[]
  noteId?: string
  sourceId?: string
  readonly: boolean
  disabled: boolean
  formattedMarkdown?: string
  preferredFormatModel?: string
  saveShortcut?: boolean
  saveDisabled?: boolean
  allowFileDrop?: boolean
}>()
const emit = defineEmits<{
  link: [url: string]
  dropFiles: [files: File[]]
  save: []
}>()
const editor = ref<InstanceType<typeof AppRichTextEditor>>()
const initialMarkdown = restoreNoteMarkdown(
  props.initialText,
  props.images.map(({ id }) => id),
)
const markdown = ref(initialMarkdown)
const ready = ref(false)
const {
  imageSources,
  failed,
  retry,
  insertImages,
  markSaved,
  draft: imageDraft,
  picking,
  error,
} = useKnowledgeImages(
  props.sourceId ? 'source' : 'note',
  props.sourceId || props.noteId,
  props.images,
  (sources) => editor.value?.insertImages(sources),
)
const aiImages = computed(() =>
  noteImages(markdown.value)
    .map(([reference]) => reference)
    .join('\n\n'),
)
const tooLong = computed(() => markdown.value.length > knowledgeNoteMaxLength)

/** Prepare the note body and its referenced images. */
function draft() {
  return imageDraft(markdown.value)
}

defineExpose({
  ready,
  draft,
  markSaved,
  initialMarkdown,
  markdown,
  tooLong,
  picking,
})
</script>

<template>
  <AppRichTextEditor
    v-show="!formattedMarkdown"
    ref="editor"
    :initial-markdown="initialMarkdown"
    :images="imageSources"
    :readonly="readonly || !!formattedMarkdown"
    :disabled="disabled"
    :maxlength="knowledgeNoteMaxLength"
    :preferred-format-model="preferredFormatModel"
    :save-shortcut="saveShortcut"
    :save-disabled="saveDisabled"
    allow-images
    :allow-file-drop="allowFileDrop"
    :label="sourceId ? '资料内容' : '条目正文'"
    placeholder="写下笔记，或粘贴截图…"
    @change="markdown = $event"
    @ready="ready = true"
    @save="emit('save')"
    @pick-images="insertImages()"
    @paste-images="insertImages($event)"
    @drop-files="emit('dropFiles', $event)"
    @link="emit('link', $event)"
  >
    <template #fallback>
      <MarkdownContent
        :source="initialMarkdown"
        document-emphasis
        hide-webpage-action
        @link="emit('link', $event)"
      />
      <text v-if="!readonly" class="knowledge-muted"
        >请在 CodeR App 或浏览器中编辑正文</text
      >
    </template>
    <template #attachments>
      <slot v-if="!formattedMarkdown" name="attachments" />
    </template>
  </AppRichTextEditor>
  <template v-if="formattedMarkdown">
    <MarkdownContent
      :source="formattedMarkdown"
      document-emphasis
      hide-webpage-action
      @link="emit('link', $event)"
    />
    <AppRichTextEditor
      v-if="aiImages"
      :key="aiImages"
      readonly
      :initial-markdown="aiImages"
      :images="imageSources"
      label="正文图片"
    />
    <slot name="attachments" />
  </template>
  <button v-if="failed" class="knowledge-secondary" @click="retry++">
    重新读取图片
  </button>
  <text v-if="error" class="error-text" role="alert">{{ error }}</text>
  <text v-if="tooLong" class="error-text" role="alert"
    >正文最多 {{ knowledgeNoteMaxLength }} 字符</text
  >
</template>
