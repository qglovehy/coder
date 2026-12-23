<script setup lang="ts">
import MotionPresence from '@/components/MotionPresence.vue'
import { computed, ref } from 'vue'
import type { RemoteContextUsage } from '@/types/protocol'
import { formatTokens } from '@/utils/format'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import { describeContextUsage } from '@/services/contextUsage'
import ContextUsageIcon from './ContextUsageIcon.vue'

const props = defineProps<{
  usage: RemoteContextUsage | null
  compacting: boolean
  canCompact: boolean
  compactAvailable?: boolean
  compactHint?: string
  showUsage?: boolean
}>()
const emit = defineEmits<{ compact: [] }>()
const visible = ref(false)
const position = usePopoverPosition(visible, 250)
const details = computed(() => describeContextUsage(props.usage))

useOutsideDismiss(visible, '.context-control')

/** 页面切换操作区域时收起上下文信息。 */
function dismiss() {
  visible.value = false
}

defineExpose({ dismiss })

/** 显式确认压缩，并先收起信息弹窗。 */
function compact() {
  if (!props.canCompact) {
    return
  }

  visible.value = false

  emit('compact')
}
</script>

<template>
  <view class="context-control" :class="{ 'context-control-with-usage': showUsage }">
    <button
      :id="position.anchorId"
      hover-class="none"
      class="context-trigger"
      role="button"
      tabindex="0"
      :data-omni-keyboard="showUsage ? '' : undefined"
      :class="{ 'context-trigger-with-usage': showUsage }"
      :aria-label="
        compacting ? '正在压缩上下文…' : '上下文用量 · ' + details.summary
      "
      @click="visible = !visible"
    >
      <ContextUsageIcon
        :percentage="details.percentage"
        :compacting="compacting"
      />
      <text v-if="showUsage" class="context-summary">{{
        compacting ? '压缩中…' : details.summary
      }}</text>
    </button>

    <view v-if="visible" class="context-dismiss" @click="visible = false" />

    <MotionPresence
      :visible="visible"
      class="context-popover workspace-surface"
      :style="position.style.value"
    >
      <view class="workspace-surface-layer" aria-hidden="true" />
      <text class="context-title">上下文窗口</text>

      <text v-if="details.percentage !== null"
        >{{ Math.round(details.percentage) }}% 已用</text
      >

      <text v-if="details.usedTokens !== null"
        >已用 {{ formatTokens(details.usedTokens) }} token{{
          details.contextWindow !== null
            ? '，共 ' + formatTokens(details.contextWindow)
            : ''
        }}</text
      >

      <text v-else class="context-note"
        >当前会话尚未提供统计，后续回复时实时更新</text
      >

      <text
        v-if="details.usedTokens !== null && details.percentage === null"
        class="context-note"
        >窗口上限未提供</text
      >

      <button
        v-if="compactAvailable !== false"
        hover-class="none"
        class="compact-action workspace-surface-control"
        :disabled="!canCompact"
        @click="compact"
      >
        {{ compacting ? '正在压缩上下文…' : '压缩上下文' }}
      </button>

      <text v-if="compactHint" class="context-note">{{ compactHint }}</text>

      <text v-if="compactAvailable !== false" class="context-note"
        >压缩可能消耗模型额度</text
      >
    </MotionPresence>
  </view>
</template>

<style scoped lang="scss">
.context-control {
  position: relative;
  flex-shrink: 0;
}
.context-control-with-usage {
  flex-shrink: 1;
  min-width: 0;
}
.context-trigger {
  border: 0;
  box-shadow: none;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-circle);
  display: flex;
  align-items: center;
  justify-content: center;
}
.context-trigger::after {
  border: 0;
}
.context-control .context-trigger-with-usage {
  width: auto;
  max-width: 100%;
  height: auto;
  min-height: 32px;
  gap: 5px;
  padding-block: 4px;
  padding-inline: 5px;
  color: var(--neutral-cc);
  font-size: 12px;
  text-align: end;
}
.context-summary {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.context-dismiss {
  position: fixed;
  inset: 0;
  z-index: 44;
}
.context-popover {
  position: absolute;
  z-index: 45;
  bottom: calc(100% + 12px);
  right: -40px;
  width: 230px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--neutral-48);
  background: var(--surface-raised);
  border-radius: var(--radius-12);
  box-shadow: none;
  font-size: 13px;
  color: var(--neutral-cc);
}
.context-title {
  font-weight: 600;
  color: var(--neutral-ee);
}
.context-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--neutral-99);
}
.compact-action {
  border: 0;
  border-radius: var(--radius-7);
  padding: 9px;
  background-color: var(--liquid-glass-fill, var(--neutral-29));
  color: var(--text-action);
  font-size: 13px;
}
</style>
