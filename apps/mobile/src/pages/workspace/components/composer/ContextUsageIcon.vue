<script setup lang="ts">
import { computed } from 'vue'
import { quotaColor } from '@/services/usageWindows'
import { useTheme } from '@/composables/useTheme'

const props = defineProps<{
  percentage: number | null
  compacting: boolean
  arc?: boolean
}>()
const theme = useTheme()
const size = computed(() => (props.arc ? 48 : 16))
const center = computed(() => size.value / 2)
const radius = 5.5
// The 48px dock graphic uses the same 38% radius as the effort dots below it.
const arcRadius = 48 * 0.38
const diagonal = arcRadius / Math.sqrt(2)
const arcPath = `M ${24 - diagonal} ${24 - diagonal} A ${arcRadius} ${arcRadius} 0 0 1 ${24 + diagonal} ${24 - diagonal}`
const length = computed(() =>
  props.arc ? (Math.PI * arcRadius) / 2 : 2 * Math.PI * radius,
)
const viewBox = computed(() => `0 0 ${size.value} ${size.value}`)
const rotation = computed(() => `rotate(-90 ${center.value} ${center.value})`)
// 底栏短弧保留实际用量，详情里的圆形图标仍用旋转提示压缩中。
const progress = computed(() =>
  props.compacting && !props.arc ? 25 : (props.percentage ?? 0),
)
const progressColor = computed(() =>
  props.compacting
    ? theme.value('--control-accent')
    : quotaColor(100 - progress.value, theme.name.value),
)
const dashOffset = computed(() => length.value * (1 - progress.value / 100))

// App 视图层不创建 SVG 命名空间，使用与小程序相同的圆弧图片。
// #ifndef H5
const ringSource = computed(() => {
  const shape = props.arc
    ? `path d="${arcPath}" stroke-linecap="round"`
    : `circle cx="${center.value}" cy="${center.value}" r="${radius}"`
  const track = `<${shape} fill="none" stroke-width="2" stroke="${theme.value('--neutral-60')}"/>`
  const indicator =
    progress.value > 0
      ? `<${shape} fill="none" stroke-width="2" stroke="${progressColor.value}" stroke-dasharray="${length.value}" stroke-dashoffset="${dashOffset.value}"${props.arc ? '' : ` stroke-linecap="round" transform="${rotation.value}"`}/>`
      : ''

  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.value}">${track}${indicator}</svg>`,
    )
  )
})
// #endif
</script>

<template>
  <!-- #ifdef H5 -->
  <svg
    class="context-ring"
    :class="{ spinning: compacting && !arc, 'context-ring--arc': arc }"
    :width="size"
    :height="size"
    :viewBox="viewBox"
    aria-hidden="true"
  >
    <template v-if="arc">
      <path
        :d="arcPath"
        fill="none"
        stroke="var(--neutral-60)"
        stroke-width="2"
        stroke-linecap="round"
      />
      <path
        v-if="progress > 0"
        class="context-progress"
        :d="arcPath"
        fill="none"
        :stroke="progressColor"
        stroke-width="2"
        stroke-linecap="round"
        :stroke-dasharray="length"
        :stroke-dashoffset="dashOffset"
      />
    </template>
    <template v-else>
      <circle
        :cx="center"
        :cy="center"
        :r="radius"
        fill="none"
        stroke="var(--neutral-60)"
        stroke-width="2"
      />
      <circle
        v-if="progress > 0"
        class="context-progress"
        :cx="center"
        :cy="center"
        :r="radius"
        fill="none"
        :stroke="progressColor"
        stroke-width="2"
        stroke-linecap="round"
        :stroke-dasharray="length"
        :stroke-dashoffset="dashOffset"
        :transform="rotation"
      />
    </template>
  </svg>
  <!-- #endif -->
  <!-- #ifndef H5 -->
  <image
    class="context-ring"
    :class="{ spinning: compacting && !arc, 'context-ring--arc': arc }"
    :src="ringSource"
    aria-hidden="true"
  />
  <!-- #endif -->
</template>

<style scoped>
.context-ring {
  display: block;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
.context-ring--arc {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.context-progress {
  transition:
    stroke-dashoffset 240ms ease,
    stroke 240ms ease;
}
@media (prefers-reduced-motion: reduce) {
  .context-ring.spinning {
    animation: none;
  }
  .context-progress {
    transition: none;
  }
}
</style>
