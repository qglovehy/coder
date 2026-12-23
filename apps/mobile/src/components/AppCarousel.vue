<script setup lang="ts">
import AppIcon from './AppIcon.vue'

const props = withDefaults(
  defineProps<{
    slideKeys: string[]
    current: number
    vertical?: boolean
    label?: string
    previousLabel?: string
    nextLabel?: string
  }>(),
  {
    label: '轮播图',
    previousLabel: '上一张',
    nextLabel: '下一张',
  },
)
const emit = defineEmits<{ 'update:current': [index: number] }>()

/** 统一处理按钮和手势切换，首尾保留当前位置。
 * @param index 新的页面索引。
 */
function select(index: number) {
  if (
    Number.isInteger(index) &&
    index >= 0 &&
    index < props.slideKeys.length &&
    index !== props.current
  ) {
    emit('update:current', index)
  }
}

/** 接收 uni-app 轮播滑动事件。
 * @param event 当前页与切换来源。
 */
function onChange(event: { detail: { current: number; source?: string } }) {
  if (event.detail.source !== '') {
    select(event.detail.current)
  }
}
</script>

<template>
  <view
    v-if="slideKeys.length"
    class="app-carousel"
    role="region"
    :aria-label="label"
  >
    <swiper
      class="app-carousel-viewport"
      :vertical="vertical"
      :current="current"
      :duration="200"
      :disable-touch="slideKeys.length < 2"
      @change="onChange"
    >
      <swiper-item v-for="(key, index) in slideKeys" :key="key">
        <slot v-if="Math.abs(index - current) <= 1" :index="index" />
      </swiper-item>
    </swiper>

    <view
      v-if="slideKeys.length > 1 || $slots.caption"
      class="app-carousel-controls"
    >
      <view class="app-carousel-caption">
        <slot name="caption" :index="current" />
      </view>

      <template v-if="slideKeys.length > 1">
        <button
          class="app-carousel-step"
          hover-class="none"
          :aria-label="previousLabel"
          :disabled="current === 0"
          @click="select(current - 1)"
        >
          <AppIcon name="arrow" :size="14" />
        </button>

        <text class="app-carousel-position" aria-live="polite"
          >{{ current + 1 }} / {{ slideKeys.length }}</text
        >

        <button
          class="app-carousel-step app-carousel-next"
          hover-class="none"
          :aria-label="nextLabel"
          :disabled="current === slideKeys.length - 1"
          @click="select(current + 1)"
        >
          <AppIcon name="arrow" :size="14" />
        </button>
      </template>
    </view>
  </view>
</template>

<style scoped>
.app-carousel {
  width: 100%;
  min-width: 0;
}
.app-carousel-viewport {
  height: var(--carousel-height, 240px);
}
.app-carousel-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--neutral-aa);
  font-size: 12px;
}
.app-carousel-caption {
  flex: 1;
  min-width: 0;
}
.app-carousel-step {
  --button-disabled-background: var(--transparent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: var(--radius-6);
}
.app-carousel-next {
  transform: rotate(180deg);
}
.app-carousel-position {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>
