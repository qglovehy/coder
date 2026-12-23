<script setup lang="ts">
defineProps<{
  headings: readonly string[]
  rows: readonly { label: string; values: readonly string[] }[]
}>()
</script>

<template>
  <view class="answer-comparison workspace-surface-control" role="table">
    <view
      class="answer-comparison-row answer-comparison-heading"
      :style="{
        gridTemplateColumns: `minmax(90px, 0.8fr) repeat(${headings.length}, minmax(110px, 1fr))`,
      }"
      role="row"
    >
      <text role="columnheader">项目</text>
      <text v-for="heading in headings" :key="heading" role="columnheader">{{
        heading
      }}</text>
    </view>
    <view
      v-for="(row, index) in rows"
      :key="index"
      class="answer-comparison-row"
      :style="{
        gridTemplateColumns: `minmax(90px, 0.8fr) repeat(${headings.length}, minmax(110px, 1fr))`,
      }"
      role="row"
    >
      <text class="answer-comparison-label" role="rowheader">{{
        row.label
      }}</text>
      <text
        v-for="(value, valueIndex) in row.values"
        :key="valueIndex"
        role="cell"
        selectable
        >{{ value }}</text
      >
    </view>
  </view>
</template>

<style scoped>
.answer-comparison {
  display: grid;
  min-width: 0;
  overflow-x: auto;
  border-radius: var(--radius-10);
}

.answer-comparison-row {
  display: grid;
  min-width: max-content;
}

.answer-comparison-row > text {
  padding: 9px 12px;
  overflow-wrap: anywhere;
}

.answer-comparison-row + .answer-comparison-row {
  border-top: 1px solid var(--hover-08);
}

.answer-comparison-heading {
  color: var(--neutral-ee);
  background-color: var(--workspace-option-hover, var(--surface-dialog));
  font-size: 12px;
  font-weight: 650;
}

.answer-comparison-label {
  color: var(--neutral-aa);
}
</style>
