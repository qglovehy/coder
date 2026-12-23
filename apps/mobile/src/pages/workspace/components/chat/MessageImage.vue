<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import type { RemoteAttachment } from '@/types/protocol'
import { transport } from '@/services/transport'
import { usePreferencesStore } from '@/store/preferences'
import MessageAttachments from './MessageAttachments.vue'

const props = defineProps<{
  projectId: string
  threadId: string
  itemId: string
}>()
const preferences = usePreferencesStore()
const file = ref<RemoteAttachment | null>(null)
const loading = ref(false)
const error = ref('')
let revision = 0
let disposed = false

/** 从已校验的会话记录获取图片附件，切换会话或代理后丢弃旧响应。 */
async function load() {
  const ticket = ++revision

  file.value = null

  error.value = ''

  if (!props.projectId || !props.threadId || !props.itemId) {
    loading.value = false

    error.value = '此记录没有可读取的图片来源'

    return
  }

  loading.value = true

  try {
    const result = await transport.request<RemoteAttachment>('image.prepare', {
      projectId: props.projectId,
      threadId: props.threadId,
      itemId: props.itemId,
    })

    if (disposed || ticket !== revision) {
      return
    }

    if (result.kind !== 'image') {
      throw new Error('此记录不是可预览图片')
    }

    file.value = result
  } catch (cause) {
    if (!disposed && ticket === revision) {
      const message =
        cause instanceof Error ? cause.message : '图片读取失败，请重试'

      error.value =
        message === '暂不支持此操作：image.prepare'
          ? '电脑代理尚未启用图片预览，请重启电脑代理后点击重试'
          : message
    }
  } finally {
    if (!disposed && ticket === revision) {
      loading.value = false
    }
  }
}

/** 用户点击占位图片后重新获取，读取中禁止重复请求。 */
function retry() {
  if (!loading.value) {
    void load()
  }
}

watch(
  [
    () => props.projectId,
    () => props.threadId,
    () => props.itemId,
    () => preferences.agentContext,
    () => preferences.agentToken,
  ],
  () => void load(),
  { immediate: true },
)

onBeforeUnmount(() => {
  disposed = true

  revision++

  file.value = null
})
</script>

<template>
  <view class="message-image">
    <MessageAttachments v-if="file" :files="[file]" :project-id="projectId" />

    <button
      v-else
      hover-class="none"
      class="image-placeholder attachment-content"
      :disabled="loading"
      :aria-label="loading ? '正在读取图片' : '重新读取图片'"
      @click="retry"
    >
      <AppIcon name="picture" :size="24" />

      <text>{{ loading ? '正在读取…' : '点击重试' }}</text>
    </button>

    <text v-if="error" class="error-text">{{ error }}</text>
  </view>
</template>

<style scoped lang="scss">
.message-image {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 100%;
  padding: 4px 0;
}
.image-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 76px;
  height: 76px;
  border: 1px solid var(--attachment-border);
  border-radius: var(--radius-12);
  background: var(--attachment-background);
  color: var(--attachment-muted);
  font-size: 10px;
}
</style>
