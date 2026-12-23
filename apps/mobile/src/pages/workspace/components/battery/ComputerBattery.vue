<script setup lang="ts">
import { computed } from 'vue'
import type { RemoteBattery } from '@/types/protocol'
import { batteryPresentation } from '@/services/computerBattery'
import { quotaColor } from '@/services/usageWindows'
import { useTheme } from '@/composables/useTheme'

const props = defineProps<{
  snapshot: RemoteBattery | null
  connected: boolean
  compact?: boolean
}>()
const theme = useTheme()
const presentation = computed(() =>
  batteryPresentation(props.snapshot, props.connected),
)
const charging = computed(
  () => props.connected && props.snapshot?.charging === true,
)
let iconExtension = 'png'

// #ifdef H5
iconExtension = 'svg'
// #endif
const chargingSource = '/static/icons/battery-charging.' + iconExtension
const fillWidth = computed(() =>
  props.connected && props.snapshot?.status === 'available'
    ? (props.snapshot.percent ?? 0) + '%'
    : '0%',
)
const color = computed(() =>
  props.connected &&
  props.snapshot?.status === 'available' &&
  props.snapshot.percent !== null
    ? quotaColor(props.snapshot.percent, theme.name.value)
    : 'var(--neutral-aa)',
)
</script>

<template>
  <view
    v-if="presentation.available"
    class="computer-battery"
    :style="{ color }"
    :data-tooltip="presentation.detail"
    :aria-label="presentation.detail"
    role="img"
  >
    <view class="battery-symbol" aria-hidden="true">
      <view class="battery-body">
        <view class="battery-interior">
          <view class="battery-fill" :style="{ width: fillWidth }" />
        </view>
      </view>

      <view class="battery-terminal" />

      <image
        v-if="charging"
        class="battery-bolt"
        :src="chargingSource"
        mode="scaleToFill"
      />
    </view>

    <text v-if="!compact" class="battery-percent">{{
      presentation.label
    }}</text>
  </view>
</template>

<style scoped lang="scss">
.computer-battery {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  color: var(--neutral-aa);
}
.battery-symbol {
  position: relative;
  width: 24px;
  height: 14px;
  flex-shrink: 0;
}
.battery-body {
  position: absolute;
  top: 1px;
  left: 0;
  width: 22px;
  height: 12px;
  box-sizing: border-box;
  border: 1px solid var(--neutral-ee);
  border-radius: var(--radius-3);
  overflow: hidden;
}
.battery-interior {
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: var(--radius-2);
}
.battery-fill {
  height: 100%;
  background: currentColor;
  border-radius: var(--radius-2);
}
.battery-terminal {
  position: absolute;
  top: 5px;
  right: 0;
  width: 2px;
  height: 4px;
  border-radius: var(--radius-none) var(--radius-1) var(--radius-1)
    var(--radius-none);
  background: var(--neutral-ee);
}
.battery-bolt {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
}
.battery-percent {
  font-size: 12px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
