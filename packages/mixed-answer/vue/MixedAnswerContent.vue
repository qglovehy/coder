<script setup lang="ts">
import { useMixedHost } from './host'
import { computed } from 'vue'
import type { MixedAnswer } from '../src/mixedAnswer'
import MixedAnswerImage from './MixedAnswerImage.vue'
import MixedAnswerImageGrid from './MixedAnswerImageGrid.vue'
import MixedAnswerTable from './MixedAnswerTable.vue'
import MixedAnswerLink from './MixedAnswerLink.vue'
import MixedAnswerQuote from './MixedAnswerQuote.vue'
import MixedAnswerCitations from './MixedAnswerCitations.vue'
import MixedAnswerCode from './MixedAnswerCode.vue'
import MixedAnswerTabs from './MixedAnswerTabs.vue'
import MixedAnswerMetric from './MixedAnswerMetric.vue'
import MixedAnswerMetrics from './MixedAnswerMetrics.vue'
import MixedAnswerDetail from './MixedAnswerDetail.vue'
import MixedAnswerSummary from './MixedAnswerSummary.vue'
import MixedAnswerChecklist from './MixedAnswerChecklist.vue'
import MixedAnswerComparison from './MixedAnswerComparison.vue'
import MixedAnswerToolSteps from './MixedAnswerToolSteps.vue'
import MixedAnswerProgressSteps from './MixedAnswerProgressSteps.vue'
import MixedAnswerReminder from './MixedAnswerReminder.vue'
import MixedAnswerStatus from './MixedAnswerStatus.vue'
import MixedAnswerCarousel from './MixedAnswerCarousel.vue'
import MixedAnswerWorkflow from './MixedAnswerWorkflow.vue'
import MixedAnswerTree from './MixedAnswerTree.vue'
import MixedAnswerProcess from './MixedAnswerProcess.vue'
import MixedAnswerResources from './MixedAnswerResources.vue'
import MixedAnswerAllocation from './MixedAnswerAllocation.vue'

const {
  MarkdownContent,
  MixedAnswerGraphic,
  AppList,
  AppNotice,
  AppProgress,
  CollapsePanel,
  mixedAnswerForDisplay,
} = useMixedHost()

defineOptions({ name: 'MixedAnswerContent' })

const props = defineProps<{
  answer: MixedAnswer
  loadImage?: (id: string) => Promise<string>
  tabPanel?: boolean
  documentLayout?: boolean
  documentImages?: Readonly<Record<string, { src: string; label: string }>>
  compact?: boolean
  documentPresentation?: (source: string) => MixedAnswer
  nestedList?: boolean
}>()
const emit = defineEmits<{
  link: [url: string]
  'read-webpage': [url: string]
}>()
const sections = computed(() =>
  mixedAnswerForDisplay(props.answer).sections.map(({ heading, blocks }) => {
    let next = 1

    return {
      heading,
      blocks: blocks.map((block) => {
        const start = block.type === 'steps' ? block.start ?? next : next

        if (block.type === 'steps') {
          next = start + block.items.length
        }

        return { block, start }
      }),
    }
  }),
)
</script>

<template>
  <view class="mixed-answer" :class="{ 'mixed-tab-answer': tabPanel }">
    <view v-if="answer.lead" class="mixed-block">
      <MarkdownContent
        :source="answer.lead"
        document-emphasis
        :reply-layout="!documentLayout"
        :document-lists="documentLayout"
        :images="documentImages"
        :preview-images="documentLayout"
        :hide-webpage-action="documentLayout"
        :compact="compact"
        remote-images
        @link="emit('link', $event)"
        @read-webpage="emit('read-webpage', $event)"
      />
    </view>
    <view
      v-for="(section, index) in sections"
      :key="index"
      class="mixed-section"
    >
      <view
        v-if="section.heading"
        class="mixed-title"
        role="heading"
        aria-level="3"
      >
        <text>{{ section.heading }}</text>
      </view>
      <view
        v-for="({ block, start }, position) in section.blocks"
        :key="position"
        class="mixed-block"
        :class="{ 'mixed-tab-metric': tabPanel && block.type === 'metric' }"
      >
        <MarkdownContent
          v-if="block.type === 'markdown'"
          :source="block.text"
          document-emphasis
          :reply-layout="!documentLayout"
          :document-lists="documentLayout"
          :images="documentImages"
          :preview-images="documentLayout"
          :hide-webpage-action="documentLayout"
          :compact="compact"
          remote-images
          @link="emit('link', $event)"
          @read-webpage="emit('read-webpage', $event)"
        />
        <AppList
          v-else-if="block.type === 'steps' || block.type === 'list'"
          :class="{ 'workspace-surface-control': !nestedList }"
          :items="block.items"
          :ordered="block.type === 'steps'"
          :start="start"
          :nested="nestedList"
        >
          <template #default="{ item }">
            <MixedAnswerContent
              v-if="documentPresentation"
              :answer="documentPresentation(item)"
              :document-presentation="documentPresentation"
              :document-images="documentImages"
              :load-image="loadImage"
              document-layout
              nested-list
              compact
              @link="emit('link', $event)"
            />
            <MarkdownContent
              v-else
              :source="item"
              compact
              document-emphasis
              hide-webpage-action
              :reply-layout="!documentLayout"
              :document-lists="documentLayout"
              :images="documentImages"
              :preview-images="documentLayout"
              @link="emit('link', $event)"
            />
          </template>
        </AppList>
        <MixedAnswerLink
          v-else-if="block.type === 'link'"
          :label="block.label"
          :url="block.url"
          @link="emit('link', $event)"
        />
        <MixedAnswerQuote
          v-else-if="block.type === 'quote'"
          :text="block.text"
          :attribution="block.attribution"
        />
        <MixedAnswerCode v-else-if="block.type === 'code'" :block="block" />
        <MixedAnswerTabs
          v-else-if="block.type === 'tabs'"
          :tabs="block.tabs"
          :title="block.title"
          :subtitle="block.subtitle"
          :badge="block.badge"
        >
          <template #default="{ blocks: tabBlocks }">
            <MixedAnswerContent
              v-if="tabBlocks"
              :answer="{
                version: 1,
                lead: null,
                sections: [{ heading: null, blocks: tabBlocks }],
              }"
              tab-panel
              :document-layout="documentLayout"
              :document-images="documentImages"
              :load-image="loadImage"
              :compact="compact"
              :document-presentation="documentPresentation"
              :nested-list="nestedList"
              @link="emit('link', $event)"
              @read-webpage="emit('read-webpage', $event)"
            />
          </template>
        </MixedAnswerTabs>
        <MixedAnswerWorkflow
          v-else-if="block.type === 'workflow'"
          :language="block.language"
          :groups="block.groups"
        />
        <MixedAnswerTree
          v-else-if="block.type === 'tree'"
          :items="block.items"
        />
        <MixedAnswerProcess
          v-else-if="block.type === 'process'"
          :variant="block.variant"
          :align="block.align"
          :items="block.items"
        />
        <MixedAnswerResources
          v-else-if="block.type === 'resources'"
          :items="block.items"
          @link="emit('link', $event)"
        />
        <MixedAnswerAllocation
          v-else-if="block.type === 'allocation'"
          :unit="block.unit"
          :items="block.items"
        />
        <MixedAnswerMetric
          v-else-if="block.type === 'metric'"
          :label="block.label"
          :value="block.value"
          :unit="block.unit"
        />
        <MixedAnswerMetrics
          v-else-if="block.type === 'metrics'"
          :items="block.items"
        />
        <MixedAnswerDetail
          v-else-if="block.type === 'detail'"
          :items="block.items"
        />
        <MixedAnswerSummary
          v-else-if="block.type === 'summary'"
          :items="block.items"
          @link="emit('link', $event)"
        />
        <MixedAnswerToolSteps
          v-else-if="block.type === 'toolSteps'"
          :items="block.items"
        />
        <MixedAnswerReminder
          v-else-if="block.type === 'reminder'"
          :time="block.time"
          :text="block.text"
        />
        <MixedAnswerChecklist
          v-else-if="block.type === 'checklist'"
          :items="block.items"
        />
        <MixedAnswerComparison
          v-else-if="block.type === 'comparison'"
          :headings="block.headings"
          :rows="block.rows"
        />
        <MixedAnswerStatus
          v-else-if="block.type === 'status'"
          :label="block.label"
          :tone="block.tone"
        />
        <AppNotice
          v-else-if="block.type === 'notice'"
          class="workspace-surface-control"
          :title="block.title"
          :tone="block.tone"
        >
          <text selectable>{{ block.text }}</text>
        </AppNotice>
        <AppProgress
          v-else-if="block.type === 'progress'"
          class="workspace-surface-control"
          :label="block.label"
          :value="block.value"
          :total="block.total"
          :unit="block.unit"
        />
        <MixedAnswerProgressSteps
          v-else-if="block.type === 'progressSteps'"
          :items="block.items"
        />
        <view v-else-if="block.type === 'accordion'" class="mixed-accordion">
          <CollapsePanel
            v-for="(item, itemIndex) in block.items"
            :key="itemIndex"
            :title="item.title"
            class="workspace-surface-control"
          >
            <text class="mixed-accordion-text" selectable>{{ item.text }}</text>
          </CollapsePanel>
        </view>
        <MixedAnswerTable
          v-else-if="block.type === 'table'"
          :headers="block.headers"
          :rows="block.rows"
        />
        <MixedAnswerImage
          v-else-if="block.type === 'image'"
          :asset-id="block.assetId"
          :alt="block.alt"
          :caption="block.caption"
          :load="loadImage"
        />
        <MixedAnswerCarousel
          v-else-if="block.type === 'carousel'"
          :slides="block.slides"
          :load="loadImage"
        />
        <MixedAnswerImageGrid
          v-else-if="block.type === 'imageGrid'"
          :images="block.images"
          :load="loadImage"
        />
        <view
          v-else-if="block.type === 'timeline'"
          class="mixed-timeline"
          role="list"
        >
          <view
            v-for="(event, number) in block.events"
            :key="number"
            class="mixed-event workspace-surface-control"
            role="listitem"
          >
            <text class="mixed-event-date">{{ event.date }}</text>
            <text selectable>{{ event.text }}</text>
          </view>
        </view>
        <MixedAnswerGraphic
          v-else-if="block.type === 'chart' || block.type === 'flowchart'"
          :block="block"
        />
        <MixedAnswerCitations :numbers="block.citations" />
      </view>
    </view>
  </view>
</template>

<style scoped>
.mixed-answer,
.mixed-section,
.mixed-block {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.mixed-answer {
  width: 100%;
  gap: 14px;
}

.mixed-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  font-weight: 650;
}

.mixed-tab-answer > .mixed-section {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.mixed-tab-answer > .mixed-section > :not(.mixed-tab-metric) {
  grid-column: 1 / -1;
}

.mixed-timeline {
  display: grid;
  gap: 9px;
  line-height: 1.6;
}

.mixed-event-date {
  color: var(--neutral-aa);
  font-variant-numeric: tabular-nums;
}

.mixed-event {
  display: grid;
  gap: 3px;
  border-inline-start: 2px solid var(--neutral-33);
  padding-inline-start: 10px;
}

.mixed-accordion {
  display: grid;
  gap: 6px;
}

.mixed-accordion-text {
  display: block;
  padding: 0 13px 11px;
  color: var(--neutral-dd);
  white-space: pre-wrap;
}
</style>
