<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import MotionPresence from './MotionPresence.vue'
import AppIcon from './AppIcon.vue'

const props = withDefaults(
  defineProps<{
    visible: boolean
    title: string
    bodyKey?: string
    busy?: boolean
    closeOnBackdrop?: boolean
    placement?: 'center' | 'right'
    fullscreenOnNarrow?: boolean
    scrollBody?: boolean
    escapeEnabled?: boolean
  }>(),
  {
    bodyKey: '',
    busy: false,
    closeOnBackdrop: true,
    placement: 'center',
    scrollBody: true,
    escapeEnabled: true,
  },
)
const emit = defineEmits<{ close: [] }>()

/** 忙碌时保留弹窗，其他时候交由调用方关闭并清理表单草稿。 */
function close() {
  if (!props.busy) {
    emit('close')
  }
}

defineExpose({ close })

/** Let an open picker handle Escape before closing its enclosing form.
 * @param event Keyboard event from the form or one of its controls.
 */
function pickerOwnsEscape(event: KeyboardEvent) {
  return Boolean(
    (event.target as Element | null)?.closest?.(
      '[data-model-picker-open], [data-datetime-picker-open]',
    ),
  )
}

// #ifdef H5
/** 处理弹窗快捷键，阻止 Escape 同时关闭后方浮层。
 * @param event 当前浏览器键盘事件。
 */
function onDialogKeydown(event: KeyboardEvent) {
  if (props.visible && props.escapeEnabled && event.key === 'Escape') {
    if (
      pickerOwnsEscape(event) ||
      (event.target as Element | null)?.closest?.(
        '[role="listbox"], [aria-haspopup="listbox"][aria-expanded="true"]',
      )
    ) {
      return
    }

    event.preventDefault()

    event.stopImmediatePropagation()

    close()
  }
}

onMounted(() => document.addEventListener('keydown', onDialogKeydown, true))

onBeforeUnmount(() =>
  document.removeEventListener('keydown', onDialogKeydown, true),
)
// #endif
</script>

<template>
  <MotionPresence
    :visible="visible"
    class="dialog-backdrop app-form-dialog-backdrop"
    :class="{
      'app-form-dialog-drawer': placement === 'right',
      'app-form-dialog-narrow-fullscreen': placement === 'center' && fullscreenOnNarrow,
    }"
  >
    <view
      class="app-form-dialog-dismiss"
      aria-hidden="true"
      @click.stop="closeOnBackdrop && close()"
    />

    <view
      class="app-form-dialog dialog-surface workspace-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      @click.stop
      @keydown.esc.stop.prevent="
        escapeEnabled && !pickerOwnsEscape($event) && close()
      "
    >
      <view class="workspace-surface-layer" aria-hidden="true" />
      <view class="app-form-dialog-heading">
        <slot name="heading"
          ><text>{{ title }}</text></slot
        >

        <button
          hover-class="none"
          class="icon-button"
          :aria-label="'关闭' + title"
          :disabled="busy"
          @click="close"
        >
          <AppIcon name="close" :size="18" />
        </button>
      </view>

      <slot name="toolbar" />

      <view
        :key="bodyKey"
        class="app-form-dialog-body"
        :class="{ 'app-form-dialog-body-contained': !scrollBody }"
      >
        <slot />
      </view>

      <view v-if="$slots.footer" class="app-form-dialog-footer">
        <slot name="footer" />
      </view>
    </view>
  </MotionPresence>
</template>

<style scoped lang="scss">
.app-form-dialog-backdrop {
  z-index: 120;
}
.app-form-dialog-dismiss {
  position: absolute;
  inset: 0;
}
.app-form-dialog-backdrop .app-form-dialog.dialog-surface {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(var(--app-form-dialog-width, 480px), 100%);
  height: var(--app-form-dialog-height, auto);
  max-height: calc(
    var(--viewport-height, 100vh) -
      32px - var(--safe-inset-top, 0px) - var(--safe-inset-bottom, 0px)
  );
  padding: var(--app-form-dialog-padding, 20px 0);
  gap: var(--app-form-dialog-gap, 18px);
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: var(--app-form-dialog-border, 1px solid var(--neutral-38));
  border-radius: var(--radius-16);
  background: var(--surface-panel);
}
.app-form-dialog-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  padding: 0 20px;
  font-size: 15px;
  font-weight: 600;
}
.app-form-dialog-body {
  flex: var(--app-form-dialog-body-flex, 0 1 auto);
  min-height: 0;
  min-width: 0;
  padding: var(--app-form-dialog-body-padding, 0 20px);
  overflow-y: auto;
  overscroll-behavior-y: contain;
}
.app-form-dialog-body-contained {
  display: flex;
  overflow: hidden;
}
.app-form-dialog-footer {
  flex-shrink: 0;
  min-width: 0;
  padding: 0 20px;
}
.app-form-dialog-backdrop.app-form-dialog-drawer {
  align-items: stretch;
  justify-content: flex-end;
  padding: var(--safe-inset-top, 0px) var(--safe-inset-right, 0px)
    var(--safe-inset-bottom, 0px) 0;
}
.app-form-dialog-drawer .app-form-dialog.dialog-surface {
  width: min(var(--app-form-dialog-drawer-width, 420px), 100%);
  height: 100%;
  max-height: 100%;
  border-radius: var(--radius-16) var(--radius-none) var(--radius-none)
    var(--radius-16);
  gap: 12px;
}
.app-form-dialog-drawer .app-form-dialog-body {
  flex: 1;
}
.app-form-dialog-drawer :deep(.dialog-surface) {
  transform: translateX(24px);
}
.app-form-dialog-drawer.shown :deep(.dialog-surface) {
  transform: translateX(0);
}
@media (max-width: 768px) {
  .app-form-dialog-backdrop.app-form-dialog-narrow-fullscreen {
    align-items: flex-start;
    padding: var(--safe-inset-top, 0px) var(--safe-inset-right, 0px)
      var(--safe-inset-bottom, 0px) var(--safe-inset-left, 0px);
  }
  .app-form-dialog-narrow-fullscreen .app-form-dialog.dialog-surface {
    width: 100%;
    height: 100%;
    max-height: calc(
      var(--viewport-height, 100vh) -
        var(--safe-inset-top, 0px) - var(--safe-inset-bottom, 0px)
    );
    border: 0;
    border-radius: 0;
  }
}
@media (max-width: 420px) {
  .app-form-dialog-drawer .app-form-dialog.dialog-surface {
    border-radius: var(--radius-none);
  }
}
</style>
