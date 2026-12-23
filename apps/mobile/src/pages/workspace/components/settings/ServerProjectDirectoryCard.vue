<script setup lang="ts">
import { onScopeDispose, ref, watch } from 'vue'
import AppInput from '@/components/AppInput.vue'
import { transport } from '@/services/transport'
import type { ServerProjectDirectoryStatus } from '@coder/protocol/remote'

const props = defineProps<{ connected: boolean }>()
const current = ref<ServerProjectDirectoryStatus>()
const path = ref('')
const pending = ref(false)
const error = ref('')
const saved = ref(false)
let revision = 0

/** 读取或保存当前服务器的默认项目目录，忽略断线前的响应。
 * @param save 是否提交编辑中的路径。
 */
async function update(save = false) {
  if (!props.connected || pending.value) {
    return
  }
  const ticket = revision

  pending.value = true

  error.value = ''

  saved.value = false

  try {
    const status = await transport.request<ServerProjectDirectoryStatus>(
      save
        ? 'device.setServerProjectDirectory'
        : 'device.serverProjectDirectory',
      save ? { path: path.value } : undefined,
    )

    if (ticket === revision) {
      current.value = status

      path.value = status.path

      saved.value = save
    }
  } catch (cause) {
    if (ticket === revision) {
      error.value =
        cause instanceof Error ? cause.message : '服务器项目目录操作失败'
    }
  } finally {
    if (ticket === revision) {
      pending.value = false
    }
  }
}

watch(
  () => props.connected,
  () => {
    revision++

    current.value = undefined

    pending.value = false

    error.value = ''

    saved.value = false

    path.value = ''

    void update()
  },
  { immediate: true },
)

onScopeDispose(() => {
  revision++
})
</script>

<template>
  <view
    class="project-directory-card"
    role="region"
    aria-label="服务器项目目录"
  >
    <text class="project-directory-title">默认项目目录</text>

    <template v-if="current?.root">
      <AppInput
        v-model="path"
        label="默认项目目录"
        :placeholder="current.root"
        :disabled="pending"
        @update:model-value="saved = false"
      />

      <text class="project-directory-note">可选范围 {{ current.root }}</text>

      <button
        hover-class="none"
        class="secondary-button project-directory-button"
        :disabled="pending || !path.trim() || path.trim() === current.path"
        @click="update(true)"
      >
        {{ pending ? '保存中…' : '保存目录' }}
      </button>
    </template>

    <text v-else-if="!error" class="project-directory-note">{{
      !connected
        ? '连接服务器后可设置目录'
        : pending
          ? '正在读取…'
          : '服务器项目目录尚未挂载'
    }}</text>

    <text v-if="error" class="error-text" role="alert">{{ error }}</text>

    <button
      v-if="error && !current && connected"
      hover-class="none"
      class="secondary-button project-directory-button"
      :disabled="pending"
      @click="update()"
    >
      重新读取
    </button>

    <text v-if="saved" class="project-directory-note" role="status"
      >已保存默认目录</text
    >
  </view>
</template>

<style scoped lang="scss">
.project-directory-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.project-directory-title {
  font-size: 13px;
  color: var(--neutral-dd);
}
.project-directory-note {
  font-size: 12px;
  color: var(--neutral-88);
  overflow-wrap: anywhere;
}
.project-directory-button {
  align-self: flex-start;
}
</style>
