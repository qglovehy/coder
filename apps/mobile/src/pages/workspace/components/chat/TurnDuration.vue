<script setup lang="ts">
import type { TurnTiming } from '@/services/turnDuration'
import { useTurnDuration } from '@/composables/useTurnDuration'

const props = defineProps<{ turn: TurnTiming }>()
const { label } = useTurnDuration(() => props.turn)
</script>

<template>
  <view class="turn-duration">
    <text>{{ label }}</text>
  </view>
</template>

<style scoped lang="scss">
.turn-duration {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  min-width: 0;
  color: var(--neutral-88);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
