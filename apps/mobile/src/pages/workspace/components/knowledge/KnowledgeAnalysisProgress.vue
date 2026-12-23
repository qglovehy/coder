<script setup lang="ts">
import { computed } from 'vue'
import type { KnowledgeAnalysis } from '@coder/protocol/personalKnowledge'
import AppProgress from '@/components/AppProgress.vue'
import { formatTurnDuration } from '@/services/turnDuration'

const props = defineProps<{ analysis: KnowledgeAnalysis; connected: boolean }>()
const running = computed(() => props.analysis.status === 'running')
const total = computed(() => props.analysis.sourceIds.length)
const step = computed(() => props.analysis.progress)
const phase = computed(() => {
  if (props.analysis.status === 'failed') {
    return '分析中断'
  }

  if (!running.value) {
    return '分析完成'
  }

  if (!props.connected) {
    return '连接已断开，等待同步进度'
  }

  if (props.analysis.stage === 'validation') {
    return '正在核对引用的资料'
  }

  switch (step.value?.phase) {
    case 'preparing':
      return '正在准备资料'
    case 'answers':
      return '正在整理补充回答'
    case 'reading':
      return '正在分析第 ' + step.value.batch + ' 批资料'
    case 'merging':
      return '正在合并分析结果，还剩 ' + step.value.remaining + ' 组'
    case 'final':
      return '正在汇总个人画像'
    default:
      return '模型正在分析资料'
  }
})
</script>

<template>
  <view class="knowledge-analysis-progress">
    <view class="progress-heading">
      <text role="status" aria-live="polite">
        {{ phase }}<template v-if="!running || analysis.reviewed === undefined"> · {{ total }} 份资料</template>
      </text>
      <text v-if="analysis.elapsedMs !== undefined" class="knowledge-muted">
        {{ running ? '已用' : '用时' }} {{ formatTurnDuration(analysis.elapsedMs) }}
      </text>
    </view>
    <AppProgress
      v-if="running && analysis.reviewed !== undefined"
      label="已分析资料"
      :value="analysis.reviewed"
      :total="total"
      unit="份"
    />
    <view
      v-if="running && connected && step?.waitingMs !== undefined"
      class="progress-wait"
    >
      <text v-if="step.retry === 'output'" class="knowledge-muted">上次输出被截断，正在重试</text>
      <text v-else-if="step.retry === 'context'" class="knowledge-muted">内容过长，正在缩短请求重试</text>
      <text class="knowledge-muted">等待模型回复 {{ formatTurnDuration(step.waitingMs) }}</text>
    </view>
  </view>
</template>

<style scoped>
.knowledge-analysis-progress {
  display: grid;
  gap: 10px;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.progress-heading,
.progress-wait {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
}
.progress-heading {
  justify-content: space-between;
}
</style>
