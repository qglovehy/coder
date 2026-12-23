<script setup lang="ts">
import { useMixedHost } from './host'
import type { MixedSummaryItem } from '../src/mixedAnswer'

const { MarkdownContent } = useMixedHost()

defineProps<{ items: readonly MixedSummaryItem[] }>()
const emit = defineEmits<{ link: [url: string] }>()

/** 为旧消息里没有颜色字段的状态标题补上对应颜色。
 * @param item 当前摘要卡片。
 */
function tone(item: MixedSummaryItem) {
  if (item.tone) {
    return item.tone
  }

  if (['失败', '未通过', '错误'].some((word) => item.label.includes(word))) {
    return 'danger'
  }

  if (
    ['未验证', '待验证', '检查中', '待处理'].some((word) =>
      item.label.includes(word),
    )
  ) {
    return 'warning'
  }

  if (['完成', '通过', '成功'].some((word) => item.label.includes(word))) {
    return 'success'
  }

  return 'info'
}
</script>

<template>
  <view class="answer-summary" role="list" aria-label="摘要">
    <view
      v-for="(item, index) in items"
      :key="index"
      class="answer-summary-item workspace-surface-control"
      :class="'answer-summary-' + tone(item)"
      role="listitem"
    >
      <view class="answer-summary-label">
        <text class="answer-summary-dot" aria-hidden="true" />
        <text>{{ item.label }}</text>
      </view>
      <MarkdownContent
        class="answer-summary-value"
        :source="item.value"
        compact
        document-emphasis
        reply-layout
        @link="emit('link', $event)"
      />
    </view>
  </view>
</template>

<style scoped>
.answer-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: 10px;
  min-width: 0;
}

.answer-summary-item {
  display: grid;
  align-content: start;
  gap: 8px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
  overflow-wrap: anywhere;
  line-height: 1.5;
}

.answer-summary-label {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 15px;
  font-weight: 650;
  overflow-wrap: anywhere;
}

.answer-summary-value {
  min-width: 0;
  color: var(--neutral-dd);
  font-size: 13px;
  font-weight: 400;
  overflow-wrap: anywhere;
}

.answer-summary-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: var(--radius-circle);
  background: currentColor;
}

.answer-summary-success .answer-summary-label {
  color: var(--status-online);
}

.answer-summary-warning .answer-summary-label {
  color: var(--status-offline);
}

.answer-summary-danger .answer-summary-label {
  color: var(--text-error);
}

.answer-summary-info .answer-summary-label {
  color: var(--text-link);
}
</style>
