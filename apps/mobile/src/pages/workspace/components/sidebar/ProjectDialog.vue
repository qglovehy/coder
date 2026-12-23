<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import MotionPresence from '@/components/MotionPresence.vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { RemoteDirectoryPage, RemoteProject } from '@/types/protocol'
import AppInput from '@/components/AppInput.vue'
import AppIcon from '@/components/AppIcon.vue'
import DirectoryPicker from './DirectoryPicker.vue'

const props = defineProps<{
  visible: boolean
  adding: boolean
  projects: RemoteProject[]
  currentProjectId: string
  name: string
  path: string
  page: RemoteDirectoryPage | null
  browsing: boolean
  saving: boolean
  switchingBlocked?: boolean
  error: string
}>()
const emit = defineEmits<{
  close: []
  add: []
  back: []
  select: [projectId: string]
  browse: [path: string, cursor?: string]
  create: [name: string]
  save: []
  'update:name': [name: string]
  'update:path': [path: string]
}>()
const query = ref('')
const matches = computed(() => {
  const keyword = query.value.trim().toLowerCase()

  return props.projects.filter(
    (project) =>
      project.id !== 'general-chat' &&
      (project.name + ' ' + (project.path || ''))
        .toLowerCase()
        .includes(keyword),
  )
})
const pathPlaceholder = computed(() =>
  props.page?.platform === 'darwin' || props.path.trim().startsWith('/')
    ? '例如 /Users/你的用户名/项目'
    : '例如 D:\\Project\\my-project',
)

/** Open a unique search result or navigate to an entered absolute path. */
function confirmDirectoryPath() {
  const inputPath = props.path.trim()

  if (new RegExp('^(?:[a-z]:[\\\\/]|\\/)', 'i').test(inputPath)) {
    emit('browse', inputPath)

    return
  }

  const keyword = inputPath.toLocaleLowerCase()
  const match = props.page?.entries.filter((entry) =>
    entry.name.toLocaleLowerCase().includes(keyword),
  )

  if (match?.length === 1) {
    emit('browse', match[0].path)
  }
}

watch(
  () => props.visible,
  () => {
    query.value = ''
  },
)

/** Escape 关闭项目弹窗，保存过程中保留界面避免重复提交。
 * @param event 用户键盘事件。
 */
function handleKeydown(event: KeyboardEvent) {
  if (props.visible && event.key === 'Escape' && !props.saving) {
    emit('close')
  }
}

onMounted(() => {
  // #ifdef H5
  document.addEventListener('keydown', handleKeydown)
  // #endif
})

onBeforeUnmount(() => {
  // #ifdef H5
  document.removeEventListener('keydown', handleKeydown)
  // #endif
})
</script>

<template>
  <MotionPresence
    :visible="visible"
    class="dialog-backdrop"
    @click="!saving && emit('close')"
  >
    <view
      class="project-dialog dialog-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="adding ? '添加电脑目录' : '选择聊天项目'"
      @click.stop
    >
      <view class="dialog-heading">
        <text>{{ adding ? '添加电脑目录' : '选择聊天项目' }}</text>

        <button
          hover-class="none"
          class="icon-button"
          aria-label="关闭项目选择"
          :disabled="saving"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="18" />
        </button>
      </view>

      <text class="dialog-hint">{{
        adding
          ? '浏览或填写已连接电脑上的文件夹，任务将在该目录执行。'
          : '选择电脑上的项目，或添加一个新目录。'
      }}</text>

      <text v-if="switchingBlocked" class="dialog-hint" role="status">
        当前操作处理中，完成后可切换项目
      </text>

      <template v-if="!adding">
        <AppInput
          v-model="query"
          label="搜索电脑项目"
          placeholder="搜索项目名称或电脑路径"
        />

        <AppScrollView class="project-options" scroll-y>
          <button
            v-for="project in matches"
            :key="project.id"
            hover-class="none"
            class="project-option"
            :disabled="switchingBlocked"
            @click="emit('select', project.id)"
          >
            <AppIcon name="folder" :size="19" />

            <view class="project-copy">
              <text class="ellipsis">{{ project.name }}</text>

              <text class="project-path ellipsis">{{
                project.path || '电脑项目目录'
              }}</text>
            </view>

            <AppIcon
              v-if="project.id === currentProjectId"
              name="check"
              :size="17"
            />
          </button>

          <text v-if="!matches.length" class="dialog-hint"
            >没有匹配的项目，可添加新的电脑目录</text
          >
        </AppScrollView>

        <button hover-class="none" class="add-directory" @click="emit('add')">
          <AppIcon name="plus" :size="17" />

          <text>添加电脑目录</text>
        </button>
      </template>

      <template v-else>
        <AppInput
          :model-value="name"
          label="项目名称"
          placeholder="项目名称"
          :disabled="saving"
          @update:model-value="emit('update:name', $event)"
        />

        <view class="path-input-row">
          <AppInput
            :model-value="path"
            label="电脑目录路径"
            :placeholder="pathPlaceholder"
            :disabled="saving || browsing"
            @update:model-value="emit('update:path', $event)"
            @confirm="confirmDirectoryPath"
          />

          <button
            hover-class="none"
            class="icon-button"
            aria-label="浏览电脑路径"
            :disabled="saving || browsing"
            @click="emit('browse', path)"
          >
            <AppIcon
              :class="{ spinning: browsing }"
              name="refresh"
              :size="17"
            />
          </button>
        </view>

        <DirectoryPicker
          :page="page"
          :input-path="path"
          :loading="browsing"
          :disabled="saving"
          @browse="(directory, cursor) => emit('browse', directory, cursor)"
          @create="emit('create', $event)"
        />

        <text v-if="error" class="error-text" role="alert">{{ error }}</text>

        <view class="dialog-actions">
          <button
            hover-class="none"
            class="secondary-button"
            :disabled="saving"
            @click="emit('back')"
          >
            返回
          </button>

          <button
            hover-class="none"
            class="primary-button"
            :disabled="
              saving ||
              browsing ||
              switchingBlocked ||
              !path.trim() ||
              !name.trim() ||
              name.trim().length > 100
            "
            @click="emit('save')"
          >
            <AppIcon v-if="saving" class="spinning" name="refresh" :size="15" />

            <text>{{ saving ? '正在添加…' : '使用此目录' }}</text>
          </button>
        </view>
      </template>
    </view>
  </MotionPresence>
</template>

<style scoped lang="scss">
.project-dialog {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: min(480px, 100%);
  max-height: calc(100vh - 48px);
  overflow-y: auto;
  box-sizing: border-box;
  padding: 24px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-18);
  background: var(--surface-panel);
}
.dialog-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 19px;
  font-weight: 600;
}
.dialog-hint {
  color: var(--neutral-99);
  font-size: 13px;
  line-height: 1.7;
}
.project-options {
  display: flex;
  flex-direction: column;
  gap: 4px;
  height: min(360px, 44vh);
  min-height: 120px;
  flex-shrink: 1;
}
.project-option {
  flex-shrink: 0;
  min-height: 58px;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 12px;
  text-align: left;
  border-radius: var(--radius-9);
  font-size: 14px;
  margin-bottom: 4px;
}
.project-option:hover {
  background: var(--hover-08);
}
.project-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.project-path {
  color: var(--neutral-88);
  font-size: 12px;
}
.add-directory {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 42px;
  border: 1px dashed var(--neutral-50);
  border-radius: var(--radius-pill);
  font-size: 14px;
}
.path-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.path-input-row .app-input {
  flex: 1;
  font-size: 13px;
}
.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
.primary-button {
  display: flex;
  align-items: center;
  gap: 7px;
}
@media (max-width: 699px) {
  .project-dialog {
    padding: 20px 16px;
    gap: 14px;
  }
}
</style>
