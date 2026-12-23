<script setup lang="ts">
import type { MixedWorkflowGroup } from '../src/mixedAnswer'
import MixedAnswerCode from './MixedAnswerCode.vue'

defineProps<{ language: string; groups: MixedWorkflowGroup[] }>()
</script>

<template>
  <view class="answer-workflow">
    <view
      v-for="(group, index) in groups"
      :key="index"
      class="answer-command-group"
    >
      <text class="answer-command-title" role="heading" aria-level="3">{{
        group.title
      }}</text>
      <MixedAnswerCode
        :block="{ type: 'code', language, text: group.text, citations: [] }"
      />
    </view>
  </view>
</template>

<style scoped>
.answer-workflow,
.answer-command-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  min-width: 0;
}

.answer-workflow {
  gap: 13px;
}

.answer-command-title {
  font-weight: 650;
}
</style>
