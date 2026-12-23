<script setup lang="ts">
import { computed, ref } from 'vue'
import AppInput from '@/components/AppInput.vue'
import { useSpeechConfiguration } from '@/composables/useSpeechConfiguration'
import ConfigurationDialog from './ConfigurationDialog.vue'

const props = defineProps<{ visible: boolean; connected: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const dialog = ref<InstanceType<typeof ConfigurationDialog> | null>(null)
const speech = useSpeechConfiguration({
  visible: () => props.visible,
  connected: () => props.connected,
  saved: () => emit('saved'),
})
const disabled = computed(
  () =>
    !props.connected ||
    !speech.state.value ||
    speech.loading.value ||
    speech.saving.value,
)

/** 让页面的原生返回键复用弹窗关闭保护。 */
function close() {
  dialog.value?.close()
}

defineExpose({ close })
</script>

<template>
  <ConfigurationDialog
    ref="dialog"
    :visible="visible"
    title="配置语音识别"
    :saving="speech.saving.value"
    :loading="speech.loading.value"
    :save-disabled="disabled"
    :read-disabled="!connected"
    save-label="保存语音配置"
    @close="emit('close')"
    @read="speech.read"
    @save="speech.save"
  >
    <text class="configuration-note"
      >腾讯云实时语音转文字。填写 AppID、SecretId 和 SecretKey，所有 CLI
      共用。</text
    >

    <view class="configuration-field">
      <text class="configuration-label">AppID</text>

      <AppInput
        v-model="speech.draft.value.appId"
        label="腾讯云 AppID"
        placeholder="腾讯云账号的数字 AppID"
        :disabled="disabled"
      />
    </view>

    <view class="configuration-field">
      <text class="configuration-label">SecretId</text>

      <AppInput
        v-model="speech.draft.value.secretId"
        label="腾讯云 SecretId"
        :placeholder="
          speech.state.value?.secretIdConfigured
            ? '已配置，留空保持原值'
            : '填写腾讯云 SecretId'
        "
        password
        :disabled="disabled"
      />
    </view>

    <view class="configuration-field">
      <text class="configuration-label">SecretKey</text>

      <AppInput
        v-model="speech.draft.value.secretKey"
        label="腾讯云 SecretKey"
        :placeholder="
          speech.state.value?.secretKeyConfigured
            ? '已配置，留空保持原值'
            : '填写腾讯云 SecretKey'
        "
        password
        :disabled="disabled"
      />
    </view>

    <text class="configuration-note"
      >已有密钥不回显，留空保留。凭据仅保存在电脑配置中，不存入手机偏好；保存后下一次识别生效。</text
    >

    <text v-if="!connected" class="error-text" role="alert"
      >电脑连接已断开，请重新连接后配置。</text
    >

    <text v-if="speech.error.value" class="error-text" role="alert">{{
      speech.error.value
    }}</text>
  </ConfigurationDialog>
</template>
