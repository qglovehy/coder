<script setup lang="ts">
import { computed } from 'vue'
import { quotaColor } from '@/services/usageWindows'
import { useTheme } from '@/composables/useTheme'

const props = defineProps<{
  percentage: number | null
  compacting: boolean
  rim?: boolean
}>()
const theme = useTheme()
const size = computed(() => (props.rim ? 48 : 16))
const center = computed(() => size.value / 2)
const radius = computed(() => (props.rim ? 23 : 5.5))
const circumference = computed(() => 2 * Math.PI * radius.value)
const viewBox = computed(() => `0 0 ${size.value} ${size.value}`)
const rotation = computed(() => `rotate(-90 ${center.value} ${center.value})`)
const lineCap = computed(() => (props.rim ? 'butt' : 'round'))
// 菜单内的短弧表示压缩等待，按钮外缘始终使用实际占用比例。
const progress = computed(() =>
  props.compacting && !props.rim ? 25 : (props.percentage ?? 0),
)
const progressColor = computed(() =>
  props.compacting
    ? theme.value('--control-accent')
    : quotaColor(100 - progress.value, theme.name.value),
)
const dashOffset = computed(
  () => circumference.value * (1 - progress.value / 100),
)

// App 视图层不创建 SVG 命名空间，使用与小程序相同的圆弧图片。
// #ifndef H5
const ringSource = computed(() => {
  const circle = `cx="${center.value}" cy="${center.value}" r="${radius.value}" fill="none" stroke-width="2"`
  const track = props.rim
    ? ''
    : `<circle ${circle} stroke="${theme.value('--neutral-60')}"/>`
  const arc =
    progress.value > 0
      ? `<circle ${circle} stroke="${progressColor.value}" stroke-linecap="${lineCap.value}" stroke-dasharray="${circumference.value}" stroke-dashoffset="${dashOffset.value}" transform="${rotation.value}"/>`
      : ''

  return (
    'data:image/svg+xml,' +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.value}">${track}${arc}</svg>`,
    )
  )
})
// #endif
</script>

<template>
  <!-- #ifdef H5 -->
  <svg
    class="context-ring"
    :class="{ spinning: compacting, 'context-ring--rim': rim }"
    :width="size"
    :height="size"
    :viewBox="viewBox"
    aria-hidden="true"
  >
    <circle
      v-if="!rim"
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
      :stroke-linecap="lineCap"
      :stroke-dasharray="circumference"
      :stroke-dashoffset="dashOffset"
      :transform="rotation"
    />
  </svg>
  <!-- #endif -->
  <!-- #ifndef H5 -->
  <image
    class="context-ring"
    :class="{ spinning: compacting, 'context-ring--rim': rim }"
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
.context-ring--rim {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.context-ring--rim .context-progress {
  transition: none;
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
