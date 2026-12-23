<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RemotePermissionMode } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'
import MotionPresence from '@/components/MotionPresence.vue'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'

type ReviewMode = 'automatic' | 'review'

const props = defineProps<{
  mode?: RemotePermissionMode
  reviewMode?: ReviewMode
  showCaption?: boolean
  disabled?: boolean
  busy?: boolean
  available?: boolean
  askAvailable?: boolean
}>()
const emit = defineEmits<{
  change: [mode: RemotePermissionMode]
  review: [mode: ReviewMode]
}>()
const open = ref(false)
const currentMode = computed(() => props.reviewMode ?? props.mode ?? 'full')
const options = computed(() =>
  props.reviewMode
    ? [
        { id: 'automatic' as const, label: '按任务确认' },
        { id: 'review' as const, label: '先核对再执行' },
      ]
    : [
        { id: 'full' as const, label: '完全访问' },
        { id: 'ask' as const, label: '操作前询问' },
      ],
)
const label = computed(
  () => options.value.find(({ id }) => id === currentMode.value)?.label,
)
const position = usePopoverPosition(open, 180, 'above', 130, 'absolute')

useOutsideDismiss(open, '.permission-control')

/** 页面切换操作区域时收起权限选择。 */
function dismiss() {
  open.value = false
}

defineExpose({ dismiss })

watch(
  () => props.disabled || props.busy,
  (disabled) => {
    if (disabled) {
      open.value = false
    }
  },
)

/** 提交当前会话的权限或助手日常任务的确认方式。
 * @param mode 用户选择的模式。
 */
function select(mode: RemotePermissionMode | ReviewMode) {
  if (
    props.disabled ||
    props.busy ||
    props.available === false ||
    (mode === 'ask' && props.askAvailable === false)
  ) {
    return
  }

  open.value = false

  if (mode === currentMode.value) {
    return
  }

  if (mode === 'automatic' || mode === 'review') {
    emit('review', mode)
  } else {
    emit('change', mode)
  }
}
</script>

<template>
  <view class="permission-control">
    <button
      :id="position.anchorId"
      hover-class="none"
      class="permission-trigger"
      role="button"
      :tabindex="
        showCaption && !disabled && !busy && available !== false ? 0 : undefined
      "
      :data-omni-keyboard="showCaption ? '' : undefined"
      :class="{ 'permission-trigger-full': currentMode === 'full' }"
      :disabled="disabled || busy || available === false"
      :aria-label="'会话权限：' + label"
      :aria-expanded="open"
      :title="
        available === false
          ? '更新电脑代理后可选择权限'
          : currentMode === 'full'
            ? '完全访问，操作直接执行'
            : '当前会话权限'
      "
      @click="open = !open"
    >
      <AppIcon v-if="busy" name="refresh" :size="17" />
      <view v-else class="permission-shield" aria-hidden="true" />

      <text
        class="permission-caption"
        :class="{ 'permission-caption-visible': showCaption }"
        >{{ label }}</text
      >

      <AppIcon name="chevron" :size="10" />
    </button>

    <view
      v-if="open"
      class="permission-dismiss"
      aria-hidden="true"
      @click="open = false"
    />

    <MotionPresence
      :visible="open"
      class="permission-menu"
      :style="position.style.value"
    >
      <button
        v-for="option in options"
        :key="option.id"
        hover-class="none"
        role="button"
        :tabindex="
          showCaption && (option.id !== 'ask' || askAvailable !== false)
            ? 0
            : undefined
        "
        :data-omni-keyboard="showCaption ? '' : undefined"
        :disabled="option.id === 'ask' && askAvailable === false"
        :aria-pressed="currentMode === option.id"
        :class="{ 'permission-option-full': option.id === 'full' }"
        :title="
          option.id === 'ask' && askAvailable === false
            ? '当前 CLI 不支持远程工具审批'
            : option.id === 'full'
              ? '完全访问，操作直接执行'
              : option.label
        "
        @click="select(option.id)"
      >
        <view class="permission-option-label">
          <text
            >{{ option.label
            }}{{
              option.id === 'ask' && askAvailable === false ? '（不支持）' : ''
            }}</text
          >
          <text v-if="option.id === 'full'" class="permission-option-note"
            >操作直接执行</text
          >
        </view>

        <AppIcon v-if="currentMode === option.id" name="check" :size="14" />
      </button>
    </MotionPresence>
  </view>
</template>

<style scoped lang="scss">
.permission-control {
  position: relative;
  flex-shrink: 0;
}
.permission-control .permission-trigger {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding: 4px;
  border-radius: var(--radius-6);
  color: var(--button-color, var(--neutral-aa));
  font-size: 11px;
  white-space: nowrap;
}
.permission-trigger-full {
  --button-color: var(--toast-warning-text);
}
.permission-shield {
  flex: none;
  width: 17px;
  height: 17px;
  background: currentColor;
  mask: url('/static/icons/shield-alert.svg') center / contain no-repeat;
}
.permission-dismiss {
  position: fixed;
  inset: 0;
  z-index: 49;
}
.permission-menu {
  position: absolute;
  z-index: 50;
  width: 180px;
  box-sizing: border-box;
  padding: 5px;
  border: 1px solid var(--attachment-border);
  border-radius: var(--radius-10);
  background: var(--attachment-background);
}
.permission-menu button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 38px;
  width: 100%;
  padding: 8px 10px;
  border-radius: var(--radius-6);
  font-size: 12px;
}
.permission-menu button:disabled {
  opacity: 0.45;
}
.permission-menu .permission-option-full {
  color: var(--toast-warning-text);
}
.permission-option-label {
  display: grid;
  gap: 2px;
  text-align: start;
}
.permission-option-note {
  font-size: 11px;
}
@media (max-width: 699px) {
  .permission-caption:not(.permission-caption-visible) {
    display: none;
  }
}
</style>
