<script setup lang="ts">
import type { MixedProcessItem } from '../src/mixedAnswer'

defineProps<{
  variant: 'list' | 'cards'
  align?: 'start' | 'center'
  items: MixedProcessItem[]
}>()
</script>

<template>
  <view
    class="answer-process"
    :class="[
      'answer-process-' + variant,
      { 'answer-process-centered': align === 'center' },
    ]"
    role="list"
    aria-label="执行流程"
  >
    <view
      v-for="(item, index) in items"
      :key="index"
      class="answer-process-stage"
      role="listitem"
    >
      <view
        class="answer-process-step workspace-surface-control"
        :class="item.tone && 'answer-process-' + item.tone"
      >
        <text v-if="variant === 'list'" class="answer-process-index">{{
          String(index + 1).padStart(2, '0')
        }}</text>
        <view class="answer-process-copy">
          <text class="answer-process-title" selectable>{{ item.title }}</text>
          <text
            v-if="item.description"
            class="answer-process-description"
            selectable
            >{{ item.description }}</text
          >
        </view>
      </view>
      <text
        v-if="index < items.length - 1"
        class="answer-process-arrow"
        aria-hidden="true"
        >↓</text
      >
    </view>
  </view>
</template>

<style scoped>
.answer-process {
  display: grid;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
}

.answer-process-step {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: 9px;
  padding: 10px 12px;
  border-inline-start: 2px solid transparent;
  border-radius: var(--radius-8);
}

.answer-process-list .answer-process-step {
  grid-template-columns: 2.2em minmax(0, 1fr);
}

.answer-process-cards .answer-process-step {
  background: var(--surface-raised);
}

.answer-process-step.answer-process-info {
  border-inline-start-color: var(--control-accent);
}

.answer-process-step.answer-process-success {
  border-inline-start-color: var(--status-online);
  background: color-mix(
    in srgb,
    var(--status-online) 12%,
    var(--surface-raised)
  );
}

.answer-process-step.answer-process-warning {
  border-inline-start-color: var(--status-offline);
  background: color-mix(
    in srgb,
    var(--status-offline) 12%,
    var(--surface-raised)
  );
}

.answer-process-step.answer-process-danger {
  border-inline-start-color: var(--text-error);
  background: color-mix(in srgb, var(--text-error) 12%, var(--surface-raised));
}

.answer-process-copy {
  display: grid;
  gap: 3px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.answer-process-index,
.answer-process-title {
  font-weight: 650;
}

.answer-process-description,
.answer-process-arrow {
  color: var(--neutral-aa);
}

.answer-process-arrow {
  display: block;
  padding: 3px 12px;
  line-height: 1.45;
}

.answer-process-cards .answer-process-arrow {
  text-align: center;
}

.answer-process-centered .answer-process-copy {
  text-align: center;
}
</style>
