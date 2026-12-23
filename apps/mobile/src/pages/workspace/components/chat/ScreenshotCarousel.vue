<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RemoteItem } from '@/types/protocol'
import MessageAttachments from './MessageAttachments.vue'
import AppCarousel from '@/components/AppCarousel.vue'

const props = defineProps<{
  items: RemoteItem[]
  projectId: string
}>()
const slides = computed(() =>
  props.items.flatMap((item) =>
    (item.attachments || [])
      .filter((file) => file.kind === 'image')
      .map((file) => ({ file, title: item.text.split('\n')[0] })),
  ),
)
const selectedId = ref('')
const current = computed(() => {
  const index = slides.value.findIndex(
    (slide) => slide.file.id === selectedId.value,
  )

  return index < 0 ? Math.max(0, slides.value.length - 1) : index
})

// 新截图到达时跟随执行进度，普通文字更新不打断手动翻看。
watch(slides, (next, previous) => {
  if (
    !selectedId.value ||
    next.length !== previous?.length ||
    next[next.length - 1]?.file.id !==
      previous?.[previous.length - 1]?.file.id ||
    !next.some((slide) => slide.file.id === selectedId.value)
  ) {
    selectedId.value = next[next.length - 1]?.file.id || ''
  }
})

/** 按执行顺序切换截图，到达首尾时停止。
 * @param index 目标截图在轮播中的位置。
 */
function select(index: number) {
  const slide = slides.value[index]

  if (slide) {
    selectedId.value = slide.file.id
  }
}
</script>

<template>
  <AppCarousel
    class="screenshot-carousel"
    :slide-keys="slides.map(({ file }) => file.id)"
    :current="current"
    vertical
    label="操作截图"
    previous-label="上一张操作截图"
    next-label="下一张操作截图"
    @update:current="select"
  >
    <template #default="{ index }">
      <MessageAttachments
        :files="[slides[index].file]"
        :project-id="projectId"
        screenshots
      />
    </template>

    <template #caption="{ index }">
      <text class="screenshot-title">{{ slides[index]?.title }}</text>
    </template>
  </AppCarousel>
</template>

<style scoped lang="scss">
.screenshot-carousel {
  max-width: 560px;
  --carousel-height: 296px;
}
.screenshot-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 699px) {
  .screenshot-carousel {
    --carousel-height: 206px;
  }
}
</style>
