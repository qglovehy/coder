<script setup lang="ts">
import { computed } from 'vue'
import { init, use } from 'echarts/core'
import { RadarChart } from 'echarts/charts'
import { RadarComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { useTheme } from '@/composables/useTheme'
import MarkdownContent from '@/components/MarkdownContent.vue'
import type {
  KnowledgeAnalysis,
  KnowledgeSource,
} from '@coder/protocol/personalKnowledge'
import { profileEvidence } from './profileEvidence'

use([RadarChart, RadarComponent, SVGRenderer])

const props = defineProps<{
  analysis?: KnowledgeAnalysis | null
  sources: KnowledgeSource[]
  disabled: boolean
}>()
const emit = defineEmits<{ source: [id: string]; link: [url: string] }>()
const theme = useTheme()
const dimensions = computed(() =>
  profileEvidence(props.analysis?.findings ?? []),
)
const summary = computed(() =>
  dimensions.value
    .map(({ name, count }) => name + ' ' + count + ' 份')
    .join('，'),
)
const chartImage = computed(() => {
  const values = dimensions.value.map(({ count }) => count)
  const max = Math.max(1, ...values)
  const accent = theme.value('--control-accent')
  const axis = theme.value('--neutral-60')
  const chart = init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    width: 360,
    height: 290,
  })

  try {
    chart.setOption({
      animation: false,
      radar: {
        shape: 'polygon',
        radius: 86,
        splitNumber: 4,
        axisNameGap: 7,
        axisName: {
          color: theme.value('--neutral-aa'),
          fontSize: 13,
          lineHeight: 18,
        },
        indicator: dimensions.value.map(({ name, count }) => ({
          name: name + '\n' + count + ' 份',
          max,
        })),
        axisLine: { lineStyle: { color: axis } },
        splitLine: { lineStyle: { color: axis } },
        splitArea: { show: false },
      },
      series: [
        {
          type: 'radar',
          symbolSize: 5,
          itemStyle: { color: accent },
          lineStyle: { color: accent },
          areaStyle: { color: accent, opacity: 0.23 },
          data: values.some(Boolean) ? [values] : [],
        },
      ],
    })

    return (
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(chart.renderToSVGString())
    )
  } finally {
    chart.dispose()
  }
})
</script>

<template>
  <view class="profile-radar">
    <text class="knowledge-subtitle">画像依据分布</text>
    <text class="knowledge-muted">各维度引用的资料数</text>
    <image
      class="profile-radar-image"
      mode="aspectFit"
      :src="chartImage"
      role="img"
      :aria-label="summary"
    />
    <text
      v-if="!dimensions.some(({ count }) => count)"
      class="knowledge-muted"
      role="status"
      >{{
        analysis?.status === 'running'
          ? '分析中，完成后更新图表'
          : '当前六个维度暂无分析依据'
      }}</text
    >
    <template v-for="item in dimensions" :key="item.name">
      <view v-if="item.count" class="profile-observation">
        <text class="knowledge-subtitle">{{ item.name }}</text>
        <MarkdownContent
          class="profile-description"
          :source="item.description"
          document-emphasis
          compact
          hide-webpage-action
          @link="emit('link', $event)"
        />
        <button
          v-for="id in item.sources"
          :key="id"
          class="profile-citation text-button"
          :disabled="disabled"
          @click="emit('source', id)"
        >
          依据 · {{ sources.find((source) => source.id === id)?.title || id }}
        </button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.profile-observation {
  display: grid;
  gap: 6px;
  padding-block: 12px;
  border-top: 1px solid var(--neutral-33);
}
.profile-description {
  font-size: 14px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  color: var(--neutral-dd);
}
.profile-citation {
  justify-self: start;
  max-width: 100%;
  font-size: 12px;
  text-align: left;
  color: var(--control-accent);
  overflow-wrap: anywhere;
}
</style>
