<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import { useActivityLogs } from '@/composables/useActivityLogs'
import type { ActivityLogFile } from '@coder/protocol/activityLogs'

const props = defineProps<{ visible: boolean; connected: boolean }>()
const logs = useActivityLogs(
  () => props.visible,
  () => props.connected,
)
const choosing = ref(false)
const selectedFile = computed(() =>
  logs.files.value.find((file) => file.id === logs.selected.value),
)

/** 显示连接时间，保留毫秒以区分短时间内的多次连接。
 * @param file 电脑返回的日志文件。
 */
function connectionTime(file: ActivityLogFile) {
  return (
    file.name.slice(0, 8).replace(new RegExp('-', 'g'), ':') +
    '.' +
    file.name.slice(9, 12)
  )
}

/** 显示文件大小，完整内容仍保存在电脑端。
 * @param file 当前日志文件。
 */
function fileSize(file: ActivityLogFile) {
  return Math.max(1, Math.ceil(file.bytes / 1024)) + ' KB'
}

/** 选择日志并收起内联列表。
 * @param id 所选日志文件标识。
 */
function selectFile(id: string) {
  choosing.value = false

  void logs.selectFile(id)
}

watch([() => props.visible, () => props.connected, logs.day], () => {
  choosing.value = false
})
</script>

<template>
  <view class="activity-log-panel" role="region" aria-label="日志管理">
    <view class="log-heading">
      <text class="log-title">日志</text>

      <text class="log-retention">最近 7 天</text>

      <button
        hover-class="none"
        class="icon-button"
        aria-label="刷新日志"
        :disabled="!connected || !logs.supported.value || logs.loading.value"
        @click="logs.refresh()"
      >
        <AppIcon name="refresh" :size="16" />
      </button>
    </view>

    <text v-if="!connected" class="log-status" role="status"
      >连接电脑后查看日志</text
    >

    <text v-else-if="!logs.supported.value" class="log-status" role="status"
      >更新电脑代理后可查看日志</text
    >

    <template v-else>
      <AppScrollView
        v-if="logs.days.value.length"
        scroll-x
        class="log-days"
        role="group"
        aria-label="日志日期"
      >
        <view class="log-day-options">
          <button
            v-for="day in logs.days.value"
            :key="day"
            hover-class="none"
            class="text-button log-day"
            :class="{ selected: day === logs.day.value }"
            :aria-label="day"
            :aria-pressed="day === logs.day.value"
            @click="logs.refresh(day)"
          >
            {{ day.slice(5).replace('-', '/') }}
          </button>
        </view>
      </AppScrollView>

      <view v-if="logs.files.value.length" class="log-file-selector">
        <button
          hover-class="none"
          class="text-button log-file-trigger"
          aria-label="选择连接日志"
          :aria-expanded="choosing"
          :disabled="logs.loading.value"
          @click="choosing = !choosing"
        >
          <AppIcon name="clock" :size="15" />

          <text class="log-file-time">{{
            selectedFile ? connectionTime(selectedFile) : '选择连接'
          }}</text>

          <text v-if="selectedFile" class="log-file-size">{{
            fileSize(selectedFile)
          }}</text>

          <AppIcon
            name="chevron"
            :size="12"
            class="log-chevron"
            :class="{ expanded: choosing }"
          />
        </button>

        <AppScrollView
          v-if="choosing"
          scroll-y
          class="log-files"
          role="group"
          aria-label="连接日志"
        >
          <button
            v-for="file in logs.files.value"
            :key="file.id"
            hover-class="none"
            class="text-button log-file-option"
            :aria-pressed="file.id === logs.selected.value"
            :aria-label="connectionTime(file) + ' · ' + fileSize(file)"
            @click="selectFile(file.id)"
          >
            <text class="log-file-time">{{ connectionTime(file) }}</text>

            <text class="log-file-size">{{ fileSize(file) }}</text>

            <AppIcon
              v-if="file.id === logs.selected.value"
              name="check"
              :size="14"
            />
          </button>

          <button
            v-if="logs.hasMore.value"
            hover-class="none"
            class="text-button log-more"
            :disabled="logs.loading.value"
            @click="logs.refresh(logs.day.value, true)"
          >
            {{ logs.loading.value ? '加载中…' : '加载更多' }}
          </button>
        </AppScrollView>
      </view>

      <text
        v-if="logs.loading.value || logs.reading.value"
        class="log-status"
        role="status"
        >正在读取…</text
      >

      <text
        v-else-if="!logs.files.value.length && !logs.error.value"
        class="log-status"
        role="status"
        >暂无日志</text
      >

      <view v-if="logs.page.value" class="log-preview-section">
        <view class="log-actions">
          <text class="log-preview-label">{{
            logs.page.value.offset > 0 ? '最新 64 KB' : '预览'
          }}</text>

          <button
            hover-class="none"
            class="text-button"
            :disabled="logs.copying.value"
            @click="logs.copy(true)"
          >
            复制路径
          </button>

          <button
            hover-class="none"
            class="text-button"
            :disabled="logs.copying.value || !logs.page.value.text"
            @click="logs.copy()"
          >
            复制预览
          </button>
        </view>

        <AppScrollView :key="logs.selected.value" scroll-y class="log-preview">
          <text selectable class="log-text">{{
            logs.page.value.text || '暂无内容'
          }}</text>
        </AppScrollView>
      </view>
    </template>

    <text
      v-if="
        logs.error.value ||
        logs.storageError.value ||
        logs.activityLogError.value
      "
      class="error-text"
      role="alert"
      >{{
        logs.error.value ||
        logs.storageError.value ||
        logs.activityLogError.value
      }}</text
    >
  </view>
</template>

<style scoped lang="scss">
.activity-log-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.log-heading,
.log-actions,
.log-file-trigger,
.log-file-option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.log-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--neutral-dd);
}
.log-retention {
  flex: 1;
  font-size: 11px;
  color: var(--neutral-88);
}
.log-status {
  padding: 12px 0;
  font-size: 12px;
  color: var(--neutral-88);
}
.log-days {
  width: 100%;
  height: 38px;
  border-bottom: 1px solid var(--neutral-33);
}
.log-day-options {
  display: flex;
  width: max-content;
  min-width: 100%;
}
.log-day {
  flex: 1 0 48px;
  min-height: 36px;
  padding: 0 6px;
  font-size: 12px;
  white-space: nowrap;
  color: var(--neutral-88);
  border-bottom: 2px solid transparent;
}
.log-day.selected {
  color: var(--neutral-ee);
  border-bottom-color: var(--neutral-bb);
}
.log-file-selector {
  min-width: 0;
}
.log-file-trigger {
  width: 100%;
  min-height: 40px;
  padding: 0 10px;
  background: var(--hover-08);
  color: var(--neutral-bb);
}
.log-file-time {
  flex: 1;
  min-width: 0;
  text-align: left;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.log-file-size {
  font-size: 11px;
  color: var(--neutral-88);
}
.log-chevron {
  flex-shrink: 0;
  transform: rotate(90deg);
}
.log-chevron.expanded {
  transform: rotate(-90deg);
}
.log-files {
  height: 160px;
  max-height: 26vh;
  width: 100%;
  margin-top: 4px;
  border-bottom: 1px solid var(--neutral-33);
}
.log-file-option {
  width: 100%;
  min-height: 36px;
  padding: 0 10px;
  color: var(--neutral-bb);
}
.log-file-option[aria-pressed='true'] {
  background: var(--hover-08);
  color: var(--neutral-ee);
}
.log-more {
  width: 100%;
  min-height: 36px;
  font-size: 12px;
  color: var(--neutral-88);
}
.log-preview-section {
  min-width: 0;
}
.log-actions {
  gap: 14px;
  margin-bottom: 6px;
}
.log-preview-label {
  flex: 1;
  font-size: 11px;
  color: var(--neutral-88);
}
.log-actions .text-button {
  flex-shrink: 0;
  min-height: 32px;
  font-size: 12px;
  color: var(--neutral-bb);
}
.log-actions .text-button,
.log-actions .text-button:is(:hover, :active) {
  background: var(--transparent);
}
.log-preview {
  width: 100%;
  height: 300px;
  max-height: 42vh;
  border-radius: var(--radius-6);
  background: var(--surface-canvas);
}
.log-text {
  display: block;
  padding: 12px;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  color: var(--neutral-bb);
}
</style>
