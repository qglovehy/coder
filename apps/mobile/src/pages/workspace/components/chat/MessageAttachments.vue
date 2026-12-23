<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { RemoteAttachment } from '@/types/protocol'
import AttachmentStrip from '@/components/AttachmentStrip.vue'
import AttachmentPreview from '@/components/AttachmentPreview.vue'
import { readAttachmentImage } from '@/services/attachments'
import { openStoredResource } from '@/services/resourceLinks'
import { useMessageError } from '@/composables/useMessageError'

const props = defineProps<{
  files: RemoteAttachment[]
  projectId: string
  screenshots?: boolean
}>()
const preview = ref('')
const name = ref('')
const loading = ref(false)
const error = ref('')

useMessageError(error, '图片读取失败，请检查连接后重试')

const thumbnails = ref<Record<string, string>>({})
const pending = new Map<string, Promise<string>>()
let disposed = false
const files = computed(() =>
  props.files.map((file) => ({ ...file, preview: thumbnails.value[file.id] })),
)

/** 复用正在读取的图片，避免缩略图和点击预览重复请求。
 * @param projectId 图片所属项目。
 * @param file 要读取的图片附件。
 */
function readImage(projectId: string, file: RemoteAttachment) {
  const key = projectId + ':' + file.id
  const existing = pending.get(key)

  if (existing) {
    return existing
  }

  const request = readAttachmentImage(projectId, file).finally(() => {
    pending.delete(key)
  })

  pending.set(key, request)

  return request
}

watch(
  [() => props.projectId, () => props.files],
  async ([projectId, attachments], previous, onCleanup) => {
    let cancelled = false

    onCleanup(() => {
      cancelled = true
    })

    error.value = ''

    if (previous && previous[0] !== projectId) {
      thumbnails.value = {}

      preview.value = ''
    }

    for (const file of attachments) {
      if (cancelled || disposed) {
        return
      }

      if (
        file.kind !== 'image' ||
        file.unavailableReason ||
        thumbnails.value[file.id]
      ) {
        continue
      }

      try {
        const source = await readImage(projectId, file)

        if (!cancelled && !disposed) {
          thumbnails.value[file.id] = source
        }
      } catch {
        // 自动读取失败时保留文件卡片，用户点击后仍可重试并查看错误。
      }
    }
  },
  { immediate: true, deep: true },
)

onBeforeUnmount(() => {
  disposed = true
})

/** 按需从电脑读取图片或原文档，并使用对应查看方式。
 * @param id 用户点击的附件标识。
 */
async function open(id: string) {
  const file = props.files.find((item) => item.id === id)

  if (!file || loading.value) {
    return
  }

  loading.value = true

  error.value = ''
  const projectId = props.projectId

  try {
    if (file.unavailableReason) {
      throw new Error(file.unavailableReason)
    }

    if (file.kind !== 'image') {
      await openStoredResource(projectId, file)

      return
    }

    const source = thumbnails.value[id] || (await readImage(projectId, file))

    if (
      disposed ||
      props.projectId !== projectId ||
      !props.files.some((item) => item.id === id)
    ) {
      return
    }

    thumbnails.value[id] = source

    if (props.screenshots) {
      return
    }

    preview.value = source

    name.value = file.name
  } catch (cause) {
    if (!disposed && props.projectId === projectId) {
      error.value = cause instanceof Error ? cause.message : '图片读取失败'
    }
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <view class="message-attachments">
    <AttachmentStrip
      :files="files"
      :screenshots="screenshots"
      @preview="open"
    />

    <text v-if="loading" class="muted">正在读取图片…</text>

    <text v-if="error" class="error-text">{{ error }}</text>

    <AttachmentPreview
      v-if="!screenshots"
      :source="preview"
      :name="name"
      @close="preview = ''"
    />
  </view>
</template>

<style scoped lang="scss">
.message-attachments {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 100%;
}
</style>
