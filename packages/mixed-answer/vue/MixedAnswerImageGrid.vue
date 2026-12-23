<script setup lang="ts">
import type { MixedImageSource } from '../src/mixedAnswer'
import MixedAnswerImage from './MixedAnswerImage.vue'

defineProps<{
  images: MixedImageSource[]
  load?: (id: string) => Promise<string>
}>()
</script>

<template>
  <view class="mixed-image-grid" role="list" aria-label="图片组">
    <view
      v-for="(image, index) in images"
      :key="index + ':' + (image.assetId ?? image.url)"
      class="mixed-image-grid-item"
      role="listitem"
    >
      <MixedAnswerImage v-bind="image" :load="load" thumbnail />
    </view>
  </view>
</template>

<style scoped>
.mixed-image-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  align-items: start;
  gap: 12px;
}
.mixed-image-grid-item {
  min-width: 0;
}
.mixed-image-grid-item:only-child {
  max-width: 360px;
}
</style>
