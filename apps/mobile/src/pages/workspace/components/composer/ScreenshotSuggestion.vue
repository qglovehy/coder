<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'

defineProps<{
  source: string
  name: string
  disabled: boolean
  sendDisabled: boolean
  queue: boolean
}>()
const emit = defineEmits<{ add: []; send: []; dismiss: [] }>()
</script>

<template>
  <view class="screenshot-suggestion" role="group" aria-label="最近截图">
    <view class="screenshot-header">
      <text>要发送这张截图吗？</text>
      <button
        class="screenshot-dismiss"
        hover-class="none"
        role="button"
        tabindex="0"
        aria-label="忽略这张截图"
        @click="emit('dismiss')"
      >
        <AppIcon name="close" :size="12" />
      </button>
    </view>
    <button
      class="screenshot-add"
      hover-class="none"
      role="button"
      :tabindex="disabled ? -1 : 0"
      :disabled="disabled"
      :aria-disabled="disabled"
      :aria-label="'添加截图 ' + name + ' 到输入框'"
      @click="!disabled && emit('add')"
    >
      <image class="screenshot-thumbnail" :src="source" mode="aspectFit" />
      <text>添加到输入框</text>
    </button>
    <button
      class="screenshot-send"
      hover-class="none"
      role="button"
      :tabindex="sendDisabled ? -1 : 0"
      :disabled="sendDisabled"
      :aria-disabled="sendDisabled"
      @click="!sendDisabled && emit('send')"
    >
      {{ queue ? '加入待发送' : '发送截图' }}
    </button>
  </view>
</template>

<style scoped lang="scss">
.screenshot-suggestion {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 156px;
  max-width: 100%;
  padding: 8px;
  box-sizing: border-box;
  border: 1px solid var(--attachment-border);
  border-radius: var(--radius-10);
  background: var(--attachment-background);
  color: var(--attachment-text);
}
.screenshot-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 11px;
}
.screenshot-suggestion :is(button, uni-button) {
  margin: 0;
  font-size: 11px;
}
.screenshot-suggestion :is(button, uni-button)[aria-disabled='true'] {
  opacity: 0.5;
}
.screenshot-suggestion .screenshot-send {
  min-height: 32px;
  color: var(--control-accent);
}
.screenshot-dismiss {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
}
.screenshot-suggestion .screenshot-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px;
  border-radius: var(--radius-6);
  background: var(--surface-canvas);
}
.screenshot-thumbnail {
  flex: none;
  width: 100%;
  height: 88px;
  border-radius: var(--radius-12);
  overflow: hidden;
}
@media (max-height: 450px) {
  .screenshot-suggestion {
    width: 140px;
  }
  .screenshot-thumbnail {
    height: 48px;
  }
}
</style>
