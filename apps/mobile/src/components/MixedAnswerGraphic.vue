<script setup lang="ts">
import { computed, ref } from 'vue'
import { useTheme } from '@/composables/useTheme'
import {
  mixedBlockMarkdown,
  mixedChartTable,
} from '@coder/protocol/mixedAnswerMarkdown'
import AppMixedGraphic from './AppMixedGraphic.vue'
import AppFormDialog from './AppFormDialog.vue'
import MarkdownContent from './MarkdownContent.vue'
import MixedAnswerTable from '@coder/mixed-answer/vue/table'
import { flowPoints, type Graphic } from './graphicLayout'

const props = defineProps<{ block: Graphic }>()
const theme = useTheme()
const expanded = ref(false)
const textOnly = ref(false)
const failure = ref('')
const request = computed(() =>
  JSON.stringify({
    graphic: props.block,
    color: theme.value('--neutral-dd'),
    accent: theme.value('--control-accent'),
    surface: theme.value('--surface-dialog'),
    success: theme.value('--status-online'),
    warning: theme.value('--status-offline'),
    danger: theme.value('--text-error'),
  }),
)
const flowHeight = computed(() =>
  props.block.type === 'flowchart'
    ? Math.min(
        1000,
        Math.max(
          220,
          Math.max(...flowPoints(props.block).map(({ y }) => y)) + 104,
        ),
      ) + 'px'
    : undefined,
)
const chartTable = computed(() =>
  props.block.type === 'chart' ? mixedChartTable(props.block) : undefined,
)
const supported = computed(() => {
  let available = failure.value !== request.value

  // #ifdef MP-WEIXIN
  available = false
  // #endif

  return available
})

/** Switch both views to the accessible text when ECharts reports an error.
 * @param failedRequest Serialized graphic that failed to render.
 */
function showFallback(failedRequest: string) {
  if (failedRequest === request.value) {
    failure.value = failedRequest

    expanded.value = false
  }
}
</script>

<template>
  <view class="mixed-figure" :style="{ '--mixed-graphic-height': flowHeight }">
    <AppMixedGraphic
      v-if="supported && !textOnly"
      class="workspace-surface-control"
      :request="request"
      @failed="showFallback"
    />
    <template v-else>
      <MixedAnswerTable v-if="chartTable" v-bind="chartTable" />
      <MarkdownContent v-else :source="mixedBlockMarkdown(block)" />
    </template>
    <view v-if="supported" class="mixed-graphic-actions">
      <button
        class="text-button workspace-surface-control"
        hover-class="none"
        @click="textOnly = !textOnly"
      >
        {{ textOnly ? '查看图形' : chartTable ? '查看数据' : '查看流程文字' }}
      </button>
      <button
        v-if="!textOnly"
        class="text-button workspace-surface-control"
        hover-class="none"
        @click="expanded = true"
      >
        放大查看
      </button>
    </view>
    <AppFormDialog
      :visible="expanded"
      :title="chartTable ? '图表' : '流程图'"
      @close="expanded = false"
    >
      <AppMixedGraphic
        v-if="expanded"
        class="mixed-graphic-expanded"
        :request="request"
        @failed="showFallback"
      />
    </AppFormDialog>
  </view>
</template>

<style scoped>
.mixed-figure {
  min-width: 0;
}

.mixed-graphic-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 6px;
}

.mixed-graphic-expanded {
  --mixed-graphic-height: min(62vh, 580px);
}
</style>
