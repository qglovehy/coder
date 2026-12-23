<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import AppSelect from '@/components/AppSelect.vue'
import { pickAttachments } from '@/services/attachmentPicker'
import { transport } from '@/services/transport'
import {
  knowledgeEmbeddingBytes,
  knowledgeEmbeddingChunkBytes,
  type KnowledgeEmbeddingState,
} from '@coder/protocol/knowledgeEmbedding'

const props = defineProps<{ connected: boolean }>()
const state = ref<KnowledgeEmbeddingState>()
const operation = ref(false)
const error = ref('')
const uploading = ref('')
const progress = ref(0)
const busy = computed(() =>
  ['uploading', 'downloading', 'installing'].includes(
    state.value?.status ?? '',
  ),
)
const disabled = computed(
  () => !props.connected || !state.value || operation.value || busy.value,
)
const choices = computed(() =>
  state.value?.runtimeReady === false
    ? []
    : (state.value?.installed ?? []).map((id) => ({ value: id, label: id })),
)
const downloadComplete = computed(
  () =>
    state.value?.runtimeReady !== false &&
    state.value?.installed?.includes('multilingual-e5-large'),
)
const caption = computed(() => {
  if (uploading.value) {
    return uploading.value + ' · ' + progress.value + '%'
  }

  if (!props.connected) {
    return '电脑未连接'
  }
  switch (state.value?.status) {
    case 'downloading':
      if (state.value.phase === 'runtime') {
        return '正在下载推理运行库…'
      }

      return '正在下载 · ' + (state.value.percent ?? 0) + '%'
    case 'installing':
      return state.value.phase === 'runtime'
        ? '正在安装推理运行库…'
        : '正在校验向量检索环境…'
    case 'uploading':
      return '正在接收模型包…'
    case 'failed':
      return state.value.error || '安装失败'
    case 'missing':
      return state.value.installed?.length && state.value.runtimeReady === false
        ? '待安装推理运行库'
        : '尚未安装'
    case 'ready':
      return state.value.installed?.includes('multilingual-e5-large')
        ? '已安装'
        : '未安装'
    default:
      return '正在读取模型状态…'
  }
})
let disposed = false
let refreshing = false

/** Read states directly from the connected PC. */
async function refresh() {
  if (!props.connected || refreshing || operation.value) {
    return
  }

  refreshing = true

  try {
    state.value = await transport.request<KnowledgeEmbeddingState>(
      'knowledge.embeddingStatus',
    )
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法读取模型状态'
  } finally {
    refreshing = false
  }
}

/** Send a settings action and keep the latest reported state.
 * @param action Short model action name.
 * @param payload Request data owned by the settings card.
 */
async function request(action: string, payload?: object) {
  state.value = await transport.request<KnowledgeEmbeddingState>(
    'knowledge.embedding' + action,
    payload,
  )
}

/** Download the default model or persist a new active model.
 * @param action Download or Select.
 * @param id Installed model selected by the user.
 */
async function change(action: 'Download' | 'Select', id?: string) {
  if (disabled.value) {
    return
  }

  operation.value = true

  error.value = ''

  try {
    await request(action, id ? { id } : undefined)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作失败'
  } finally {
    operation.value = false
  }
}

/** Stream model packs one at a time without loading the entire ZIP into memory. */
async function upload() {
  if (disabled.value) {
    return
  }

  operation.value = true

  error.value = ''

  try {
    const files = await pickAttachments('file', {
      accept: '.zip',
      multiple: true,
      maxBytes: knowledgeEmbeddingBytes,
    })

    try {
      const failures: string[] = []

      for (const file of files) {
        if (disposed || !props.connected) {
          break
        }
        let id: string | undefined

        try {
          if (
            !new RegExp('\\.zip$', 'i').test(file.name) ||
            !file.size ||
            file.size > knowledgeEmbeddingBytes ||
            (!file.blob && !file.readRange)
          ) {
            throw new Error('请选择可分块读取的离线 ZIP')
          }

          uploading.value = file.name

          progress.value = 0
          const started = await transport.request<{ id: string }>(
            'knowledge.embeddingBegin',
            { name: file.name, size: file.size },
          )

          id = started.id

          for (
            let offset = 0;
            offset < file.size;
            offset += knowledgeEmbeddingChunkBytes
          ) {
            if (disposed || !props.connected) {
              throw new Error('上传已中断')
            }
            const end = Math.min(
              file.size,
              offset + knowledgeEmbeddingChunkBytes,
            )
            const data = file.blob
              ? uni.arrayBufferToBase64(
                  await file.blob.slice(offset, end).arrayBuffer(),
                )
              : await file.readRange!(offset, end)
            const response = await transport.request<{ offset: number }>(
              'knowledge.embeddingChunk',
              { id, offset, data },
            )

            if (response.offset !== end) {
              throw new Error('上传不完整，请重试')
            }

            progress.value = Math.floor((end * 100) / file.size)
          }

          uploading.value = ''

          await request('Finish', { id })

          id = undefined

          while (
            state.value?.status === 'installing' &&
            !disposed &&
            props.connected
          ) {
            await new Promise((resolve) => setTimeout(resolve, 1000))

            await request('Status')
          }

          if (state.value?.status === 'failed') {
            throw new Error(state.value.error || '安装失败')
          }
        } catch (cause) {
          if (id) {
            await request('Cancel', { id }).catch(() => {})
          }

          failures.push(
            file.name +
              ' · ' +
              (cause instanceof Error ? cause.message : '导入失败'),
          )
        }
      }

      error.value = failures.join('\n')
    } finally {
      files.forEach((file) => file.dispose())
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '无法选择离线 ZIP'
  } finally {
    uploading.value = ''

    operation.value = false

    void refresh()
  }
}

watch(
  () => props.connected,
  () => {
    state.value = undefined

    error.value = ''

    void refresh()
  },
  { immediate: true },
)
const timer = setInterval(() => {
  if (busy.value) {
    void refresh()
  }
}, 1500)

onScopeDispose(() => {
  disposed = true

  clearInterval(timer)
})
</script>

<template>
  <view class="embedding-settings workspace-surface workspace-card">
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="embedding-heading">
      <text>向量检索模型</text>
      <button
        hover-class="none"
        class="embedding-import"
        :disabled="disabled"
        @click="upload"
      >
        导入离线 ZIP
      </button>
    </view>

    <view class="embedding-row">
      <AppIcon name="knowledge" :size="18" />
      <view class="embedding-copy">
        <text>Multilingual E5 Large + 推理运行库</text>
        <text class="embedding-note" role="status">{{ caption }}</text>
      </view>
      <button
        hover-class="none"
        class="embedding-button workspace-surface-control"
        :disabled="disabled || downloadComplete"
        @click="change('Download')"
      >
        {{
          state?.status === 'downloading'
            ? '下载中…'
            : state?.status === 'installing'
              ? '安装中…'
              : downloadComplete
                ? '已安装'
                : '下载'
        }}
      </button>
    </view>

    <view v-if="choices.length" class="embedding-selection">
      <text>当前模型</text>
      <AppSelect
        :model-value="state?.active || ''"
        :options="choices"
        :disabled="disabled"
        label="当前模型"
        @update:model-value="change('Select', $event)"
      />
    </view>
    <text v-if="error" class="error-text embedding-note" role="alert">{{
      error
    }}</text>
  </view>
</template>

<style scoped lang="scss">
.embedding-settings {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  margin-bottom: 20px;
  border-radius: var(--radius-12);
  background: var(--surface-raised);
}

.embedding-heading,
.embedding-row,
.embedding-selection {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--neutral-ee);
}

.embedding-heading {
  justify-content: space-between;
  font-weight: 600;
}

.embedding-copy {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
}

.embedding-copy > text {
  overflow-wrap: anywhere;
}

.embedding-note {
  font-size: 11px;
  line-height: 1.5;
  color: var(--neutral-88);
  overflow-wrap: anywhere;
  white-space: pre-line;
}

.embedding-button {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding: 6px 10px;
  border: 1px solid var(--neutral-50);
  border-radius: var(--radius-8);
  color: var(--neutral-ee);
  font-size: 11px;
}

.embedding-import {
  color: var(--text-link);
  font-size: 11px;
}

.embedding-settings button[disabled] {
  opacity: 0.65;
}

.embedding-button[disabled] {
  --workspace-material-shadow: none;
  border-color: transparent;
  box-shadow: none;
}

.embedding-selection {
  justify-content: space-between;
  flex-wrap: wrap;
  padding-top: 14px;
  border-top: 1px solid var(--neutral-50);
}

.embedding-selection :deep(.app-select) {
  min-width: 0;
  max-width: 100%;
}
</style>
