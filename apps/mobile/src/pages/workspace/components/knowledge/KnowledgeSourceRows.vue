<script setup lang="ts">
import { sourceAvailability } from './sourceAvailability'
import AppIcon from '@/components/AppIcon.vue'
import {
  knowledgeSourceCategoryLabel,
  type KnowledgeSource,
  type KnowledgeOriginalFile,
} from '@coder/protocol/personalKnowledge'

defineProps<{
  sources: KnowledgeSource[]
  disabled: boolean
  nativeOpen?: boolean
  canDelete?: boolean
}>()
const emit = defineEmits<{
  preview: [id: string]
  original: [url: string]
  file: [id: string, file: KnowledgeOriginalFile]
  native: [id: string, path?: string]
  delete: [source: KnowledgeSource]
}>()
</script>

<template>
  <view class="knowledge-source-list">
    <view
      v-for="source in sources"
      :key="source.id"
      class="knowledge-source-row"
      :class="{ 'knowledge-preview-row': !disabled }"
      @click="!disabled && emit('preview', source.id)"
    >
      <AppIcon
        :name="source.folder ? 'folder' : source.url ? 'link' : 'file'"
        :size="17"
      />
      <view class="knowledge-source-copy">
        <button
          class="knowledge-source-title"
          hover-class="none"
          :title="source.title"
          :disabled="disabled"
          @click.stop="emit('preview', source.id)"
        >
          <text class="ellipsis">{{ source.title }}</text>
        </button>
        <text class="knowledge-muted"
          >{{
            source.folder ? '项目' : knowledgeSourceCategoryLabel(source.type)
          }}{{ source.reflectionRoot ? ' · 后续心得' : '' }} ·
          {{ source.date }} · {{ sourceAvailability(source) }}</text
        >
      </view>
      <view class="knowledge-source-actions">
        <button
          v-if="nativeOpen && (source.file || source.folder)"
          class="knowledge-secondary"
          hover-class="none"
          :disabled="disabled"
          @click.stop="emit('native', source.id, source.folder ? '' : undefined)"
        >
          {{ source.folder ? '打开目录' : '在电脑上打开' }}
        </button>
        <button
          v-else-if="source.file"
          class="knowledge-secondary"
          hover-class="none"
          :disabled="disabled"
          @click.stop="emit('file', source.id, source.file)"
        >
          下载原件
        </button>
        <button
          v-if="source.url"
          class="knowledge-secondary"
          hover-class="none"
          @click.stop="emit('original', source.url)"
        >
          打开原文
        </button>
        <button
          v-if="canDelete"
          class="knowledge-source-delete"
          hover-class="none"
          :aria-label="'删除资料：' + source.title"
          :disabled="disabled"
          @click.stop="emit('delete', source)"
        >
          <AppIcon name="trash" :size="17" />
        </button>
      </view>
    </view>
  </view>
</template>
