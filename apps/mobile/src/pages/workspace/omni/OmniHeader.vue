<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
// #ifdef H5
import { checkCoderRelease, coderRepositoryUrl } from '@/services/coderRelease'
import { openWebBrowser } from '@/services/resourceLinks'
// #endif

defineProps<{
  title?: string
  directory?: string
  status?: string
  sessionMemory?: string
  liquidGlass?: boolean
  inKnowledge?: boolean
}>()
const emit = defineEmits<{
  back: []
  openMemory: []
}>()

// #ifdef H5
const fullscreenAvailable = ref(false)
const fullscreen = ref(false)
const fullscreenLabel = computed(() => (fullscreen.value ? '退出全屏' : '全屏'))
const coderRelease = ref<Awaited<ReturnType<typeof checkCoderRelease>>>(null)
const githubLabel = computed(() =>
  coderRelease.value
    ? `查看 CodeR 新版本 ${coderRelease.value.tag}`
    : '打开 CodeR GitHub 仓库',
)
let switchingFullscreen = false

/** 首次显示或重新聚焦时更新 GitHub 按钮，短时间内复用已有结果。 */
async function refreshCoderRelease() {
  coderRelease.value = await checkCoderRelease()
}

/** 使用当前按钮显示的版本地址，查询未发现更新时打开仓库。 */
function openCoderGitHub() {
  openWebBrowser(coderRelease.value?.url ?? coderRepositoryUrl)
}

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
  void refreshCoderRelease()

  window.addEventListener('focus', refreshCoderRelease)

  fullscreenAvailable.value = document.fullscreenEnabled

  if (!fullscreenAvailable.value) {
    return
  }

  syncFullscreen()

  document.addEventListener('fullscreenchange', syncFullscreen)

  document.addEventListener('keydown', onFullscreenKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('focus', refreshCoderRelease)

  document.removeEventListener('fullscreenchange', syncFullscreen)

  document.removeEventListener('keydown', onFullscreenKeydown)
})
// #endif
</script>

<template>
  <view class="omni-header" :class="{ 'omni-header-with-network': $slots.network }">
    <view v-if="title || $slots.network" class="omni-header-leading">
      <slot name="network" :stacked="!!title" :glass="liquidGlass" />
      <view v-if="title" class="omni-thread-heading">
        <view class="omni-thread-title">
          <text class="ellipsis">{{ title }}</text>
          <text v-if="status" class="omni-thread-status">{{ status }}</text>
        </view>
        <view v-if="directory || sessionMemory" class="omni-thread-meta">
          <text
            v-if="directory"
            class="omni-thread-path ellipsis"
            :title="directory"
          >
            {{ directory }}
          </text>
          <button
            v-if="sessionMemory"
            type="button"
            class="omni-session-memory"
            :class="{ 'liquid-glass': liquidGlass }"
            aria-haspopup="dialog"
            hover-class="none"
            @click.stop="emit('openMemory')"
          >
            <view class="omni-header-indicator" aria-hidden="true" />
            <text>内存：{{ sessionMemory }}</text>
          </button>
        </view>
      </view>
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
        <view class="omni-back-surface" aria-hidden="true">
          <text class="omni-back-label">{{
            inKnowledge ? '返回会话' : '返回基础模式'
          }}</text>
          <AppIcon name="arrow-left" :size="15" />
        </view>
      </button>
      <view class="omni-device" role="group" aria-label="设备状态">
        <slot name="device" />
        <!-- #ifdef H5 -->
        <button
          class="omni-github-button"
          role="button"
          data-omni-keyboard
          data-tooltip=""
          tabindex="0"
          hover-class="none"
          :aria-label="githubLabel"
          @click.stop="openCoderGitHub"
        >
          <view class="omni-github-mark" aria-hidden="true">
            <view v-if="coderRelease" class="omni-github-update-dot" />
          </view>
        </button>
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
