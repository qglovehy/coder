<script setup lang="ts">
import { computed } from 'vue'
import MixedAnswerContent from './MixedAnswerContent.vue'
import { richTextPresentation } from './richTextPresentation'
import { richTextImage, type RichTextImage } from './richTextEditor'

const props = defineProps<{
  source: string
  images?: Readonly<Record<string, RichTextImage>>
  compact?: boolean
}>()
const emit = defineEmits<{ link: [url: string] }>()
const answer = computed(() => present(props.source))

/** Convert the document or a nested list item using the current image references.
 * @param source Markdown from this document.
 */
function present(source: string) {
  return richTextPresentation(source, Object.keys(props.images ?? {}))
}

/** Resolve mixed images using the same document-owned references as the editor.
 * @param id Image reference from a mixed block.
 */
function loadImage(id: string) {
  const source = richTextImage(props.images, id)?.src

  return source
    ? Promise.resolve(source)
    : Promise.reject(new Error('图片不可用'))
}
</script>

<template>
  <view
    class="rich-text-preview"
    :class="{ 'rich-text-preview-compact': compact }"
  >
    <MixedAnswerContent
      v-if="source.trim()"
      :answer="answer"
      :document-images="images"
      :load-image="loadImage"
      :compact="compact"
      :document-presentation="present"
      document-layout
      @link="emit('link', $event)"
    />
    <text v-else class="rich-text-preview-empty">暂无正文</text>
  </view>
</template>

<style scoped>
.rich-text-preview {
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  padding-inline: var(--rich-text-padding-inline, 0px);
  padding-block-end: 12px;
  line-height: 1.75;
}
.rich-text-preview-empty {
  color: var(--neutral-aa);
}
.rich-text-preview-compact {
  padding-block-end: 0;
}
</style>
