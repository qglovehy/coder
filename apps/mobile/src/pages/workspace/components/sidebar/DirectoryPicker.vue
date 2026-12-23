<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import type { RemoteDirectoryPage } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'
import AppInput from '@/components/AppInput.vue'
import { computed, ref, watch } from 'vue'
import { searchDirectoryEntries } from './directorySearch'

const props = defineProps<{
  page: RemoteDirectoryPage | null
  inputPath: string
  loading: boolean
  disabled: boolean
}>()
const emit = defineEmits<{
  browse: [path: string, cursor?: string]
  create: [name: string]
}>()
const creating = ref(false)
const createAtHome = ref(false)
const folderName = ref('')
const matchingEntries = computed(() =>
  searchDirectoryEntries(props.page, props.inputPath),
)
const computerLabel = computed(() =>
  props.page?.platform === 'darwin' ? '此 Mac' : '此电脑',
)
const diskLabel = computed(() =>
  props.page?.directoryScope === 'docker'
    ? '项目目录'
    : props.page?.platform === 'darwin'
      ? 'Mac 磁盘'
      : '电脑磁盘',
)
const homeLabel = computed(() =>
  props.page?.directoryScope === 'docker' ? '默认项目目录' : '用户目录',
)

watch(
  () => props.page?.path,
  () => {
    creating.value = createAtHome.value && Boolean(props.page?.path)

    createAtHome.value = false

    folderName.value = ''
  },
)

watch(
  () => props.loading,
  (loading) => {
    if (!loading && createAtHome.value && !props.page?.path) {
      createAtHome.value = false
    }
  },
)

/** 在当前文件夹新建目录；磁盘页先进入用户目录再展开输入。 */
function startCreating() {
  if (props.loading || props.disabled || !props.page) {
    return
  }

  if (!props.page.path) {
    createAtHome.value = true

    emit('browse', '~')

    return
  }

  creating.value = !creating.value
}

/** 提交新目录名称，失败时保留输入供修改。 */
function submitDirectory() {
  if (!props.loading && !props.disabled && folderName.value.trim()) {
    emit('create', folderName.value.trim())
  }
}
</script>

<template>
  <view class="directory-browser" :aria-busy="loading">
    <view class="directory-toolbar">
      <text class="directory-location ellipsis">{{
        page?.displayPath ||
        page?.path ||
        (page?.directoryScope === 'docker'
          ? '选择项目目录'
          : computerLabel + ' · 选择磁盘')
      }}</text>

      <button
        hover-class="none"
        class="icon-button"
        aria-label="新建电脑目录"
        title="新建文件夹"
        :disabled="loading || disabled || !page"
        @click="startCreating"
      >
        <AppIcon name="folder-plus" :size="18" />
      </button>

      <button
        hover-class="none"
        class="icon-button"
        :aria-label="homeLabel"
        :title="homeLabel"
        :disabled="loading || disabled"
        @click="emit('browse', '~')"
      >
        <AppIcon name="home" :size="16" />
      </button>

      <button
        hover-class="none"
        class="icon-button"
        :aria-label="diskLabel"
        :title="diskLabel"
        :disabled="loading || disabled || !page?.path"
        @click="emit('browse', '')"
      >
        <AppIcon name="folder" :size="16" />
      </button>

      <button
        v-if="page && page.parentPath !== null"
        hover-class="none"
        class="icon-button"
        aria-label="上一级电脑目录"
        :disabled="loading || disabled"
        @click="emit('browse', page.parentPath)"
      >
        <AppIcon name="arrow" :size="16" />
      </button>
    </view>

    <view v-if="creating" class="directory-create">
      <AppInput
        v-model="folderName"
        label="新文件夹名称"
        placeholder="新文件夹名称"
        :disabled="loading || disabled"
        @confirm="submitDirectory"
      />

      <button
        hover-class="none"
        :disabled="loading || disabled || !folderName.trim()"
        @click="submitDirectory"
      >
        创建
      </button>

      <button
        hover-class="none"
        class="icon-button"
        aria-label="取消新建目录"
        :disabled="disabled"
        @click="creating = false"
      >
        <AppIcon name="close" :size="16" />
      </button>
    </view>

    <AppScrollView class="directory-list" scroll-y>
      <view v-if="loading" class="directory-note">
        <AppIcon class="spinning" name="refresh" :size="16" />

        <text>正在读取电脑目录…</text>
      </view>

      <template v-else>
        <button
          v-for="entry in matchingEntries"
          :key="entry.path"
          hover-class="none"
          class="directory-entry"
          :disabled="disabled"
          @click="emit('browse', entry.path)"
        >
          <AppIcon name="folder" :size="16" />

          <text class="ellipsis">{{ entry.name }}</text>

          <AppIcon name="chevron" :size="12" />
        </button>

        <text v-if="page && !matchingEntries.length" class="directory-note">
          {{
            page.entries.length
              ? '没有匹配的文件夹'
              : '此目录没有子文件夹，可直接使用当前目录'
          }}
        </text>
      </template>
    </AppScrollView>

    <view
      v-if="page && matchingEntries.length && page.entries.length"
      class="directory-pagination"
    >
      <button
        hover-class="none"
        :disabled="loading || disabled"
        @click="emit('browse', page.path)"
      >
        首页
      </button>

      <button
        v-if="page.nextCursor"
        hover-class="none"
        :disabled="loading || disabled"
        @click="emit('browse', page.path, page.nextCursor || undefined)"
      >
        下一页
      </button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.directory-browser {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-10);
  overflow: hidden;
  min-height: 120px;
}
.directory-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--surface-composer);
}
.directory-toolbar .icon-button:disabled,
.directory-toolbar .icon-button[disabled] {
  opacity: 0.35;
}
.directory-location {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--neutral-99);
}
.directory-create {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border-bottom: 1px solid var(--surface-composer);
  font-size: 12px;
}
.directory-create :deep(.app-input) {
  flex: 1;
  min-width: 0;
}
.directory-list {
  display: flex;
  flex-direction: column;
  height: min(240px, 28vh);
  overflow-y: auto;
  padding: 5px;
}
.directory-entry {
  flex-shrink: 0;
  min-height: 40px;
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 10px;
  text-align: left;
  font-size: 12px;
  border-radius: var(--radius-6);
}
.directory-entry text {
  flex: 1;
  min-width: 0;
}
.directory-entry:hover {
  background: var(--hover-08);
}
.directory-note {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  margin: auto;
  padding: 16px;
  color: var(--neutral-88);
  font-size: 12px;
}
.directory-pagination {
  display: flex;
  justify-content: flex-end;
  gap: 14px;
  padding: 10px;
  border-top: 1px solid var(--surface-composer);
  font-size: 12px;
}
</style>
