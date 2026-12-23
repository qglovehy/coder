<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppRichTextEditor from '@/components/AppRichTextEditor.vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'
import MarkdownContent from '@/components/MarkdownContent.vue'
import { transport } from '@/services/transport'
import type {
  KnowledgeCitation,
  KnowledgeNoteImage,
} from '@coder/protocol/personalKnowledge'
import KnowledgeNoteEditor from './KnowledgeNoteEditor.vue'
import { isKnowledgeMarkdown } from './knowledgePreview'

const props = defineProps<{
  citation: KnowledgeCitation
  connected: boolean
  contextKey: string
}>()
const emit = defineEmits<{ close: [] }>()
const mode = ref('excerpt')
const original = ref<{
  text: string
  markdown: boolean
  images?: KnowledgeNoteImage[]
}>()
const loading = ref(false)
const error = ref('')
const retry = ref(0)
const options = [
  { value: 'excerpt', label: '引用片段' },
  { value: 'original', label: '全文' },
]
const content = computed(() =>
  mode.value === 'excerpt'
    ? {
        text: props.citation.excerpt || '该引用未保存片段，请查看全文。',
        markdown: true,
      }
    : original.value,
)

watch(
  [() => props.citation, () => props.contextKey],
  () => {
    mode.value =
      props.citation.origin === 'soul' || props.citation.excerpt
        ? 'excerpt'
        : 'original'
  },
  { immediate: true },
)

watch(
  [() => props.citation, () => props.connected, () => props.contextKey, retry],
  async ([citation, connected], _previous, onCleanup) => {
    let current = true

    onCleanup(() => {
      current = false
    })

    original.value = undefined

    error.value = ''

    loading.value = false

    if (citation.origin === 'soul') {
      return
    }

    if (!connected) {
      error.value = '电脑未连接，连接后可查看全文'

      return
    }

    loading.value = true

    try {
      if (citation.kind === 'folderFile' && !citation.path) {
        throw new Error('引用缺少文件路径')
      }
      const value = await transport.request<{
        text?: string
        markdown?: string
        formattedMarkdown?: string
        images?: KnowledgeNoteImage[]
        format?: string
        title: string
        file?: { name: string }
      }>(
        citation.kind === 'folderFile'
          ? 'knowledge.folderPreview'
          : 'knowledge.' + citation.kind,
        { id: citation.id, ...(citation.path ? { path: citation.path } : {}) },
      )

      if (current) {
        original.value = {
          images: citation.kind === 'folderFile' ? undefined : value.images,
          text: value.formattedMarkdown || value.text || value.markdown || '',
          markdown:
            citation.kind === 'document' ||
            (citation.kind === 'source' && !value.file) ||
            Boolean(
              value.formattedMarkdown || (!value.text && value.markdown),
            ) ||
            value.format === 'markdown' ||
            isKnowledgeMarkdown(value.file?.name || value.title),
        }
      }
    } catch (cause) {
      if (current) {
        error.value =
          cause instanceof Error ? cause.message : '无法读取引用资料'
      }
    } finally {
      if (current) {
        loading.value = false
      }
    }
  },
  { immediate: true },
)
</script>

<template>
  <AppFormDialog
    visible
    class="knowledge-citation-dialog"
    :title="citation.title"
    close-on-backdrop
    @close="emit('close')"
  >
    <template v-if="citation.origin !== 'soul'" #toolbar>
      <AppSegmentedControl
        v-model="mode"
        class="citation-tabs"
        :options="options"
        label="资料内容"
      />
    </template>
    <text v-if="mode === 'excerpt'" class="citation-meta">
      引用 [{{ citation.number }}]
      <template v-if="citation.origin === 'soul'">
        · 智能体记忆 · {{ citation.date }}
      </template>
    </text>
    <template v-if="mode === 'original'">
      <text v-if="loading" role="status">正在读取资料…</text>
      <view v-else-if="error" class="citation-error">
        <text class="error-text" role="alert">{{ error }}</text>
        <button
          class="text-button"
          hover-class="none"
          :disabled="!connected"
          @click="retry++"
        >
          重试
        </button>
      </view>
    </template>
    <KnowledgeNoteEditor
      v-if="mode === 'original' && original?.images?.length"
      :key="citation.id"
      :initial-text="original.text"
      :images="original.images"
      :source-id="citation.kind === 'source' ? citation.id : undefined"
      :note-id="citation.kind === 'document' ? citation.id : undefined"
      readonly
      disabled
    />
    <AppRichTextEditor
      v-else-if="mode === 'original' && content?.text && content.markdown"
      :key="content.text"
      :initial-markdown="content.text"
      label="资料全文"
      readonly
    >
      <template #fallback>
        <MarkdownContent
          :source="content.text"
          document-emphasis
          hide-webpage-action
        />
      </template>
    </AppRichTextEditor>
    <MarkdownContent
      v-else-if="content?.text && content.markdown"
      :source="content.text"
      document-emphasis
    />
    <text v-else-if="content?.text" class="citation-text">{{
      content.text
    }}</text>
    <text v-else-if="!loading && !error">资料暂无正文</text>
  </AppFormDialog>
</template>

<style scoped>
.knowledge-citation-dialog {
  --app-form-dialog-width: 960px;
  --app-form-dialog-height: calc(
    min(var(--viewport-height, 100dvh), 100dvh) - 32px -
      var(--safe-inset-top, 0px) - var(--safe-inset-bottom, 0px)
  );
  --app-form-dialog-body-flex: 1;
  --rich-text-body-min-height: 0px;
  --rich-text-body-max-height: none;
}
.knowledge-citation-dialog :deep(.rich-text-body) {
  overflow-y: visible;
}
.citation-tabs {
  margin-inline: 16px;
}
.citation-meta {
  color: var(--neutral-88);
  font-size: 12px;
}
.citation-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.7;
}
.citation-error {
  display: flex;
  gap: 12px;
  align-items: center;
}
</style>
