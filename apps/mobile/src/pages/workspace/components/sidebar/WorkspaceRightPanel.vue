<script setup lang="ts">
import PromptSection from './PromptSection.vue'
import { computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import KnowledgeCitationList from '@/components/KnowledgeCitationList.vue'
import type { RemoteMemory } from '@coder/protocol/computerMemory'
import type { SoulProgress } from '@coder/protocol/remote'
import type { KnowledgeCitation } from '@coder/protocol/personalKnowledge'
import { computerResourceLabels } from '../memory/computerResourceLabels'
import MemoryStatusIcon from '../memory/MemoryStatusIcon.vue'

const props = defineProps<{
  label?: string
  memoryCollapsed: boolean
  promptsCollapsed: boolean
  showMemory: boolean
  snapshot: RemoteMemory | null
  promptChoices?: { id: string; name: string }[]
  promptCategory: string
  defaultPromptCategory: string
  promptDisabled: boolean
  soulProgress?: SoulProgress | null
  knowledgeStatus?: string
  citations?: KnowledgeCitation[]
  knowledgeCollapsed?: boolean
}>()
const emit = defineEmits<{
  collapse: [
    section: 'memoryCollapsed' | 'promptsCollapsed' | 'knowledgeCollapsed',
    collapsed: boolean,
  ]
  openResources: []
  openPromptSettings: []
  selectPrompt: [category: string]
  openCitation: [citation: KnowledgeCitation]
}>()
const memory = computed(() => computerResourceLabels(props.snapshot))
const railOnly = computed(
  () =>
    (!props.showMemory || props.memoryCollapsed) &&
    (!props.promptChoices || props.promptsCollapsed) &&
    (!props.knowledgeStatus || props.knowledgeCollapsed),
)
</script>

<template>
  <view
    class="workspace-right-panel"
    :class="{ 'right-panel-rail': railOnly }"
    role="complementary"
    :aria-label="label || '三屏右栏'"
  >
    <view
      v-if="showMemory"
      class="right-panel-section"
      :class="{ 'right-panel-section-collapsed': memoryCollapsed }"
      role="region"
      aria-label="内存监控"
    >
      <view class="right-panel-heading">
        <button
          v-if="!memoryCollapsed"
          class="right-panel-title text-button"
          hover-class="none"
          aria-label="打开电脑资源"
          aria-haspopup="dialog"
          data-tooltip=""
          @click="emit('openResources')"
        >
          <MemoryStatusIcon :level="memory.level" :size="22" />

          <text>内存监控</text>
        </button>
        <button
          class="icon-button right-panel-section-toggle"
          hover-class="none"
          :aria-label="memoryCollapsed ? '展开内存监控' : '收起内存监控'"
          :data-tooltip="memoryCollapsed ? '展开内存监控' : '收起内存监控'"
          :aria-expanded="!memoryCollapsed"
          @click="emit('collapse', 'memoryCollapsed', !memoryCollapsed)"
        >
          <MemoryStatusIcon
            v-if="memoryCollapsed"
            :level="memory.level"
            :size="16"
          />
          <AppIcon v-else name="chevron" :size="16" />
        </button>
      </view>

      <view
        class="right-panel-reveal"
        :aria-hidden="memoryCollapsed"
        :inert="memoryCollapsed || undefined"
      >
        <view class="right-panel-clip">
          <view class="right-panel-body">
            <view class="right-panel-stats" :class="memory.level">
              <text class="right-panel-usage">{{ memory.usage }}</text>

              <text>{{ memory.capacity }}</text>
            </view>

            <view
              v-if="memory.level"
              class="right-panel-meter"
              aria-hidden="true"
            >
              <view
                class="right-panel-meter-fill"
                :class="memory.level"
                :style="{ width: memory.usage }"
              />
            </view>

            <view class="right-panel-stats right-panel-network">
              <text class="right-panel-upload">
                ↑ 上行 {{ memory.traffic?.upload ?? '—' }}
              </text>

              <text class="right-panel-download">
                ↓ 下行 {{ memory.traffic?.download ?? '—' }}
              </text>
            </view>
          </view>
        </view>
      </view>
    </view>

    <PromptSection
      v-if="promptChoices"
      :collapsed="promptsCollapsed"
      :prompt-category="promptCategory"
      :default-prompt-category="defaultPromptCategory"
      :prompt-choices="promptChoices"
      :prompt-disabled="promptDisabled"
      @collapse="emit('collapse', 'promptsCollapsed', $event)"
      @open-settings="emit('openPromptSettings')"
      @select-prompt="emit('selectPrompt', $event)"
    >
      <view v-if="soulProgress" class="right-panel-progress" aria-live="polite">
        <text>最近进展 · {{ soulProgress.date }}</text>
        <text>{{ soulProgress.title }}</text>
      </view>
    </PromptSection>
    <view
      v-if="knowledgeStatus"
      class="right-panel-section right-panel-knowledge"
      :class="{ 'right-panel-section-collapsed': knowledgeCollapsed }"
      role="region"
      aria-label="引用资料"
    >
      <view class="right-panel-heading">
        <button
          v-if="!knowledgeCollapsed"
          class="right-panel-title text-button"
          hover-class="none"
          @click="emit('collapse', 'knowledgeCollapsed', true)"
        >
          <AppIcon name="knowledge" :size="17" />
          <text>引用资料</text>
        </button>
        <button
          class="icon-button right-panel-section-toggle"
          hover-class="none"
          :aria-label="knowledgeCollapsed ? '展开引用资料' : '收起引用资料'"
          :data-tooltip="knowledgeCollapsed ? '展开引用资料' : '收起引用资料'"
          :aria-expanded="!knowledgeCollapsed"
          @click="emit('collapse', 'knowledgeCollapsed', !knowledgeCollapsed)"
        >
          <AppIcon
            :name="knowledgeCollapsed ? 'knowledge' : 'chevron'"
            :size="16"
          />
        </button>
      </view>
      <view
        class="right-panel-reveal"
        :aria-hidden="knowledgeCollapsed"
        :inert="knowledgeCollapsed || undefined"
      >
        <view class="right-panel-clip">
          <text class="right-panel-knowledge-status" role="status">{{
            knowledgeStatus
          }}</text>
          <view class="right-panel-citations">
            <KnowledgeCitationList
              :citations="citations ?? []"
              @open="emit('openCitation', $event)"
            />
          </view>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.right-panel-section.right-panel-knowledge {
  display: flex;
  min-height: 44px;
  flex-direction: column;
  flex-shrink: 1;
  max-height: calc(var(--right-panel-viewport-height) / 2);
}
.right-panel-section > .right-panel-heading {
  flex-shrink: 0;
}
.right-panel-section > .right-panel-reveal {
  min-height: 0;
}
.right-panel-section .right-panel-clip {
  display: flex;
  flex-direction: column;
}
.right-panel-knowledge-status {
  flex-shrink: 0;
  padding: 4px 12px 10px;
  font-size: 12px;
  color: var(--neutral-aa);
  overflow-wrap: anywhere;
}
.right-panel-citations {
  min-height: 0;
  max-height: min(42vh, 420px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.right-panel-progress {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-inline: 12px;
  padding: 8px 10px 0;
  color: var(--neutral-88);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.workspace-right-panel {
  --right-panel-viewport-height: min(var(--viewport-height, 100dvh), 100dvh);
  --right-panel-expanded-size: var(
    --right-panel-width,
    calc(clamp(228px, 17vw, 310px) - 10px)
  );
  --right-panel-collapsed-size: var(--right-panel-rail-width, 40px);
  --right-panel-motion: 240ms cubic-bezier(0.2, 0.8, 0.2, 1);

  position: absolute;
  top: 10px;
  right: var(--right-panel-offset, 10px);
  display: flex;
  width: var(--right-panel-expanded-size);
  max-height: calc(
    var(--right-panel-viewport-height) - 110px - var(--safe-inset-top, 0px) -
      var(--safe-inset-bottom, 0px)
  );
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  pointer-events: none;
  transition: width var(--right-panel-motion);
}
.workspace-right-panel.right-panel-rail {
  width: var(--right-panel-collapsed-size);
}
.right-panel-section-toggle {
  width: 36px;
  height: 36px;
}
.right-panel-section {
  flex-shrink: 0;
  align-self: flex-end;
  width: var(--right-panel-expanded-size);
  max-width: 100%;
  border: 1px solid var(--neutral-29);
  border-radius: var(--radius-10);
  background: var(--surface-canvas);
  pointer-events: auto;
  transition: width var(--right-panel-motion);
}
.right-panel-section-collapsed {
  --icon-filter: var(--icon-monochrome-filter);

  width: var(--right-panel-collapsed-size);
  flex-shrink: 0;
  background: var(--surface-panel);
}
.right-panel-reveal {
  display: grid;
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
.right-panel-clip {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.right-panel-body {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 10px;
  padding: 4px 12px 12px;
}
.right-panel-heading,
.right-panel-title,
.right-panel-stats {
  display: flex;
  align-items: center;
  gap: 8px;
}
.right-panel-heading {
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
.right-panel-title:hover,
.right-panel-section-toggle:hover {
  background: transparent;
}
.right-panel-title:hover {
  color: var(--text-link);
}
.right-panel-stats {
  justify-content: space-between;
  color: var(--neutral-aa);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.right-panel-network {
  flex-wrap: wrap;
}
.right-panel-upload {
  color: var(--control-accent);
}
.right-panel-download {
  color: var(--toast-success-text);
}
.right-panel-usage {
  font-size: 16px;
  font-weight: 600;
}
.right-panel-meter {
  height: 3px;
  background: var(--neutral-29);
}
.right-panel-meter-fill {
  display: block;
  height: 100%;
  background: currentColor;
}
.normal .right-panel-usage,
.right-panel-meter-fill.normal {
  color: var(--quota-full);
}
.warning .right-panel-usage,
.right-panel-meter-fill.warning {
  color: var(--toast-warning-text);
}
.critical .right-panel-usage,
.right-panel-meter-fill.critical {
  color: var(--toast-error-text);
}
@media (prefers-reduced-motion: reduce) {
  .workspace-right-panel,
  .right-panel-section,
  .right-panel-reveal {
    transition: none;
  }
}
</style>
