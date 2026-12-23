<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { RemoteItem } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'
import { copyChatMessage } from '@/services/messageClipboard'
import { message } from '@/services/message'

const props = defineProps<{
  projectId: string
  threadId: string
  item: RemoteItem
}>()
const copying = ref(false)
const copied = ref(false)
const hasImages = computed(() =>
  props.item.attachments?.some((file) => file.kind === 'image'),
)
const label = computed(() =>
  copying.value
    ? '正在复制…'
    : copied.value
      ? '已复制'
      : hasImages.value
        ? '复制文字和图片'
        : '复制文字',
)
let revision = 0
let timer: ReturnType<typeof setTimeout> | undefined

/** Copy the clicked snapshot and keep stale operations from updating a different message. */
async function copy() {
  if (copying.value) {
    return
  }

  const ticket = ++revision

  copying.value = true

  copied.value = false

  clearTimeout(timer)

  try {
    const result = await copyChatMessage(
      props.projectId,
      props.item,
      () => ticket !== revision,
    )

    if (ticket !== revision) {
      return
    }

    if (result.textOnly && !props.item.text) {
      return
    }

    copied.value = true

    message.success('已复制')

    timer = setTimeout(() => {
      copied.value = false
    }, 2000)
  } catch (cause) {
    if (ticket === revision) {
      message.error(cause instanceof Error ? cause.message : '复制失败，请重试')
    }
  } finally {
    if (ticket === revision) {
      copying.value = false
    }
  }
}

watch(
  [() => props.projectId, () => props.threadId, () => props.item.id],
  () => {
    revision++

    clearTimeout(timer)

    copying.value = false

    copied.value = false
  },
)

onBeforeUnmount(() => {
  revision++

  clearTimeout(timer)
})
</script>

<template>
  <button
    hover-class="none"
    class="message-copy-button"
    :class="{ copying }"
    :data-tooltip="label"
    :aria-label="label"
    :aria-busy="copying"
    :disabled="copying"
    @click.stop="copy"
  >
    <AppIcon
      :name="copying ? 'refresh' : copied ? 'check' : 'copy'"
      :size="16"
    />
  </button>
</template>

<style scoped lang="scss">
.message-copy-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  color: var(--neutral-98);
  background: var(--transparent);
  border-radius: var(--radius-8);
}
.copying :deep(.app-icon) {
  animation: copy-spin 1s linear infinite;
}
@keyframes copy-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (hover: none), (pointer: coarse) {
  .message-copy-button {
    width: 40px;
    height: 40px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .copying :deep(.app-icon) {
    animation: none;
  }
}
</style>
