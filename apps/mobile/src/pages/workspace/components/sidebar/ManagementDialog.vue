<script setup lang="ts">
import MotionPresence from '@/components/MotionPresence.vue'
import { computed, ref, watch } from 'vue'

import AppInput from '@/components/AppInput.vue'
import AppIcon from '@/components/AppIcon.vue'

const props = defineProps<{
  target: { name: string } | null
  action: 'project' | 'rename' | 'archive'
  loading: boolean
  error: string
}>()
const emit = defineEmits<{ close: []; submit: [name: string] }>()
const name = ref('')
const project = computed(() => props.action === 'project')
const title = computed(() =>
  project.value
    ? '重命名项目'
    : props.action === 'rename'
      ? '重命名会话'
      : '归档会话',
)
const disabled = computed(
  () =>
    props.loading ||
    (props.action !== 'archive' &&
      (!name.value.trim() || name.value.length > 100)),
)

watch(
  () => props.target,
  (target) => {
    name.value = target?.name || ''
  },
  { immediate: true },
)

/** 提交名称或确认归档，等待中禁止重复提交。 */
function submit() {
  if (!disabled.value) {
    emit('submit', name.value.trim())
  }
}
</script>

<template>
  <MotionPresence
    :visible="Boolean(target)"
    class="dialog-backdrop"
    @click="action === 'archive' && !loading && emit('close')"
  >
    <view
      :class="project ? 'rename-dialog' : 'thread-dialog'"
      class="dialog-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      @click.stop
    >
      <view class="dialog-title-row">
        <text>{{ title }}</text>

        <button
          hover-class="none"
          class="icon-button"
          :aria-label="project ? '关闭项目改名' : '关闭会话管理'"
          :disabled="loading"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="18" />
        </button>
      </view>

      <text v-if="project" class="muted"
        >修改项目展示名称，电脑文件夹路径保持不变。</text
      >
      <AppInput
        v-if="action !== 'archive'"
        v-model="name"
        :label="project ? '新项目名称' : '会话名称'"
        :placeholder="project ? '项目名称' : '输入会话名称'"
        :disabled="loading"
        @confirm="submit"
      />

      <text v-else class="muted archive-description"
        >将「{{ target?.name }}」移出列表。记录会归档保存。</text
      >

      <text v-if="error" class="error-text" role="alert">{{ error }}</text>

      <view class="dialog-actions">
        <button
          hover-class="none"
          class="secondary-button"
          :disabled="loading"
          @click="emit('close')"
        >
          取消
        </button>

        <button
          hover-class="none"
          class="primary-button"
          :disabled="disabled"
          @click="submit"
        >
          {{ loading ? '正在保存…' : action === 'archive' ? '归档' : '保存' }}
        </button>
      </view>
    </view>
  </MotionPresence>
</template>

<style scoped lang="scss">
.thread-dialog,
.rename-dialog {
  --popup-font-size-offset: 0px;
  display: flex;
  flex-direction: column;
  gap: 20px;
  width: min(400px, 100%);
  padding: 24px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-18);
  background: var(--surface-panel);
  font-size: 14px;
}
.dialog-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 16px;
  font-weight: 600;
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
.archive-description {
  font-size: 14px;
}
</style>
