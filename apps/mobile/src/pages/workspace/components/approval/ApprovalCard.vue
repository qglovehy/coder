<script setup lang="ts">
import type { RemoteApproval } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'

defineProps<{ approval: RemoteApproval; busy: boolean }>()
const emit = defineEmits<{
  decide: [approval: RemoteApproval, decision: 'accept' | 'decline']
}>()
</script>

<template>
  <view class="approval-card">
    <view class="approval-title">
      <AppIcon name="clock" :size="16" />

      <text>{{
        approval.kind === 'command' ? '请求执行命令' : '请求修改文件'
      }}</text>
    </view>

    <text class="approval-description">{{ approval.description }}</text>

    <text v-if="approval.reason" class="muted">{{ approval.reason }}</text>

    <view class="approval-actions">
      <button
        hover-class="none"
        class="secondary-button"
        :disabled="busy"
        @click="emit('decide', approval, 'decline')"
      >
        拒绝
      </button>

      <button
        hover-class="none"
        class="primary-button"
        :disabled="busy"
        @click="emit('decide', approval, 'accept')"
      >
        {{ busy ? '正在处理…' : '允许本次操作' }}
      </button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.approval-card {
  margin: 0 auto 12px;
  width: calc(100% - 48px);
  max-width: 712px;
  box-sizing: border-box;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--surface-approval);
  border: 1px solid var(--border-approval);
  border-radius: var(--radius-13);
}
.approval-title {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-approval);
  font-size: 12px;
}
.approval-description {
  font:
    12px/1.6 ui-monospace,
    Consolas,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 130px;
  overflow-y: auto;
}
.approval-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.approval-actions button {
  font-size: 11px;
  padding: 8px 12px;
}
</style>
