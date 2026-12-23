<script setup lang="ts">
import type { MixedTreeItem } from '../src/mixedAnswer'

defineProps<{ items: MixedTreeItem[] }>()
</script>

<template>
  <view class="answer-tree workspace-surface-control" role="list" aria-label="目录结构">
    <view
      v-for="(item, index) in items"
      :key="index"
      class="answer-tree-row"
      role="listitem"
      :aria-label="
        '第 ' +
        (item.depth + 1) +
        ' 层，' +
        item.name +
        (item.description ? '，' + item.description : '')
      "
      :style="{ marginInlineStart: item.depth * 12 + 'px' }"
    >
      <text class="answer-tree-name" selectable>{{ item.name }}</text>
      <text
        v-if="item.description"
        class="answer-tree-description"
        selectable
        >{{ item.description }}</text
      >
    </view>
  </view>
</template>

<style scoped>
.answer-tree {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  padding: 9px;
  border-radius: var(--radius-10);
  background: var(--surface-raised);
}

.answer-tree-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 9px;
  min-width: 0;
  padding: 5px 8px;
  border-inline-start: 2px solid var(--neutral-55);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.answer-tree-name {
  font-family: ui-monospace, Consolas, monospace;
  font-weight: 600;
}

.answer-tree-description {
  color: var(--neutral-aa);
}
</style>
