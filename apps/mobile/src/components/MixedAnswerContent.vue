<script setup lang="ts">
import { provide, ref } from 'vue'
import { mixedHost } from '@coder/mixed-answer/vue/host'
import AnswerRenderer from '@coder/mixed-answer/vue'
import type { MixedAnswer } from '@coder/mixed-answer/source'
import { mixedAnswerForDisplay } from '@/services/mixedAnswerSources'
import AppCarousel from './AppCarousel.vue'
import AttachmentPreview from './AttachmentPreview.vue'
import MarkdownContent from './MarkdownContent.vue'
import MixedAnswerGraphic from './MixedAnswerGraphic.vue'
import AppList from './AppList.vue'
import AppNotice from './AppNotice.vue'
import AppProgress from './AppProgress.vue'
import CollapsePanel from './CollapsePanel.vue'
import AppIcon from './AppIcon.vue'
import AppScrollView from './AppScrollView.vue'
// #ifdef H5
import ImageCopyMenu from './ImageCopyMenu.vue'

const copyMenu = ref<InstanceType<typeof ImageCopyMenu>>()
// #endif

provide(mixedHost, {
  mixedAnswerForDisplay,
  AppCarousel,
  AttachmentPreview,
  MarkdownContent,
  MixedAnswerGraphic,
  AppList,
  AppNotice,
  AppProgress,
  CollapsePanel,
  AppIcon,
  AppScrollView,
  // #ifdef H5
  imageContextMenu: (event, source) => copyMenu.value?.open(event, source),
  // #endif
})
const props = defineProps<{
  answer: MixedAnswer
  loadImage?: (id: string) => Promise<string>
  documentLayout?: boolean
  documentImages?: Readonly<Record<string, { src: string; label: string }>>
  compact?: boolean
  documentPresentation?: (source: string) => MixedAnswer
}>()
const emit = defineEmits<{
  link: [url: string]
  'read-webpage': [url: string]
}>()
</script>
<template>
  <AnswerRenderer
    v-bind="props"
    @link="emit('link', $event)"
    @read-webpage="emit('read-webpage', $event)"
  />
  <!-- #ifdef H5 -->
  <ImageCopyMenu ref="copyMenu" />
  <!-- #endif -->
</template>
