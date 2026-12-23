<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import MotionPresence from '@/components/MotionPresence.vue'
import { computed, nextTick, onBeforeUnmount, shallowRef, watch } from 'vue'
import { dialogNotice, resolveDialog, dismissDialogs } from '../services/dialog'

// 关闭时保留正文，交由公共过渡组件完成退场动画后卸载。
const displayedDialog = shallowRef(dialogNotice.value)
const progress = computed(() => displayedDialog.value?.progress?.())

watch(dialogNotice, (dialog) => {
  if (dialog) {
    displayedDialog.value = dialog

    // #ifdef H5
    if (dialog.progress) {
      void nextTick(() =>
        document.getElementById('app-dialog-progress')?.focus(),
      )
    }
    // #endif
  }
})

onBeforeUnmount(dismissDialogs)

/** Keep Tab within a busy dialog and make its optional action reachable.
 * @param event Keyboard event from the active dialog.
 */
function progressTab(event: KeyboardEvent) {
  if (!progress.value) {
    return
  }

  event.preventDefault()

  // #ifdef H5
  const dialog = document.getElementById('app-dialog-progress')
  const action = !progress.value.cancel?.disabled
    ? dialog?.querySelector<HTMLElement>('[data-progress-action]')
    : undefined
  const focus = action ?? dialog

  focus?.focus()
  // #endif
}
</script>

<template>
  <MotionPresence
    v-for="dialog in displayedDialog ? [displayedDialog] : []"
    :key="dialog.id"
    :visible="dialogNotice?.id === dialog.id"
    class="dialog-backdrop app-dialog-backdrop"
    @click="resolveDialog(dialog.id, false)"
  >
    <view
      :id="dialog.progress ? 'app-dialog-progress' : undefined"
      class="app-dialog dialog-surface workspace-surface"
      :class="{ 'app-dialog-with-progress': dialog.progress }"
      :style="{
        '--dialog-font-size-offset': (dialog.fontSizeOffset ?? 0) + 'px',
      }"
      role="dialog"
      aria-modal="true"
      :aria-label="dialog.title"
      :tabindex="dialog.progress ? -1 : undefined"
      @click.stop
      @keydown.tab="progressTab"
    >
      <view class="workspace-surface-layer" aria-hidden="true" />
      <text class="app-dialog-title">{{ dialog.title }}</text>

      <view v-if="progress" class="app-dialog-progress">
        <view class="app-dialog-progress-label">
          <text role="status">{{ progress.label }}</text>
          <text
            v-if="progress.percent !== undefined"
            class="app-dialog-progress-percent"
          >
            {{ progress.percent }}%
          </text>
        </view>
        <view
          class="app-dialog-progress-track"
          role="progressbar"
          aria-label="迁移进度"
          :aria-valuenow="progress.percent"
        >
          <view
            class="app-dialog-progress-fill"
            :class="{ 'is-indeterminate': progress.percent === undefined }"
            :style="{ width: (progress.percent ?? 32) + '%' }"
          />
        </view>
        <text class="app-dialog-progress-detail">{{ progress.detail }}</text>
        <view v-if="progress.cancel" class="app-dialog-progress-actions">
          <button
            class="app-dialog-cancel"
            role="button"
            data-progress-action
            hover-class="none"
            :disabled="progress.cancel.disabled"
            :aria-disabled="progress.cancel.disabled"
            :tabindex="progress.cancel.disabled ? -1 : 0"
            @click="progress.cancel.action"
            @keydown.enter.stop.prevent="progress.cancel.action"
            @keydown.space.stop.prevent="progress.cancel.action"
          >
            {{ progress.cancel.label }}
          </button>
        </view>
      </view>

      <AppScrollView v-else scroll-y class="app-dialog-content">
        <text>{{ dialog.content }}</text>
      </AppScrollView>

      <view v-if="!dialog.progress" class="app-dialog-actions">
        <button
          v-if="dialog.showCancel !== false"
          class="app-dialog-cancel workspace-surface-control"
          hover-class="none"
          @click="resolveDialog(dialog.id, false)"
        >
          {{ dialog.cancelText || '取消' }}
        </button>

        <button
          class="app-dialog-confirm primary-button"
          hover-class="none"
          @click="resolveDialog(dialog.id, true)"
        >
          {{ dialog.confirmText || '确定' }}
        </button>
      </view>
    </view>
  </MotionPresence>
</template>

<style scoped lang="scss">
.app-dialog-backdrop {
  z-index: 300;
}
.app-dialog {
  width: min(340px, 100%);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-16);
  background: var(--surface-panel);
  color: var(--neutral-e8);
  font-family: var(--font-sans);
}
.app-dialog[tabindex='-1']:focus {
  outline: none;
}
.app-dialog-with-progress {
  width: min(500px, 100%);
  padding: clamp(20px, 5vw, 28px);
  gap: 22px;
}
.app-dialog-title {
  font-size: calc(15px + var(--dialog-font-size-offset, 0px));
  font-weight: 600;
  line-height: 20px;
}
.app-dialog-with-progress .app-dialog-title {
  font-size: 18px;
  line-height: 24px;
}
.app-dialog-progress {
  display: grid;
  gap: 14px;
  font-size: 14px;
  line-height: 22px;
}
.app-dialog-progress-label {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-variant-numeric: tabular-nums;
}
.app-dialog-progress-percent {
  font-size: 16px;
  font-weight: 600;
}
.app-dialog-progress-track {
  height: 8px;
  overflow: hidden;
  border-radius: var(--radius-pill);
  background: var(--neutral-38);
}
.app-dialog-progress-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--control-accent);
  transition: width 180ms ease;
}
.app-dialog-progress-fill.is-indeterminate {
  animation: app-dialog-progress 1.3s ease-in-out infinite alternate;
}
.app-dialog-progress-detail {
  min-height: 20px;
  color: var(--neutral-bb);
}
.app-dialog-progress-actions {
  display: flex;
  justify-content: center;
  margin-top: 4px;
}
.app-dialog-progress-actions > button {
  --button-color: var(--text-error);
  margin: 0;
  padding: 6px 14px;
  min-height: 36px;
  border: 1px solid color-mix(in srgb, var(--text-error) 35%, transparent);
  border-radius: var(--radius-8);
  background: var(--danger-action-background);
  color: var(--text-error);
  font-size: 13px;
  line-height: 20px;
}
.app-dialog-progress-actions > button:not(:disabled):is(:hover, :active) {
  background: color-mix(in srgb, var(--text-error) 22%, transparent);
}
.app-dialog-progress-actions > button:disabled,
.app-dialog-progress-actions > button[disabled] {
  --button-color: var(--neutral-88);
  border-color: var(--neutral-38);
}
@keyframes app-dialog-progress {
  from {
    transform: translateX(0);
  }
  to {
    transform: translateX(210%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .app-dialog-progress-fill {
    animation: none;
    transition: none;
  }
}
.app-dialog-content {
  min-height: 0;
  max-height: min(280px, 45vh);
  font-size: calc(13px + var(--dialog-font-size-offset, 0px));
  line-height: 20px;
  color: var(--neutral-bb);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.app-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.app-dialog-actions > button {
  padding: 7px 12px;
  border-radius: var(--radius-8);
  font-size: calc(13px + var(--dialog-font-size-offset, 0px));
  line-height: 18px;
}
.app-dialog-cancel {
  color: var(--neutral-bb);
}
</style>
