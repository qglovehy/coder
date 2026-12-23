<script setup lang="ts">
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppInput from '@/components/AppInput.vue'
import type { useRelaySecret } from '@/composables/useRelaySecret'

defineProps<{ state: ReturnType<typeof useRelaySecret> }>()
</script>

<template>
  <AppFormDialog
    :visible="state.visible.value"
    title="中转密钥"
    :busy="state.saving.value"
    :close-on-backdrop="false"
    @close="state.cancel"
  >
    <view class="relay-secret-field">
      <text>RELAY_SECRET</text>

      <AppInput
        :model-value="state.secret.value"
        label="RELAY_SECRET"
        placeholder="填写与中转服务器相同的密钥"
        password
        :disabled="state.saving.value"
        @update:model-value="state.updateSecret"
        @confirm="state.save"
      />

      <text v-if="state.error.value" class="error-text" role="alert">{{
        state.error.value
      }}</text>
    </view>

    <template #footer>
      <button
        class="primary-button"
        hover-class="none"
        :disabled="state.saving.value || !state.secret.value.trim()"
        @click="state.save"
      >
        {{ state.saving.value ? '正在保存并重连…' : '保存并重启代理' }}
      </button>
    </template>
  </AppFormDialog>
</template>

<style scoped lang="scss">
.relay-secret-field {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
  color: var(--neutral-bb);
}
</style>
