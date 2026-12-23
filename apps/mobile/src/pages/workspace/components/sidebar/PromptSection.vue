<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'
import PromptChoices from './PromptChoices.vue'

defineProps<{
  collapsed: boolean
  promptCategory: string
  defaultPromptCategory: string
  promptChoices: { id: string; name: string }[]
  promptDisabled: boolean
}>()
const emit = defineEmits<{
  collapse: [collapsed: boolean]
  openSettings: []
  selectPrompt: [category: string]
}>()
</script>

<template>
  <view
    class="right-panel-prompts-section"
    :class="{ 'right-panel-section-collapsed': collapsed }"
    role="region"
    aria-label="智能体"
  >
    <view class="right-panel-heading">
      <button
        v-if="!collapsed"
        class="right-panel-title text-button"
        hover-class="none"
        aria-label="打开智能体设置"
        data-tooltip=""
        @click="emit('openSettings')"
      >
        <AppIcon name="file" :size="17" />

        <text>智能体</text>

        <AppIcon name="settings" :size="14" />
      </button>
      <button
        class="icon-button right-panel-section-toggle"
        hover-class="none"
        :aria-label="collapsed ? '展开智能体切换' : '收起智能体切换'"
        :data-tooltip="collapsed ? '展开智能体切换' : '收起智能体切换'"
        :aria-expanded="!collapsed"
        @click="emit('collapse', !collapsed)"
      >
        <AppIcon :name="collapsed ? 'file' : 'chevron'" :size="16" />
      </button>
    </view>

    <view
      class="right-panel-reveal"
      :aria-hidden="collapsed"
      :inert="collapsed || undefined"
    >
      <view class="right-panel-clip">
        <view class="right-panel-body">
          <PromptChoices
            :prompt-category="promptCategory"
            :default-prompt-category="defaultPromptCategory"
            :prompt-choices="promptChoices"
            :prompt-disabled="promptDisabled"
            @select-prompt="emit('selectPrompt', $event)"
          />

          <slot />
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.right-panel-prompts-section {
  display: flex;
  align-self: flex-end;
  flex-direction: column;
  width: var(--right-panel-expanded-size, var(--right-panel-width));
  max-width: 100%;
  min-height: 44px;
  border: 1px solid var(--neutral-29);
  border-radius: var(--radius-10);
  background: var(--surface-canvas);
  pointer-events: auto;
  transition: width var(--right-panel-motion);
}
.right-panel-section-collapsed {
  --icon-filter: var(--icon-monochrome-filter);

  width: var(--right-panel-collapsed-size, var(--right-panel-rail-width));
  flex-shrink: 0;
  background: var(--surface-panel);
}
.right-panel-heading,
.right-panel-title {
  display: flex;
  align-items: center;
  gap: 8px;
}
.right-panel-heading {
  flex-shrink: 0;
  justify-content: space-between;
  padding: 3px 5px 3px 12px;
}
.right-panel-section-collapsed .right-panel-heading {
  justify-content: center;
  padding: 3px 0;
}
.right-panel-heading .right-panel-title {
  min-width: 0;
  min-height: 32px;
  padding: 0 7px;
  border: 1px solid var(--neutral-29);
  border-radius: var(--radius-6);
  color: var(--neutral-dd);
  font-size: 13px;
  text-align: left;
  white-space: nowrap;
}
.right-panel-section-toggle {
  width: 36px;
  height: 36px;
}
.right-panel-title:hover,
.right-panel-section-toggle:hover {
  background: transparent;
}
.right-panel-title:hover {
  color: var(--text-link);
}
.right-panel-reveal {
  display: grid;
  min-height: 0;
  grid-template-rows: 1fr;
  opacity: 1;
  transition:
    grid-template-rows var(--right-panel-motion),
    opacity 180ms ease;
}
.right-panel-section-collapsed .right-panel-reveal {
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
}
.right-panel-clip,
.right-panel-body {
  display: flex;
  min-height: 0;
  flex-direction: column;
}
.right-panel-clip {
  min-width: 0;
  overflow: hidden;
}
.right-panel-body {
  gap: 10px;
  padding-block: 4px 12px;
}
@media (prefers-reduced-motion: reduce) {
  .right-panel-prompts-section,
  .right-panel-reveal {
    transition: none;
  }
}
</style>
