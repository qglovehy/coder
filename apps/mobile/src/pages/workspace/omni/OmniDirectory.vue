<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'
import AssistantMark from '../components/assistant/AssistantMark.vue'

defineProps<{
  assistant?: { avatar: string }
  name: string
  path: string
  captureDisabled: boolean
  projectSelectionAvailable: boolean
  projectPicking: boolean
  liquidGlass?: boolean
  needsAccess?: boolean
  login?: boolean
}>()

defineEmits<{ attach: []; directory: []; access: []; selectProject: [] }>()
</script>

<template>
  <view class="omni-directory-actions">
    <view class="omni-directory-controls">
      <button
        class="omni-directory-link omni-add-project-link"
        :class="{ 'liquid-glass': liquidGlass }"
        role="button"
        data-omni-keyboard
        :tabindex="projectSelectionAvailable ? 0 : -1"
        :disabled="!projectSelectionAvailable"
        :aria-disabled="!projectSelectionAvailable"
        :aria-busy="projectPicking"
        :aria-label="projectPicking ? '正在选择目录' : '添加项目'"
        data-tooltip="选择项目目录"
        hover-class="none"
        @click="$emit('selectProject')"
      >
        <view
          v-if="projectPicking"
          class="loading-orbit loading-orbit--inline"
          aria-hidden="true"
        />
        <AppIcon v-else name="plus" :size="16" />
      </button>
      <button
        class="omni-directory-link omni-attachment-link"
        :class="{ 'liquid-glass': liquidGlass }"
        role="button"
        data-omni-keyboard
        :tabindex="captureDisabled ? -1 : 0"
        :disabled="captureDisabled"
        :aria-disabled="captureDisabled"
        aria-label="附件"
        data-tooltip="添加附件"
        hover-class="none"
        @click="$emit('attach')"
      >
        <AppIcon name="attachment" :size="15" />
      </button>
      <button
        class="omni-directory-link"
        :class="{ 'liquid-glass': liquidGlass }"
        role="button"
        data-omni-keyboard
        tabindex="0"
        hover-class="none"
        :title="path"
        aria-label="查看工作目录"
        @click="$emit('directory')"
      >
        <AssistantMark
          v-if="assistant"
          class="omni-directory-avatar"
          :avatar="assistant.avatar"
        />
        <AppIcon v-else name="folder" :size="14" />
        <text class="ellipsis">{{ name }}</text>
      </button>
    </view>
    <button
      v-if="needsAccess"
      class="omni-directory-link omni-access-link"
      role="button"
      data-omni-keyboard
      tabindex="0"
      hover-class="none"
      @click="$emit('access')"
    >
      {{ login ? '关闭登录面板' : '先登录或配置 API Key' }}
    </button>
  </view>
</template>
