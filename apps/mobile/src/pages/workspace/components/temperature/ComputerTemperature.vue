<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import type { RemoteTemperature } from '@/types/protocol'
import {
  temperaturePresentation,
  temperatureColor,
} from '@/services/computerTemperature'
import { useTheme } from '@/composables/useTheme'
import { showDialog } from '@/services/dialog'

const props = defineProps<{
  snapshot: RemoteTemperature | null
  connected: boolean
  now: number
  compact?: boolean
}>()
const presentation = computed(() =>
  temperaturePresentation(props.snapshot, props.connected, props.now),
)
const theme = useTheme()
const color = computed(() =>
  temperatureColor(
    presentation.value.available ? (props.snapshot?.celsius ?? null) : null,
    theme.name.value,
  ),
)
const fillHeight = computed(
  () => Math.min(100, Math.max(0, props.snapshot?.celsius ?? 0)) + '%',
)

/** 分别展示电脑系统温度与显卡温度及各自来源。 */
function showDetails() {
  void showDialog({
    title: '电脑温度',
    content: presentation.value.detail,
    showCancel: false,
    confirmText: '知道了',
  })
}
</script>

<template>
  <button
    v-if="presentation.available"
    hover-class="none"
    class="icon-button header-metric-button computer-temperature"
    :class="{ hot: presentation.hot, 'header-metric-icon': compact }"
    :style="{ color }"
    :data-tooltip="presentation.detail"
    :aria-label="'查看电脑温度 · ' + presentation.detail"
    @click="showDetails"
  >
    <view class="thermometer-symbol" aria-hidden="true">
      <AppIcon name="thermometer" :size="18" />

      <view class="thermometer-interior">
        <view class="thermometer-level" :style="{ height: fillHeight }">
          <view class="thermometer-liquid">
            <view class="thermometer-column" />

            <view class="thermometer-bulb" />
          </view>
        </view>
      </view>
    </view>

    <text v-if="!compact" class="temperature-value">{{
      presentation.label
    }}</text>
  </button>
</template>

<style scoped lang="scss">
.thermometer-symbol {
  position: relative;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}
.thermometer-interior {
  position: absolute;
  left: 6.5px;
  bottom: 1.7px;
  width: 5px;
  height: 13px;
}
.thermometer-level {
  position: absolute;
  bottom: 0;
  width: 100%;
  overflow: hidden;
}
.thermometer-liquid {
  position: absolute;
  bottom: 0;
  width: 100%;
  height: 13px;
}
.thermometer-column {
  position: absolute;
  top: 0;
  left: 1.5px;
  width: 2px;
  height: 11px;
  border-radius: var(--radius-1) var(--radius-1) var(--radius-none)
    var(--radius-none);
  background: currentColor;
}
.thermometer-bulb {
  position: absolute;
  bottom: 0;
  width: 5px;
  height: 5px;
  border-radius: var(--radius-circle);
  background: currentColor;
}
.temperature-value {
  font-size: 12px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
