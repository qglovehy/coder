<script setup lang="ts">
import { useSpeechConfiguration } from '@/composables/useSpeechConfiguration'

const props = defineProps<{
  visible: boolean
  connected: boolean
  revision: number
}>()
const emit = defineEmits<{ configure: [] }>()
const speech = useSpeechConfiguration({
  visible: () => props.visible,
  connected: () => props.connected,
  refresh: () => props.revision,
})
</script>

<template>
  <view class="speech-settings-card workspace-surface workspace-card">
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="speech-settings-row">
      <text class="speech-settings-title">语音识别</text>

      <button
        hover-class="none"
        class="speech-configure-button"
        :disabled="!connected || speech.loading.value"
        aria-label="配置语音识别"
        @click="emit('configure')"
      >
        {{
          speech.loading.value
            ? '读取中…'
            : speech.state.value?.configured
              ? '已配置 · 修改'
              : '配置语音识别'
        }}
      </button>
    </view>

    <text class="speech-settings-note">{{
      !connected
        ? '连接电脑后可配置语音识别'
        : speech.state.value?.configured
          ? '已配置 AppID ' + speech.state.value.appId + '，所有 CLI 共用。'
          : '腾讯云实时语音转文字，点击按钮打开配置弹窗。'
    }}</text>

    <text v-if="speech.error.value" class="error-text" role="alert">{{
      speech.error.value
    }}</text>
  </view>
</template>

<style scoped lang="scss">
.speech-settings-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 10px;
  padding: 14px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-12);
  background: var(--surface-raised);
}
.speech-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.speech-settings-title {
  font-size: 13px;
  color: var(--neutral-dd);
}
.speech-settings-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--neutral-88);
  overflow-wrap: anywhere;
}
.speech-configure-button {
  flex-shrink: 0;
  padding: 7px 10px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-8);
  color: var(--text-link);
  font-size: 12px;
}
</style>
