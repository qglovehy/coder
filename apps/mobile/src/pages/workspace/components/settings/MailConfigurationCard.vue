<script setup lang="ts">
defineProps<{ connected: boolean; configured: boolean }>()
const emit = defineEmits<{ configure: [] }>()
</script>

<template>
  <view class="mail-configuration-card workspace-surface workspace-card">
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="mail-heading">
      <text class="mail-label">SMTP 发信服务</text>

      <button
        hover-class="none"
        class="mail-button"
        :disabled="!connected"
        aria-label="配置 SMTP 发信服务"
        @click="emit('configure')"
      >
        {{ configured ? '已配置 · 修改' : '配置发信服务' }}
      </button>
    </view>

    <text class="mail-note">{{
      connected ? '配置邮箱和电脑提醒。' : '连接电脑后可配置发信服务。'
    }}</text>
  </view>
</template>

<style scoped lang="scss">
.mail-configuration-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 10px;
  padding: 14px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-12);
  background: var(--surface-raised);
}
.mail-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.mail-label {
  font-size: 13px;
  color: var(--neutral-dd);
}
.mail-note {
  font-size: 12px;
  line-height: 1.6;
  color: var(--neutral-88);
  overflow-wrap: anywhere;
}
.mail-button {
  flex-shrink: 0;
  padding: 7px 10px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-8);
  color: var(--text-link);
  font-size: 12px;
}
</style>
