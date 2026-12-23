<script setup lang="ts">
import type { MixedResourceItem } from '../src/mixedAnswer'
import MixedAnswerLink from './MixedAnswerLink.vue'
import MixedAnswerStatus from './MixedAnswerStatus.vue'

defineProps<{ items: MixedResourceItem[] }>()
const emit = defineEmits<{ link: [url: string] }>()
</script>

<template>
  <view class="answer-resources" role="list" aria-label="资源清单">
    <view
      v-for="(item, index) in items"
      :key="index"
      class="answer-resource"
      role="listitem"
    >
      <view class="answer-resource-copy">
        <MixedAnswerLink
          v-if="item.url"
          :label="item.title"
          :url="item.url"
          @link="emit('link', $event)"
        />
        <text v-else class="answer-resource-title" selectable>{{
          item.title
        }}</text>
        <text
          v-if="item.description"
          class="answer-resource-description"
          selectable
          >{{ item.description }}</text
        >
      </view>
      <MixedAnswerStatus v-if="item.status" v-bind="item.status" />
    </view>
  </view>
</template>

<style scoped>
.answer-resources {
  display: grid;
  gap: 8px;
}

.answer-resource {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 8px;
  min-width: 0;
  line-height: 1.5;
}

.answer-resource-description {
  color: var(--neutral-aa);
}

.answer-resource-copy {
  display: grid;
  gap: 3px;
  overflow-wrap: anywhere;
}

.answer-resource-title {
  font-weight: 650;
}

.answer-resource :deep(.answer-status) {
  max-width: min(28vw, 110px);
}
</style>
