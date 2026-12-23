<script setup lang="ts">
import { useMixedHost } from './host'
import { computed, ref, watch } from 'vue'
import type { MixedImageSlide } from '../src/mixedAnswer'
import MixedAnswerImage from './MixedAnswerImage.vue'

const { AppCarousel, AttachmentPreview } = useMixedHost()

const props = defineProps<{
  slides: MixedImageSlide[]
  load?: (id: string) => Promise<string>
}>()
const slideKeys = computed(() =>
  props.slides.map(({ assetId, url }, index) => index + ':' + (assetId ?? url)),
)
const current = ref(0)
const preview = ref<{ name: string; source: string }>()

watch(slideKeys, (keys, previous) => {
  if (
    keys.length !== previous.length ||
    keys.some((key, index) => key !== previous[index])
  ) {
    current.value = 0

    preview.value = undefined
  }
})
</script>

<template>
  <view>
    <AppCarousel v-model:current="current" :slide-keys="slideKeys">
      <template #default="{ index }">
        <MixedAnswerImage
          :asset-id="slides[index].assetId"
          :url="slides[index].url"
          :alt="slides[index].alt"
          :load="load"
          fit
          @preview="preview = $event"
        />
      </template>

      <template #caption="{ index }">
        <text selectable>{{ slides[index]?.caption }}</text>
      </template>
    </AppCarousel>

    <AttachmentPreview
      v-if="preview"
      v-bind="preview"
      @close="preview = undefined"
    />
  </view>
</template>
