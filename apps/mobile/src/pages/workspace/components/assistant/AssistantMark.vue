<script setup lang="ts">
import { computed } from 'vue'
import orbitArtwork from './assistant-orbit.svg?raw'
// #ifdef H5
import orbitUrl from './assistant-orbit.svg'
// #endif
// #ifndef H5
import { useTheme } from '@/composables/useTheme'
// #endif

const props = defineProps<{ avatar?: string; animated?: boolean }>()

// #ifndef H5
const theme = useTheme()
// #endif

const orbitSource = computed(() => {
  let source = '/static/icons/assistant-orbit.png'

  // #ifdef H5
  source = orbitUrl

  // #endif
  // #ifndef H5
  if (props.animated && !props.avatar) {
    const artwork = orbitArtwork.replace(
      new RegExp('var\\(--control-accent,[^)]+\\)'),
      theme.value('--control-accent'),
    )

    source = 'data:image/svg+xml,' + encodeURIComponent(artwork)
  }
  // #endif

  return source
})
</script>
<template>
  <view class="r-mark" aria-hidden="true">
    <image v-if="avatar" class="avatar" :src="avatar" mode="aspectFill" />
    <!-- #ifdef H5 -->
    <!-- 内联项目自带的图形，让首页样式可以移动光点。 -->
    <div
      v-else-if="animated"
      class="orbit-mark orbit-mark--animated"
      v-html="orbitArtwork"
    />
    <!-- #endif -->
    <image v-else class="orbit-mark" :src="orbitSource" mode="aspectFit" />
  </view>
</template>
<style scoped>
.r-mark {
  display: inline-flex;
  width: 1em;
  height: 1em;
  align-items: center;
  justify-content: center;
  flex: none;
}
.avatar,
.orbit-mark {
  width: 100%;
  height: 100%;
}
.avatar {
  border-radius: var(--radius-circle);
}
.orbit-mark--animated :deep(svg) {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}

@media (prefers-reduced-motion: no-preference) {
  .orbit-mark--animated {
    animation: assistant-orbit-float 4s ease-in-out infinite;
  }
  .orbit-mark--animated :deep(.orbit-eyes) {
    transform-box: fill-box;
    transform-origin: center;
    animation: assistant-orbit-blink 5.6s ease-in-out infinite;
  }
  @supports (offset-path: path('M 0 0 L 1 1')) {
    .orbit-mark--animated :deep(.orbit-satellite) {
      transform: none;
      offset-path: path('M 61 0 A 61 23 0 0 1 -61 0 A 61 23 0 0 1 61 0 Z');
      offset-anchor: 0 0;
      offset-rotate: 0deg;
      animation: assistant-orbit-point 6s linear -5.55s infinite;
    }
  }
}

@keyframes assistant-orbit-float {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-0.065em);
  }
}

@keyframes assistant-orbit-point {
  from {
    offset-distance: 0%;
  }
  to {
    offset-distance: 100%;
  }
}

@keyframes assistant-orbit-blink {
  0%,
  34%,
  38%,
  100% {
    transform: scaleY(1);
  }
  35.5%,
  36.3% {
    transform: scaleY(0.22);
  }
}
</style>
