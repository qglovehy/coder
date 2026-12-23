<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import { computed } from 'vue'
import type { RemoteItem } from '@/types/protocol'
import CollapsePanel from '@/components/CollapsePanel.vue'
import { activitySummary } from '@/services/toolPresentation'
import MessageContent from './MessageContent.vue'
import ScreenshotCarousel from './ScreenshotCarousel.vue'
import { localizeUsageLimitError } from '@/services/usageLimitError'

const props = defineProps<{
  items: RemoteItem[]
  turnId: string
  turnStatus?: string
  projectId: string
  expanded: boolean
  expandedItems: Set<string>
}>()
const emit = defineEmits<{
  'update:expanded': [value: boolean]
  itemExpanded: [key: string, expanded: boolean]
}>()
const summary = computed(() => activitySummary(props.items, props.turnStatus))

/** 保存每项执行记录的折叠状态，虚拟列表重挂载后仍可恢复。
 * @param id 执行记录的真实标识。
 */
function itemKey(id: string) {
  return JSON.stringify(['item', props.turnId, id])
}
</script>

<template>
  <CollapsePanel
    class="activity-group"
    compact
    :icon="
      items.some((item) => item.type === 'commandExecution')
        ? 'terminal'
        : undefined
    "
    :title="summary.title"
    :status="summary.status"
    :expanded="expanded"
    @update:expanded="emit('update:expanded', $event)"
  >
    <AppScrollView
      v-if="items.length === 1 && !items[0].attachments?.length"
      class="activity-output"
      scroll-y
    >
      <text selectable>{{ localizeUsageLimitError(items[0].text) }}</text>
    </AppScrollView>

    <AppScrollView v-else class="activity-list" scroll-y>
      <view class="activity-items">
        <MessageContent
          v-for="item in items"
          :key="item.id"
          :item="item"
          hide-images
          :project-id="projectId"
          :expanded="expandedItems.has(itemKey(item.id))"
          @update:expanded="emit('itemExpanded', itemKey(item.id), $event)"
        />
      </view>
    </AppScrollView>
  </CollapsePanel>

  <ScreenshotCarousel :items="items" :project-id="projectId" />
</template>

<style scoped lang="scss">
.activity-output {
  max-height: min(40vh, 280px);
  overflow-y: auto;
  padding: 8px 0 12px;
  font:
    13px/1.6 ui-monospace,
    Consolas,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.activity-list {
  max-height: min(40vh, 280px);
  overflow-y: auto;
  margin: 4px 0 6px 5px;
  padding-left: 10px;
  border-left: 1px solid var(--neutral-33);
  min-width: 0;
}
.activity-items {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.activity-items :deep(.tool-message) {
  flex-shrink: 0;
}
</style>
