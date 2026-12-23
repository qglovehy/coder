<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'

defineProps<{
  title?: string
  directory?: string
  status?: string
  inKnowledge?: boolean
}>()
const emit = defineEmits<{
  back: []
}>()

// #ifdef H5
const fullscreenAvailable = ref(false)
const fullscreen = ref(false)
const fullscreenLabel = computed(() => (fullscreen.value ? '退出全屏' : '全屏'))
let switchingFullscreen = false

/** 浏览器改变全屏状态后更新按钮。 */
function syncFullscreen() {
  fullscreen.value = document.fullscreenElement !== null
}

/** 切换当前页面的全屏状态。 */
async function toggleFullscreen() {
  if (switchingFullscreen) {
    return
  }

  switchingFullscreen = true

  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
    } else {
      await document.documentElement.requestFullscreen()
    }
  } catch {
    uni.showToast({ title: '无法切换全屏，请重试', icon: 'none' })
  } finally {
    switchingFullscreen = false
  }
}

/** 处理页面收到的 F11 快捷键。
 * @param event 浏览器传给页面的键盘事件。
 */
function onFullscreenKeydown(event: KeyboardEvent) {
  if (
    event.key !== 'F11' ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.defaultPrevented
  ) {
    return
  }

  event.preventDefault()

  if (!event.repeat) {
    void toggleFullscreen()
  }
}

onMounted(() => {
  fullscreenAvailable.value = document.fullscreenEnabled

  if (!fullscreenAvailable.value) {
    return
  }

  syncFullscreen()

  document.addEventListener('fullscreenchange', syncFullscreen)

  document.addEventListener('keydown', onFullscreenKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen)

  document.removeEventListener('keydown', onFullscreenKeydown)
})
// #endif
</script>

<template>
  <view class="omni-header">
    <view v-if="title" class="omni-thread-heading">
      <view class="omni-thread-title">
        <text class="ellipsis">{{ title }}</text>
        <text v-if="status" class="omni-thread-status">{{ status }}</text>
      </view>
      <text
        v-if="directory"
        class="omni-thread-path ellipsis"
        :title="directory"
      >
        {{ directory }}
      </text>
    </view>
    <view class="omni-header-actions">
      <button
        class="omni-header-button omni-back"
        role="button"
        data-omni-keyboard
        data-tooltip=""
        tabindex="0"
        hover-class="none"
        :aria-label="inKnowledge ? '返回会话' : '返回基础模式'"
        @click.stop="emit('back')"
      >
        <text class="omni-back-label">{{
          inKnowledge ? '返回会话' : '返回基础模式'
        }}</text>
        <AppIcon name="arrow-left" :size="15" />
      </button>
      <view class="omni-device" role="group" aria-label="设备状态">
        <slot name="device" />
        <!-- #ifdef H5 -->
        <button
          v-if="fullscreenAvailable"
          class="omni-fullscreen-button"
          role="button"
          data-omni-keyboard
          tabindex="0"
          hover-class="none"
          :aria-label="fullscreenLabel"
          aria-keyshortcuts="F11"
          :title="fullscreenLabel + ' (F11)'"
          @click="toggleFullscreen"
        >
          <AppIcon
            :name="fullscreen ? 'fullscreen-exit' : 'fullscreen'"
            :size="16"
          />
        </button>
        <!-- #endif -->
      </view>
    </view>
    <slot name="notices" />
  </view>
</template>
