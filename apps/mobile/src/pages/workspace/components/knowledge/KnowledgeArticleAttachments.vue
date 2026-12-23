<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { useWebPage } from '@/composables/useWebPage'
import { message } from '@/services/message'
import { transport } from '@/services/transport'

type ArticleAttachment = { id: string; name: string }
const props = defineProps<{
  id?: string
  kind: 'source' | 'document'
  connected: boolean
  nativeOpen?: boolean
  editable?: boolean
  disabled?: boolean
  pending?: { key: string; name: string }[]
  removed?: string[]
  draftError?: string
}>()
const emit = defineEmits<{
  pick: []
  remove: [id: string]
  discard: [key: string]
}>()
const files = ref<ArticleAttachment[]>([])
const savedFiles = computed(() =>
  files.value.filter(({ id }) => !props.removed?.includes(id)),
)
const reader = useWebPage()
const selected = computed(() => {
  const active = reader.articleFile.value

  return active?.id === props.id && active?.kind === props.kind
    ? active.attachmentId
    : undefined
})
const revealing = ref(false)
const error = ref('')
let generation = 0

watch(
  () => [props.id, props.kind, props.connected] as const,
  async ([id, kind, connected], previous) => {
    const current = ++generation
    const active = reader.articleFile.value

    if (
      active &&
      active.id === previous?.[0] &&
      active.kind === previous?.[1]
    ) {
      reader.close()
    }

    files.value = []

    revealing.value = false

    error.value = ''

    if (!id || !connected) {
      return
    }

    try {
      const saved = await transport.request<ArticleAttachment[]>(
        'knowledge.articleAttachments',
        { id, kind },
      )

      if (current === generation) {
        files.value = saved
      }
    } catch (cause) {
      if (current === generation) {
        error.value =
          cause instanceof Error ? cause.message : '无法读取附件列表'
      }
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  generation++

  if (selected.value) {
    reader.close()
  }
})

/** Toggle the shared preview for an original owned by the open article.
 * @param file Selected attachment from this article.
 */
function open(file: ArticleAttachment) {
  if (!props.id) {
    return
  }

  if (selected.value === file.id) {
    reader.close()

    return
  }

  void reader.openArticleFile({
    id: props.id,
    kind: props.kind,
    attachmentId: file.id,
    name: file.name,
    nativeOpen: !!props.nativeOpen,
  })
}

/** Reveal an original in the desktop file manager without loading its contents.
 * @param file Selected attachment from this article.
 */
async function reveal(file: ArticleAttachment) {
  const current = generation

  revealing.value = true

  try {
    await transport.request('knowledge.articleAttachmentOpen', {
      kind: props.kind,
      id: props.id,
      attachmentId: file.id,
      reveal: true,
    })

    if (current === generation) {
      message.success('已在文件管理器中选中知识库附件副本')
    }
  } catch (cause) {
    if (current === generation) {
      message.error(cause instanceof Error ? cause.message : '无法打开附件')
    }
  } finally {
    if (current === generation) {
      revealing.value = false
    }
  }
}

/** Hide a saved file from the draft pending the article save.
 * @param id Saved original identifier.
 */
function remove(id: string) {
  if (selected.value === id) {
    reader.close()
  }

  emit('remove', id)
}
</script>

<template>
  <view
    v-if="savedFiles.length || editable || error"
    class="article-attachments"
  >
    <view class="article-attachment-row">
      <text class="article-attachment-label">附件</text>
      <view
        v-for="file in savedFiles"
        :key="file.id"
        class="article-attachment-item"
        :class="{ 'article-attachment-editable': editable }"
      >
        <button
          class="article-attachment-button article-attachment-filename"
          hover-class="none"
          :title="file.name"
          :aria-expanded="selected === file.id"
          aria-haspopup="dialog"
          :disabled="disabled"
          @click="open(file)"
        >
          <text class="article-attachment-name">{{ file.name }}</text>
        </button>
        <button
          v-if="nativeOpen"
          class="article-attachment-button article-attachment-icon"
          hover-class="none"
          :title="'在知识库目录中选中 ' + file.name"
          :aria-label="'在知识库目录中选中 ' + file.name"
          :disabled="revealing || disabled"
          @click="reveal(file)"
        >
          <AppIcon name="folder-open" :size="14" />
        </button>
        <button
          v-if="editable"
          class="article-attachment-button article-attachment-icon article-attachment-remove"
          hover-class="none"
          :title="'移除附件 ' + file.name"
          :aria-label="'移除附件 ' + file.name"
          :disabled="disabled"
          @click="remove(file.id)"
        >
          <AppIcon name="close" :size="13" />
        </button>
      </view>
      <view
        v-for="file in pending"
        :key="file.key"
        class="article-attachment-item article-attachment-editable"
      >
        <text class="article-attachment-name" :title="file.name">{{
          file.name
        }}</text>
        <button
          class="article-attachment-button article-attachment-icon article-attachment-remove"
          hover-class="none"
          :title="'移除附件 ' + file.name"
          :aria-label="'移除附件 ' + file.name"
          :disabled="disabled"
          @click="$emit('discard', file.key)"
        >
          <AppIcon name="close" :size="13" />
        </button>
      </view>
      <button
        v-if="editable"
        class="article-attachment-button"
        hover-class="none"
        :disabled="disabled"
        @click="$emit('pick')"
      >
        <AppIcon name="plus" :size="14" />
        添加附件
      </button>
    </view>
    <text v-if="error || draftError" role="alert">{{
      error || draftError
    }}</text>
  </view>
</template>

<style scoped>
.article-attachments {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.article-attachment-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
  min-width: 0;
}

.article-attachment-item {
  position: relative;
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 2px;
  min-width: 0;
  max-width: 100%;
}

.article-attachment-editable {
  padding-block: 4px;
  padding-inline-end: 14px;
}

.article-attachment-label,
.article-attachment-name {
  font-size: 12px;
  line-height: 1.3;
  white-space: nowrap;
}

.article-attachment-label {
  color: var(--neutral-aa);
}

.article-attachment-button {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 3px;
  min-width: 0;
  height: 26px;
  min-height: 26px;
  margin: 0;
  padding: 0 5px;
  border: 0;
  border-radius: var(--radius-4);
  background: transparent;
  box-shadow: none;
  color: inherit;
  font-family: inherit;
  font-size: 12px;
  line-height: 1.3;
}

.article-attachment-button::after {
  border: 0;
}

.article-attachment-button:disabled {
  opacity: 0.5;
}

.article-attachment-button:not(:disabled):hover {
  background: var(--hover-08);
}

.article-attachment-icon {
  justify-content: center;
  width: 26px;
  padding: 0;
}

.article-attachment-remove {
  position: absolute;
  inset-block-start: 0;
  inset-inline-end: 0;
  width: 18px;
  height: 18px;
  min-height: 18px;
}

.article-attachment-name {
  display: block;
  max-width: min(180px, 35vw);
  overflow: hidden;
  text-overflow: ellipsis;
}

.article-attachment-filename {
  flex-shrink: 1;
}
</style>
