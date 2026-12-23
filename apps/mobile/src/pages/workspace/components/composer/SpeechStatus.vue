<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
// #ifndef H5
import { getCurrentInstance, onBeforeUnmount, onMounted } from 'vue'
import AppScrollView from '@/components/AppScrollView.vue'
// #endif

const props = defineProps<{
  draft: string
  partial: string
  seconds: number
  volume: number
}>()
const emit = defineEmits<{ multiline: [value: boolean] }>()
const minHeight = 46
let multiline = false

/** 语音面板超过单行高度时，通知输入区切换圆角。
 * @param height 面板实际高度，单位为 px。
 */
function reportHeight(height: number) {
  const next = height > minHeight

  if (next !== multiline) {
    multiline = next

    emit('multiline', next)
  }
}

const duration = computed(() =>
  Number.isFinite(props.seconds) ? Math.max(0, props.seconds) : 0,
)
const elapsed = computed(() => {
  const seconds = Math.floor(duration.value)

  return (
    Math.floor(seconds / 60)
      .toString()
      .padStart(2, '0') +
    ':' +
    (seconds % 60).toString().padStart(2, '0')
  )
})
const level = computed(() =>
  Number.isFinite(props.volume)
    ? Math.max(0, Math.min(100, props.volume)) / 100
    : 0,
)
const barWeights = [0.3, 0.55, 0.8, 0.6, 1, 0.6, 0.8, 0.55, 0.3]

// #ifdef H5
const status = ref<HTMLElement | { $el: HTMLElement }>()
const transcript = ref<HTMLElement | { $el: HTMLElement }>()

watch(
  status,
  (target, _previous, onCleanup) => {
    const element = target && ('$el' in target ? target.$el : target)

    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver(([entry]) => {
      reportHeight(entry.contentRect.height)
    })

    observer.observe(element)

    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)

watch(
  [transcript, () => props.draft, () => props.partial],
  () => {
    const target = transcript.value
    const element = target && ('$el' in target ? target.$el : target)

    element?.scrollTo?.({ top: element.scrollHeight })
  },
  { flush: 'post' },
)
// #endif
// #ifndef H5
const instance = getCurrentInstance()
const anchorPrefix = 'speech-tail-' + instance?.uid + '-'
const anchor = ref(0)
let measurementId = 0

/** 读取 App 面板高度，供外层更新圆角。 */
function measureNativeStatus() {
  if (typeof uni === 'undefined' || !uni.createSelectorQuery) {
    return
  }

  const id = ++measurementId
  const query = uni.createSelectorQuery().in(instance?.proxy)

  query.select('.speech-content').boundingClientRect()

  query.exec((results) => {
    const [bounds] = (results ?? []) as ({ height: number } | null)[]

    if (id === measurementId && bounds) {
      reportHeight(bounds.height)
    }
  })
}

watch(
  [() => props.draft, () => props.partial, () => duration.value > 0],
  measureNativeStatus,
  { flush: 'post' },
)

onMounted(() => {
  measureNativeStatus()

  if (typeof uni !== 'undefined') {
    uni.onWindowResize?.(measureNativeStatus)
  }
})

onBeforeUnmount(() => {
  measurementId++

  if (typeof uni !== 'undefined') {
    uni.offWindowResize?.(measureNativeStatus)
  }
})

watch(
  () => [props.draft, props.partial],
  () => {
    // 原生滚动视图仅在目标改变时滚动，交替使用两个尾部锚点。
    anchor.value = 1 - anchor.value
  },
  { flush: 'post' },
)
// #endif
</script>

<template>
  <view
    ref="status"
    class="speech-status"
    :class="{ 'speech-listening': duration > 0 }"
    :style="{ minHeight: minHeight + 'px' }"
  >
    <view class="speech-microphone" aria-hidden="true">
      <AppIcon name="microphone" :size="24" />
    </view>

    <view class="speech-content">
      <view class="speech-heading">
        <view class="speech-live-dot" aria-hidden="true" />
        <text class="speech-label" role="status">{{
          duration > 0 ? '正在聆听' : '准备麦克风…'
        }}</text>

        <text class="speech-time" aria-label="录音时长">{{ elapsed }}</text>
      </view>

      <template v-if="draft || partial">
        <!-- #ifdef H5 -->
        <view ref="transcript" class="speech-transcript">
          <text v-if="draft" class="speech-draft">{{ draft }}</text>
          <text v-if="partial" class="speech-partial">{{ partial }}</text>
        </view>
        <!-- #endif -->
        <!-- #ifndef H5 -->
        <AppScrollView
          class="speech-transcript"
          scroll-y
          scroll-with-animation
          :scroll-into-view="anchorPrefix + anchor"
        >
          <text v-if="draft" class="speech-draft">{{ draft }}</text>
          <text v-if="partial" class="speech-partial">{{ partial }}</text>
          <view :id="anchorPrefix + '0'" />
          <view :id="anchorPrefix + '1'" />
        </AppScrollView>
        <!-- #endif -->
      </template>

      <text v-else class="speech-hint">{{
        duration > 0 ? '说完点话筒结束 · 最长 60 秒' : '正在连接，请稍候'
      }}</text>
    </view>

    <view class="speech-wave" aria-hidden="true">
      <view
        v-for="(weight, index) in barWeights"
        :key="index"
        class="speech-wave-bar"
        :style="{ height: 4 + level * weight * 24 + 'px' }"
      />
    </view>
  </view>
</template>

<style scoped lang="scss">
.speech-status {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.speech-microphone {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 42px;
  height: 42px;
  border-radius: var(--radius-circle);
  background: color-mix(in srgb, var(--focus-ring) 14%, var(--hover-12));
  box-shadow: inset 0 0 0 1px
    color-mix(in srgb, var(--focus-ring) 20%, transparent);
  transition:
    transform 220ms ease,
    box-shadow 220ms ease;
}
.speech-microphone::before {
  content: '';
  position: absolute;
  inset: 0;
  border: 1px solid var(--focus-ring);
  border-radius: var(--radius-circle);
  opacity: 0;
}
.speech-listening .speech-microphone {
  transform: scale(1.04);
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--focus-ring) 38%, transparent),
    0 0 20px color-mix(in srgb, var(--focus-ring) 20%, transparent);
}
.speech-listening .speech-microphone::before {
  animation: speech-pulse 1.8s ease-out infinite;
}
.speech-microphone :deep(.app-icon) {
  filter: var(--icon-active-filter);
}
.speech-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.speech-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.speech-live-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: var(--radius-circle);
  background: var(--neutral-88);
  transition:
    background 180ms ease,
    box-shadow 180ms ease;
}
.speech-listening .speech-live-dot {
  background: var(--focus-ring);
  box-shadow: 0 0 9px color-mix(in srgb, var(--focus-ring) 72%, transparent);
  animation: speech-dot 1.4s ease-in-out infinite;
}
.speech-label {
  color: var(--neutral-ee);
  font-size: 12px;
  font-weight: 600;
}
.speech-time {
  color: var(--neutral-aa);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  padding: 2px 6px;
  border-radius: var(--radius-6);
  background: var(--hover-06);
}
.speech-transcript,
.speech-hint {
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.speech-transcript {
  max-height: 72px;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  overflow-anchor: none;
  scroll-behavior: smooth;
  white-space: pre-wrap;
}
.speech-draft,
.speech-partial {
  display: block;
}
.speech-draft + .speech-partial {
  margin-top: 2px;
}
.speech-draft {
  color: var(--neutral-dd);
}
.speech-partial {
  color: var(--neutral-99);
}
.speech-hint {
  color: var(--neutral-99);
}
.speech-wave {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 3px;
  height: 30px;
  padding-inline: 3px;
}
.speech-wave-bar {
  width: 3px;
  min-height: 4px;
  height: 4px;
  border-radius: var(--radius-3);
  background: linear-gradient(
    180deg,
    var(--focus-ring),
    color-mix(in srgb, var(--focus-ring) 48%, white)
  );
  box-shadow: 0 0 8px color-mix(in srgb, var(--focus-ring) 34%, transparent);
  transition:
    height 100ms ease-out,
    opacity 180ms ease;
  opacity: 0.42;
}
.speech-listening .speech-wave-bar {
  opacity: 0.94;
  animation: speech-wave 720ms ease-in-out infinite alternate;
}
.speech-wave-bar:nth-child(2n) {
  animation-delay: -240ms;
}
.speech-wave-bar:nth-child(3n) {
  animation-delay: -480ms;
}
@keyframes speech-pulse {
  from {
    transform: scale(1);
    opacity: 0.5;
  }
  to {
    transform: scale(1.2);
    opacity: 0;
  }
}
@keyframes speech-wave {
  from {
    filter: brightness(0.84);
  }
  to {
    filter: brightness(1.22);
  }
}
@keyframes speech-dot {
  50% {
    opacity: 0.56;
  }
}
@media (prefers-reduced-motion: reduce) {
  .speech-transcript {
    scroll-behavior: auto;
  }
  .speech-microphone::before {
    animation: none;
  }
  .speech-listening .speech-live-dot,
  .speech-listening .speech-wave-bar {
    animation: none;
  }
  .speech-microphone {
    transition: none;
  }
  .speech-wave-bar {
    transition: none;
  }
}
@media (max-width: 370px) {
  .speech-status {
    gap: 8px;
  }
  .speech-wave {
    gap: 2px;
  }
}
</style>
