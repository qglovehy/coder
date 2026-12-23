<script setup lang="ts">
import AppFormDialog from '@/components/AppFormDialog.vue'
import AppIcon from '@/components/AppIcon.vue'
import type { DesktopPetPendingConversation } from '@coder/protocol/desktopPet'

defineProps<{
  visible: boolean
  loading: boolean
  opening: boolean
  error: string
  conversations: DesktopPetPendingConversation[]
}>()

defineEmits<{
  close: []
  retry: []
  select: [conversation: DesktopPetPendingConversation]
}>()
</script>

<template>
  <AppFormDialog
    :visible="visible"
    :busy="opening"
    title="待处理会话"
    @close="$emit('close')"
  >
    <view v-if="loading || opening" class="pending-status" role="status">
      {{ opening ? '正在打开…' : '正在加载…' }}
    </view>
    <view v-else-if="error" class="pending-status" role="alert">
      <text>{{ error }}</text>
      <button class="pending-retry" hover-class="none" @click="$emit('retry')">
        重试
      </button>
    </view>
    <view
      v-else-if="!conversations.length"
      class="pending-status"
      role="status"
    >
      暂无需要回复或审批的会话
    </view>
    <view v-else class="pending-list">
      <button
        v-for="conversation in conversations"
        :key="conversation.id"
        class="pending-row"
        role="button"
        hover-class="none"
        @click="$emit('select', conversation)"
      >
        <text>{{ conversation.name }}</text>
        <AppIcon name="chevron" :size="16" class="pending-chevron" />
      </button>
    </view>
  </AppFormDialog>
</template>

<style scoped lang="scss">
.pending-list {
  display: grid;
  gap: 4px;
}

.pending-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 10px 12px;
  min-height: 40px;
  border-radius: var(--radius-8);
  text-align: left;
  color: var(--neutral-e8);
  background: transparent;
  overflow-wrap: anywhere;
}

.pending-row:hover,
.pending-row:focus-visible,
.pending-retry:hover,
.pending-retry:focus-visible {
  background: var(--neutral-2a);
}

.pending-status {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--neutral-bb);
  font-size: 13px;
}

.pending-chevron {
  flex: 0 0 auto;
  transform: rotate(-90deg);
}

.pending-retry {
  padding: 4px 8px;
  border-radius: var(--radius-8);
  color: var(--neutral-e8);
}
</style>
