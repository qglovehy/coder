<script setup lang="ts">
import AppIcon from './AppIcon.vue'

export interface AttachmentDisplay {
  key?: string
  id?: string
  name: string
  size: number
  mime: string
  preview?: string
  status?: string
  progress?: number
  error?: string
  unavailableReason?: string
}

defineProps<{
  files: AttachmentDisplay[]
  removable?: boolean
  screenshots?: boolean
}>()
const emit = defineEmits<{ remove: [key: string]; preview: [key: string] }>()

/** 显示文件大小，采用与附件卡片一致的简短单位。
 * @param size 文件字节数。
 */
function fileSize(size: number) {
  return size >= 1024 * 1024
    ? (size / 1024 / 1024).toFixed(1) + ' MB'
    : Math.max(1, Math.round(size / 1024)) + ' KB'
}
</script>

<template>
  <view
    v-if="files.length"
    class="attachment-strip"
    :class="{ 'screenshot-strip': screenshots }"
  >
    <view
      v-for="file in files"
      :key="file.key || file.id"
      class="attachment-card"
      :class="{
        'image-card': file.preview,
        'attachment-failed': file.status === 'error',
      }"
    >
      <view v-if="screenshots && file.preview" class="attachment-content">
        <image
          class="attachment-thumbnail"
          :src="file.preview"
          :aria-label="file.name"
          mode="aspectFit"
        />
      </view>

      <button
        v-else
        hover-class="none"
        class="attachment-content"
        :aria-label="
          file.unavailableReason
            ? file.name + ' · ' + file.unavailableReason
            : screenshots
              ? '重新读取 ' + file.name
              : '预览 ' + file.name
        "
        :data-tooltip="file.unavailableReason"
        @click="emit('preview', file.key || file.id || '')"
      >
        <image
          v-if="file.preview"
          class="attachment-thumbnail"
          :src="file.preview"
          :mode="screenshots ? 'aspectFit' : 'aspectFill'"
        />

        <view v-else class="attachment-file-icon"
          ><AppIcon
            :name="file.mime.startsWith('image/') ? 'picture' : 'file'"
            :size="23"
        /></view>

        <view v-if="!file.preview" class="attachment-copy">
          <text class="attachment-name">{{ file.name }}</text>

          <text class="attachment-meta">{{
            file.unavailableReason ||
            (file.status === 'error'
              ? '上传失败 · 重新发送可重试'
              : file.status === 'uploading'
                ? '上传中 ' + (file.progress || 0) + '%'
                : fileSize(file.size))
          }}</text>
        </view>

        <view
          v-if="file.preview && file.status === 'uploading'"
          class="attachment-image-status"
          >{{ file.progress || 0 }}%</view
        >

        <view
          v-if="file.preview && file.status === 'error'"
          class="attachment-image-status"
          >上传失败</view
        >
      </button>

      <button
        v-if="removable"
        hover-class="none"
        class="attachment-remove"
        :aria-label="'移除 ' + file.name"
        @click.stop="emit('remove', file.key || file.id || '')"
      >
        <AppIcon name="close" :size="12" />
      </button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.attachment-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  max-height: 190px;
  overflow-y: auto;
  padding: 6px 6px 2px 0;
}
.screenshot-strip {
  max-height: none;
  overflow: visible;
  padding: 8px 0;
}
.screenshot-strip .image-card {
  width: 100%;
  max-width: 560px;
  height: 280px;
}
@media (max-width: 699px) {
  .screenshot-strip .image-card {
    height: 190px;
  }
}
.attachment-card {
  position: relative;
  flex-shrink: 0;
  width: 210px;
  max-width: 100%;
  height: var(--attachment-tile-size, 76px);
  border: 1px solid var(--attachment-border);
  border-radius: var(--radius-12);
  background: var(--attachment-background);
}
.attachment-content {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 100%;
  padding: 6px 12px;
  border-radius: inherit;
  text-align: left;
}
.image-card {
  width: var(--attachment-tile-size, 76px);
}
.image-card .attachment-content {
  padding: 0;
  overflow: hidden;
}
.attachment-thumbnail {
  width: 100%;
  height: 100%;
  border-radius: inherit;
}
.attachment-file-icon {
  flex-shrink: 0;
}
.attachment-copy {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.attachment-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--attachment-text);
}
.attachment-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--attachment-muted);
}
.attachment-remove {
  position: absolute;
  top: -5px;
  right: -5px;
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--attachment-border);
  border-radius: var(--radius-circle);
  background: var(--attachment-close);
}
.attachment-image-status {
  position: absolute;
  inset: auto 0 0;
  padding: 5px;
  font-size: 10px;
  text-align: center;
  background: var(--attachment-overlay);
  color: var(--attachment-text);
}
.attachment-failed {
  border-color: var(--text-error);
}
</style>
