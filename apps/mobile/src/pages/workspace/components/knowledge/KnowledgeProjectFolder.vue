<script setup lang="ts">
import { ref, watch } from 'vue'
import type { KnowledgeFolderListing } from '@coder/protocol/personalKnowledge'
import { transport } from '@/services/transport'

const props = defineProps<{
  id: string
  root: string
  connected: boolean
  nativeOpen?: boolean
}>()
const emit = defineEmits<{ preview: [path: string]; open: [path: string] }>()
const listing = ref<KnowledgeFolderListing>()
const loading = ref(false)
const error = ref('')
let version = 0

/** Load only the current level or append its next page.
 * @param path Relative folder path inside the project.
 * @param offset Previous page continuation when loading more entries.
 */
async function browse(path: string, offset?: number) {
  if (!props.connected) {
    return
  }

  const token = ++version

  loading.value = true

  error.value = ''

  try {
    const page = await transport.request<KnowledgeFolderListing>(
      'knowledge.folderList',
      { id: props.id, path, offset },
    )

    if (token === version) {
      listing.value =
        offset && listing.value
          ? { ...page, entries: [...listing.value.entries, ...page.entries] }
          : page
    }
  } catch (cause) {
    if (token === version) {
      error.value =
        cause instanceof Error ? cause.message : '无法浏览项目文件夹'
    }
  } finally {
    if (token === version) {
      loading.value = false
    }
  }
}

watch(
  [() => props.id, () => props.connected],
  () => {
    listing.value = undefined

    void browse('')
  },
  { immediate: true },
)

/** Navigate to the parent of the currently displayed relative directory. */
function up() {
  const segments = listing.value?.path.split(new RegExp('[/\\\\]')) || []

  void browse(segments.slice(0, -1).join('/'))
}
</script>

<template>
  <view class="knowledge-form" aria-label="项目文件夹">
    <view class="knowledge-actions">
      <text class="knowledge-muted" selectable
        >{{ root }}{{ listing?.path ? '/' + listing.path : '' }}</text
      >
      <button
        v-if="nativeOpen"
        class="knowledge-secondary"
        hover-class="none"
        :disabled="!connected"
        @click="emit('open', listing?.path || '')"
      >
        在电脑上打开文件夹
      </button>
      <button
        v-if="listing?.path"
        class="knowledge-secondary"
        hover-class="none"
        :disabled="loading"
        @click="up"
      >
        上一级
      </button>
    </view>
    <text v-if="loading" class="knowledge-muted" role="status"
      >正在读取目录…</text
    >
    <text v-if="error" class="error-text" role="alert">{{ error }}</text>
    <text
      v-if="listing && !listing.entries.length && !error"
      class="knowledge-muted"
      >文件夹为空</text
    >
    <view
      v-for="entry in listing?.entries || []"
      :key="entry.path"
      class="knowledge-row"
    >
      <button
        class="knowledge-entry"
        hover-class="none"
        :disabled="!connected || loading"
        @click="
          entry.directory ? browse(entry.path) : emit('preview', entry.path)
        "
      >
        {{ entry.name }}
      </button>
      <button
        v-if="nativeOpen"
        class="knowledge-secondary"
        hover-class="none"
        :disabled="!connected"
        @click="emit('open', entry.path)"
      >
        {{ entry.directory ? '打开目录' : '在电脑上打开' }}
      </button>
    </view>
    <button
      v-if="listing?.next !== null && listing?.next !== undefined"
      class="knowledge-secondary"
      hover-class="none"
      :disabled="loading || !connected"
      @click="browse(listing.path, listing.next)"
    >
      加载更多
    </button>
  </view>
</template>
