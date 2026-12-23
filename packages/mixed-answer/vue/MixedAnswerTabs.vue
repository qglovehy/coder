<script setup lang="ts">
import { ref, watch } from 'vue'
import type { MixedTab } from '../src/mixedAnswer'

const props = defineProps<{
  tabs: readonly MixedTab[]
  title?: string
  subtitle?: string
  badge?: string
}>()
const active = ref(0)
const group = 'answer-tabs-' + ++nextGroup

watch(
  () => props.tabs,
  () => {
    active.value = 0
  },
)

/** Navigate the horizontal tab list and focus the newly selected tab.
 * @param event Keyboard event from the current tab.
 */
function moveTab(event: KeyboardEvent) {
  // #ifdef H5
  const count = props.tabs.length
  const positions: Record<string, number> = {
    ArrowLeft: (active.value + count - 1) % count,
    ArrowRight: (active.value + 1) % count,
    Home: 0,
    End: count - 1,
  }
  const position = positions[event.key]

  if (typeof position !== 'number') {
    return
  }

  event.preventDefault()

  active.value = position

  document.getElementById(group + '-' + position)?.focus()
  // #endif
}
</script>

<script lang="ts">
let nextGroup = 0
</script>

<template>
  <view class="answer-tabs">
    <view v-if="title || subtitle || badge" class="answer-tabs-header">
      <view class="answer-tabs-heading">
        <text
          v-if="title"
          class="answer-tabs-title"
          role="heading"
          aria-level="3"
          >{{ title }}</text
        >
        <text v-if="subtitle" class="answer-tabs-subtitle" selectable>{{
          subtitle
        }}</text>
      </view>
      <text v-if="badge" class="answer-tabs-badge">{{ badge }}</text>
    </view>
    <view class="answer-tab-list workspace-surface-control" role="tablist" aria-label="答复选项卡">
      <button
        v-for="(tab, index) in tabs"
        :id="group + '-' + index"
        :key="tab.label"
        class="answer-tab"
        :class="{ 'answer-tab-active': active === index }"
        role="tab"
        :tabindex="active === index ? 0 : -1"
        :aria-selected="active === index"
        :aria-controls="group + '-panel'"
        hover-class="none"
        @click="active = index"
        @keydown="moveTab"
      >
        {{ tab.label }}
      </button>
    </view>
    <view
      v-if="tabs[active]"
      :id="group + '-panel'"
      class="answer-tab-panel"
      role="tabpanel"
      tabindex="0"
      :aria-labelledby="group + '-' + active"
    >
      <slot v-if="tabs[active].blocks" :blocks="tabs[active].blocks" />
      <text v-else class="answer-tab-text" selectable>{{
        tabs[active].text
      }}</text>
    </view>
  </view>
</template>

<style scoped>
.answer-tabs {
  min-width: 0;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
}

.answer-tabs-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: start;
  gap: 6px 12px;
  padding: 12px 12px 7px;
}

.answer-tabs-heading {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.answer-tabs-title {
  font-size: 16px;
  font-weight: 650;
}

.answer-tabs-subtitle,
.answer-tabs-badge {
  font-size: 13px;
  color: var(--neutral-aa);
}

.answer-tab-list {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  padding: 4px 6px 0;
  border-bottom: 1px solid var(--neutral-33);
}

.answer-tab {
  flex: 1 0 auto;
  max-width: 70%;
  margin: 0;
  padding: 6px 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: var(--radius-none);
  background: transparent;
  color: var(--neutral-aa);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.answer-tab::after {
  border: 0;
}

.answer-tab:not(.answer-tab-active):hover {
  background-color: var(--workspace-option-hover, transparent);
}

.answer-tab-active {
  background-color: var(--workspace-option-selected, transparent);
  box-shadow: var(--workspace-option-ring, none);
  border-bottom-color: var(--control-accent);
  color: var(--neutral-dd);
  font-weight: 650;
}

.answer-tab-panel {
  display: block;
  padding: 12px;
  overflow-wrap: anywhere;
}

.answer-tab-text {
  white-space: pre-wrap;
}
</style>
