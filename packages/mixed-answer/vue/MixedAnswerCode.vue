<script setup lang="ts">
import { useMixedHost } from './host'
import { computed } from 'vue'
import type { MixedAnswerBlock } from '../src/mixedAnswer'
import { mixedBlockMarkdown } from '../src/mixedAnswerMarkdown'

const { MarkdownContent } = useMixedHost()

const props = defineProps<{
  block: Extract<MixedAnswerBlock, { type: 'code' }>
}>()
const source = computed(() => mixedBlockMarkdown(props.block))
</script>

<template>
  <MarkdownContent
    class="answer-code workspace-surface-control"
    :source="source"
  />
</template>
