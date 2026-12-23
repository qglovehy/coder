<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import { computed, ref, watch } from 'vue'
import type { FileChangeSummary } from '@/services/fileChanges'
import AppIcon from '@/components/AppIcon.vue'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import { usePopoverPosition } from '@/composables/usePopoverPosition'

const props = defineProps<{
  files: FileChangeSummary[]
  threadId: string
}>()
const open = ref(false)
const position = usePopoverPosition(open, 320, 'above', 360, 'fixed', 8, {
  centered: true,
  topBoundary: '.omni-header, .workspace-header',
})
const selectedPath = ref('')
const selected = computed(() =>
  props.files.find((file) => file.path === selectedPath.value),
)
const totals = computed(() =>
  props.files.reduce(
    (result, file) => ({
      added: result.added + (file.added ?? 0),
      removed: result.removed + (file.removed ?? 0),
      unknown: result.unknown || file.added === null || file.removed === null,
      known: result.known || file.added !== null || file.removed !== null,
    }),
    { added: 0, removed: 0, unknown: false, known: false },
  ),
)

useOutsideDismiss(open, '.file-changes-summary')

watch(
  () => props.threadId,
  () => {
    open.value = false

    selectedPath.value = ''
  },
)
</script>

<template>
  <view
    v-if="files.length"
    class="file-changes-summary"
    :style="{ '--changes-count': files.length }"
  >
    <view v-if="open" class="changes-dismiss" @click="open = false" />

    <button
      :id="position.anchorId"
      hover-class="none"
      class="changes-pill workspace-surface-control"
      aria-label="查看文件变更"
      :aria-expanded="open"
      @click="open = !open"
    >
      <view class="changes-pill-label">
        <text>{{ files.length }} 个文件已更改</text>

        <text v-if="totals.known" class="diff-added">+{{ totals.added }}</text>

        <text v-if="totals.known" class="diff-removed"
          >-{{ totals.removed }}</text
        >

        <text
          v-if="totals.unknown"
          class="counts-unknown"
          data-tooltip="部分文件无文本行数统计"
          >*</text
        >
      </view>
    </button>

    <view
      v-if="open"
      class="changes-popover workspace-surface-control"
      :style="{ ...position.style.value, overflowY: 'hidden' }"
      role="dialog"
      aria-label="本轮文件变更"
      @keydown.esc="open = false"
    >
      <view v-if="selected" class="change-heading">
        <button
          hover-class="none"
          class="change-back"
          aria-label="返回文件列表"
          @click="selectedPath = ''"
        >
          <AppIcon name="chevron" :size="13" />
        </button>

        <text class="file-name" :data-tooltip="selected.path">{{
          selected.name
        }}</text>
      </view>

      <AppScrollView v-if="selected" class="changes-detail" scroll-y>
        <text class="diff-text" selectable>{{
          selected.diff || 'CLI 未提供该文件的文本 diff。'
        }}</text>
      </AppScrollView>

      <AppScrollView v-else class="changes-list" scroll-y>
        <button
          v-for="file in files"
          :key="file.path"
          hover-class="none"
          class="change-file"
          :data-tooltip="file.path"
          :aria-label="'查看 ' + file.path + ' 的变更'"
          @click="selectedPath = file.path"
        >
          <text class="file-name">{{ file.name }}</text>

          <view class="change-counts">
            <text v-if="file.added !== null" class="diff-added"
              >+{{ file.added }}</text
            >

            <text v-if="file.removed !== null" class="diff-removed"
              >-{{ file.removed }}</text
            >

            <text
              v-if="file.added === null || file.removed === null"
              class="counts-unknown"
              >—</text
            >
          </view>
        </button>
      </AppScrollView>

      <text v-if="totals.unknown" class="counts-hint"
        >* 部分文件没有文本行数统计</text
      >
    </view>
  </view>
</template>

<style scoped lang="scss">
.file-changes-summary {
  display: flex;
  min-width: 0;
  font-size: 13px;
}
.changes-pill {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 30px;
  height: 30px;
  box-sizing: border-box;
  padding: 5px 12px;
  border-radius: var(--radius-16);
  background: var(--surface-model);
  color: var(--neutral-dd);
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.changes-pill-label {
  min-width: 0;
  overflow: hidden;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.changes-pill-label > :is(text, uni-text) {
  white-space: nowrap;
}
.changes-pill-label :is(.diff-added, .diff-removed, .counts-unknown) {
  margin-inline-start: 5px;
}
.changes-pill:not(:disabled):is(:hover, :active) {
  background: var(--surface-model);
}
.changes-dismiss {
  position: fixed;
  inset: 0;
  pointer-events: auto;
}
.changes-popover {
  position: fixed;
  z-index: 1;
  display: flex;
  flex-direction: column;
  padding-block: 6px;
  border-radius: var(--radius-14);
  background: var(--surface-model);
  color: var(--neutral-e8);
  box-shadow: 0 8px 28px var(--overlay-0005);
  pointer-events: auto;
}
.changes-list,
.changes-detail {
  flex: 0 1 auto;
  min-height: 0;
  max-height: min(310px, 44vh);
  overflow: hidden;
}
.changes-list {
  height: min(calc(var(--changes-count) * 38px), 310px, 44vh);
}
.changes-detail {
  height: min(270px, 40vh);
}
.change-file,
.change-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 38px;
  margin-inline: 6px;
  padding: 9px 10px;
  border-radius: var(--radius-8);
  text-align: left;
}
.change-file {
  width: calc(100% - 12px);
}
.change-file:hover,
.change-file:focus-visible {
  background: var(--hover-12);
}
.file-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.change-counts {
  display: flex;
  gap: 4px;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.diff-added {
  color: var(--diff-added);
}
.diff-removed {
  color: var(--diff-removed);
}
.counts-unknown,
.counts-hint {
  color: var(--neutral-99);
}
.counts-hint {
  flex-shrink: 0;
  padding: 6px 16px;
  font-size: 12px;
}
.change-back {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  transform: rotate(180deg);
}
.diff-text {
  display: block;
  padding: 8px 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12px;
  line-height: 1.65;
}
</style>
