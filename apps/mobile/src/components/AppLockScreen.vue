<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'
import { useAppLockStore } from '../store/appLock'

const lock = useAppLockStore()
const title = computed(() =>
  lock.verified
    ? '验证通过'
    : lock.error
      ? lock.error.includes('已取消')
        ? '验证已取消'
        : '验证未通过'
      : lock.action === 'enable'
        ? '开启指纹解锁'
        : lock.action === 'disable'
          ? '关闭指纹解锁'
          : '解锁 CodeR',
)
</script>

<template>
  <view v-if="lock.panelVisible || lock.privacyVisible" class="app-lock-screen">
    <view
      v-if="lock.panelVisible"
      class="app-lock-card"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
    >
      <view
        class="app-lock-icon"
        :class="{
          'is-verifying': lock.busy,
          'is-verified': lock.verified,
          'is-failed':
            !lock.verified &&
            Boolean(lock.error || (lock.busy && lock.hint.includes('不匹配'))),
        }"
        aria-hidden="true"
      >
        <view v-if="lock.busy" class="app-lock-ring" />

        <view v-if="lock.verified" class="app-lock-check" />

        <AppIcon v-else name="fingerprint" :size="34" />
      </view>

      <text class="app-lock-title">{{ title }}</text>

      <text class="app-lock-note">每天首次进入验证一次，当天重开免验证。</text>

      <text class="app-lock-hint" role="status" aria-live="polite">{{
        lock.verified
          ? '验证成功'
          : lock.busy
            ? lock.hint
            : lock.error
              ? '当前验证已结束，请点击按钮重新验证'
              : '点击下方按钮开始验证'
      }}</text>

      <text v-if="lock.error" class="error-text" role="alert">{{
        lock.error
      }}</text>

      <button
        v-if="!lock.verified && !lock.busy"
        class="app-lock-primary"
        hover-class="none"
        @click="lock.retryFingerprint()"
      >
        {{ lock.error ? '重新验证指纹' : '使用指纹验证' }}
      </button>

      <button
        v-if="lock.credentialReady && !lock.verified"
        class="app-lock-secondary"
        hover-class="none"
        :disabled="lock.method === 'credential'"
        @click="lock.useCredential"
      >
        使用系统锁屏密码
      </button>

      <button
        v-if="!lock.locked && !lock.verified"
        class="app-lock-secondary"
        hover-class="none"
        @click="lock.cancel"
      >
        取消
      </button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.app-lock-screen {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 1000;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  box-sizing: border-box;
  padding: calc(24px + var(--safe-inset-top, 0px))
    calc(24px + var(--safe-inset-right, 0px))
    calc(24px + var(--safe-inset-bottom, 0px))
    calc(24px + var(--safe-inset-left, 0px));
  overflow-y: auto;
  background: var(--surface-canvas);
  color: var(--neutral-e8);
  font-family: var(--font-sans);
}
.app-lock-card {
  flex-shrink: 0;
  margin-top: auto;
  margin-bottom: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  width: 100%;
  max-width: 340px;
  padding: 24px;
  box-sizing: border-box;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-16);
  background: var(--surface-panel);
  text-align: center;
}
.app-lock-icon {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: var(--radius-circle);
  background: var(--surface-dialog);
}
.app-lock-ring {
  position: absolute;
  top: -3px;
  right: -3px;
  bottom: -3px;
  left: -3px;
  box-sizing: border-box;
  border: 2px solid var(--neutral-38);
  border-top-color: var(--neutral-e4);
  border-radius: var(--radius-circle);
  animation: app-lock-spin 1s linear infinite;
}
.is-verified {
  color: var(--toast-success-text);
  animation: app-lock-success 450ms ease-out;
}
.is-failed {
  box-shadow: 0 0 0 2px var(--toast-error-text);
}
.app-lock-check {
  width: 14px;
  height: 26px;
  margin-top: -6px;
  border-right: 3px solid currentColor;
  border-bottom: 3px solid currentColor;
  transform: rotate(45deg);
  animation: app-lock-draw 450ms ease-out forwards;
}
@keyframes app-lock-spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes app-lock-draw {
  from {
    opacity: 0;
    transform: rotate(45deg) scale(0.4);
  }
  to {
    opacity: 1;
    transform: rotate(45deg) scale(1);
  }
}
@keyframes app-lock-success {
  50% {
    transform: scale(1.12);
  }
  to {
    transform: scale(1);
  }
}
.app-lock-title {
  font-size: 18px;
  font-weight: 600;
}
.app-lock-note,
.app-lock-hint {
  color: var(--neutral-99);
  font-size: 12px;
  line-height: 1.7;
}
.app-lock-primary,
.app-lock-secondary {
  width: 100%;
  min-height: 40px;
  padding: 10px 14px;
  box-sizing: border-box;
  border-radius: var(--radius-9);
  font-size: 13px;
}
.app-lock-primary {
  background: var(--neutral-e4);
  color: var(--surface-dialog);
}
.app-lock-secondary {
  color: var(--neutral-bb);
  border: 1px solid var(--neutral-38);
}
</style>
