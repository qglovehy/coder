<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useMixedHost } from './host'

const { AppScrollView } = useMixedHost()

const props = defineProps<{ headers: string[]; rows: string[][] }>()
const pageSize = 20
const page = ref(1)
const pageCount = computed(() => Math.ceil(props.rows.length / pageSize))
const pageRows = computed(() => {
  const start = (page.value - 1) * pageSize

  return props.rows.slice(start, start + pageSize)
})

watch([() => props.rows, () => props.rows.length], () => {
  page.value = 1
})

/** 切换到表格的指定页。
 * @param nextPage 要显示的页码。
 */
function changePage(nextPage: number) {
  page.value = Math.max(1, Math.min(nextPage, pageCount.value))
}
</script>

<template>
  <view class="mixed-table-container">
    <AppScrollView
      class="mixed-table-scroll workspace-surface-control"
      scroll-x
      aria-label="可横向滚动的数据表"
    >
      <view
        class="mixed-table"
        role="table"
        :style="{ '--mixed-columns': headers.length }"
      >
        <view class="mixed-row mixed-header" role="row">
          <text
            v-for="(header, index) in headers"
            :key="index"
            class="mixed-cell"
            role="columnheader"
            >{{ header }}</text
          >
        </view>
        <view
          v-for="(row, index) in pageRows"
          :key="index"
          class="mixed-row"
          role="row"
        >
          <text
            v-for="(cell, column) in row"
            :key="column"
            class="mixed-cell"
            role="cell"
            selectable
            >{{ cell }}</text
          >
        </view>
      </view>
    </AppScrollView>
    <view
      v-if="pageCount > 1"
      class="mixed-table-pagination"
      role="navigation"
      aria-label="表格分页"
    >
      <button
        class="mixed-table-page-button workspace-surface-control"
        hover-class="none"
        :disabled="page <= 1"
        @click="changePage(page - 1)"
      >
        上一页
      </button>
      <text class="mixed-table-page-status" role="status">
        第 {{ page }} / {{ pageCount }} 页
      </text>
      <button
        class="mixed-table-page-button workspace-surface-control"
        hover-class="none"
        :disabled="page >= pageCount"
        @click="changePage(page + 1)"
      >
        下一页
      </button>
    </view>
  </view>
</template>

<style scoped>
.mixed-table-container,
.mixed-table-scroll {
  width: 100%;
  min-width: 0;
}

.mixed-table-scroll {
  box-sizing: border-box;
  overflow: hidden;
  background-color: var(
    --surface-raised,
    color-mix(in srgb, currentColor 12%, transparent)
  );
  border: 1px solid
    var(--hover-12, color-mix(in srgb, currentColor 16%, transparent));
  border-radius: var(--radius-10, 10px);
}

.mixed-table {
  display: block;
  min-width: calc(var(--mixed-columns) * 92px);
  font-size: 13px;
  line-height: 1.5;
}

.mixed-row {
  display: grid;
  grid-template-columns: repeat(var(--mixed-columns), minmax(0, 1fr));
}

.mixed-row + .mixed-row {
  border-top: 1px solid
    var(--hover-12, color-mix(in srgb, currentColor 16%, transparent));
}

.mixed-row:nth-child(odd):not(.mixed-header) {
  background-color: var(
    --hover-08,
    color-mix(in srgb, currentColor 6%, transparent)
  );
}

.mixed-cell {
  padding: 8px;
  white-space: normal;
  overflow-wrap: anywhere;
}

.mixed-header {
  font-weight: 650;
  color: var(--neutral-ee);
  background-color: var(--workspace-option-hover, var(--surface-dialog));
}

.mixed-table-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px 12px;
  padding-top: 8px;
}

.mixed-table-page-button {
  min-height: 36px;
  margin: 0;
  padding: 0 10px;
  border: 0;
  border-radius: var(--radius-6, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.mixed-table-page-button::after {
  border: 0;
}

.mixed-table-page-button:disabled {
  opacity: 0.45;
  cursor: default;
}

.mixed-table-page-status {
  color: var(--neutral-aa, inherit);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
