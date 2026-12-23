<script setup lang="ts">
import { progressStepLabels, type MixedProgressStep } from '../src/mixedAnswer'

defineProps<{ items: MixedProgressStep[] }>()
</script>

<template>
  <view class="progress-steps" role="list" aria-label="流程进度">
    <view
      v-for="(item, index) in items"
      :key="index + ':' + (item.time || '') + ':' + item.text"
      class="progress-step"
      :class="[
        item.state,
        index === items.length - 1 && 'progress-step-newest',
      ]"
      :aria-current="item.state === 'running' ? 'step' : undefined"
      role="listitem"
    >
      <view class="progress-marker" aria-hidden="true" />
      <view
        class="progress-entry"
        :class="{ 'workspace-surface-control': item.state === 'running' }"
      >
        <view v-if="item.time || item.state" class="progress-meta">
          <text v-if="item.time" class="progress-time">{{ item.time }}</text>
          <text v-if="item.state" class="progress-state">{{
            progressStepLabels[item.state]
          }}</text>
        </view>
        <text class="progress-text" selectable>{{ item.text }}</text>
      </view>
    </view>
  </view>
</template>

<style scoped>
.progress-steps {
  --progress-line: var(--neutral-33, GrayText);
  min-width: 0;
  /* 12px 圆点的光圈放大到两倍时，左侧需要 6px 空间。 */
  padding-inline-start: 6px;
}

.progress-step {
  --progress-accent: var(--neutral-98, GrayText);
  position: relative;
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr);
  gap: 12px;
  padding-bottom: 8px;
}

.progress-step:last-child {
  padding-bottom: 0;
}

.progress-step-newest {
  animation: progress-step-arrive 220ms ease both;
}

@keyframes progress-step-arrive {
  from {
    opacity: 0.4;
    transform: translateY(7px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.progress-step:not(:last-child)::before {
  content: '';
  position: absolute;
  top: 17px;
  bottom: -17px;
  inset-inline-start: 5px;
  width: 2px;
  background: var(--progress-line);
}

.progress-marker {
  z-index: 1;
  box-sizing: border-box;
  width: 12px;
  height: 12px;
  margin-top: 11px;
  border: 2px solid var(--progress-accent);
  border-radius: var(--radius-pill, 50%);
  background: var(--surface-dialog, Canvas);
}

.progress-entry {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 7px 10px;
  border-radius: var(--radius-8, 8px);
}

.progress-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  font-size: 12px;
  line-height: 18px;
}

.progress-time {
  color: var(--neutral-aa, currentColor);
  font-variant-numeric: tabular-nums;
}

.progress-state {
  padding-inline: 6px;
  border: 1px solid var(--progress-accent);
  border-radius: var(--radius-pill, 999px);
  color: var(--progress-accent);
  font-weight: 600;
}

.progress-text {
  color: var(--neutral-dd, currentColor);
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.running {
  --progress-accent: var(--control-accent, currentColor);
}

.running .progress-entry {
  background: var(--surface-raised, transparent);
}

.running .progress-marker {
  position: relative;
}

.running .progress-marker::after {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: inherit;
  background: var(--progress-accent);
  animation: progress-marker-breathe 2.4s ease-in-out infinite;
}

@keyframes progress-marker-breathe {
  0%,
  100% {
    opacity: 0.28;
    transform: scale(1);
  }

  50% {
    opacity: 0.12;
    transform: scale(2);
  }
}

@media (prefers-reduced-motion: reduce) {
  .progress-step-newest {
    animation: none;
  }

  .running .progress-marker::after {
    animation: none;
    opacity: 0;
  }
}

.completed {
  --progress-accent: var(--toast-success-text, currentColor);
}

.failed {
  --progress-accent: var(--text-error, currentColor);
}

.running .progress-marker,
.completed .progress-marker,
.failed .progress-marker {
  background: var(--progress-accent);
}
</style>
