<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatLocalDateTime } from '@/services/timeFormat'
import AppIcon from '@/components/AppIcon.vue'
import { usePreferencesStore } from '@/store/preferences'
import MixedMessageActions from '../chat/MixedMessageActions.vue'
import MessageContent from '../chat/MessageContent.vue'
import AssistantToolCreationProgress from './AssistantToolCreationProgress.vue'
import type { AssistantTurn } from '@coder/protocol/assistant'
import {
  conversationAnswer,
  conversationTaskReceipt,
  mixedBlockMarkdown,
  mixedAnswerReferences,
  validateMixedAnswer,
  mixedAnswerVersion,
  type MixedAnswerSection,
  type MixedAnswerBlock,
} from '@coder/mixed-answer/source'

const props = defineProps<{ turn: AssistantTurn; canOpenTool?: boolean }>()

defineEmits<{ openTool: [id: string]; changeModel: [] }>()
const preferences = usePreferencesStore()
const original = ref(false)
const callLabels = {
  running: '正在调用',
  formatting: '正在整理结果',
  completed: '已调用',
  failed: '调用失败',
  interrupted: '已中断',
}
const call = computed(() => {
  const { toolCall, tool, toolRead, toolCreations } = props.turn

  if (toolCreations?.length && toolCall?.status === 'completed') {
    return undefined
  }

  if (toolCall) {
    return toolCall
  }
  const name = tool?.name || toolRead?.name

  return name ? { name, status: 'completed' as const } : undefined
})
// 操作按钮只接受代理保存的提议，不从模型的排版数据中派生操作。
const activity = computed<MixedAnswerBlock | undefined>(() => {
  const { steps, proposal, error } = props.turn

  if (steps?.length) {
    return {
      type: 'toolSteps',
      citations: [],
      items: steps.map((step) => ({
        label:
          step.label +
          ' (' +
          step.id +
          ')' +
          (step.from.length ? ' ← ' + step.from.join('、') : ''),
        state:
          error && ['waiting', 'running'].includes(step.status)
            ? 'paused'
            : step.status,
        detail: [
          step.pluginId || step.op,
          step.version,
          step.created ? '已创建' : '',
          step.recovered ? '已恢复' : '',
          step.attempts > 1 ? '第 ' + step.attempts + ' 次' : '',
          step.error,
        ]
          .filter(Boolean)
          .join(' · '),
      })),
    }
  }

  if (proposal) {
    return {
      type: 'reminder',
      citations: [],
      time: formatLocalDateTime(proposal.at, true),
      text: proposal.text,
    }
  }

  return undefined
})
const receipt = computed(() => {
  const feature = props.turn.feature

  return feature?.task && feature.detail
    ? feature.status === 'completed'
      ? conversationTaskReceipt(feature.detail)
      : conversationAnswer(feature.detail)
    : undefined
})
const reply = computed(() =>
  props.turn.feature?.task &&
  props.turn.feature.status === 'completed' &&
  props.turn.reply
    ? conversationTaskReceipt(props.turn.reply, props.turn.presentation)
    : { text: props.turn.reply, presentation: props.turn.presentation },
)
const item = computed(() => ({
  id: props.turn.id,
  type: 'agentMessage',
  text: activity.value
    ? mixedBlockMarkdown(activity.value)
    : [reply.value.text, receipt.value?.text].filter(Boolean).join('\n\n'),
}))
const presentation = computed(() => {
  if (props.turn.toolPresentation) {
    return validateMixedAnswer(props.turn.toolPresentation, new Set())
  }

  if (!preferences.mixedAnswerEnabled) {
    return undefined
  }
  let value = activity.value
    ? {
        version: mixedAnswerVersion,
        lead: null,
        sections: [{ heading: null, blocks: [activity.value] }],
      }
    : reply.value.presentation
  const receiptPresentation = receipt.value?.presentation

  if (receiptPresentation || (receipt.value?.text && value)) {
    const markdown = (text?: string): MixedAnswerSection[] =>
      text
        ? [
            {
              heading: null,
              blocks: [{ type: 'markdown', text, citations: [] }],
            },
          ]
        : []

    value = {
      version: mixedAnswerVersion,
      lead: value?.lead ?? null,
      sections: [
        ...(value?.sections ?? markdown(reply.value.text)),
        ...(receiptPresentation?.sections ?? markdown(receipt.value?.text)),
      ],
    }
  }

  if (value) {
    return validateMixedAnswer(
      value,
      new Set(mixedAnswerReferences(item.value.text, () => true).numbers),
    )
  }

  return undefined
})
const toolOutput = computed(
  () =>
    !!(
      props.turn.toolCreations ||
      props.turn.toolRead ||
      props.turn.toolPresentation
    ),
)
const showMixed = computed(() => !!presentation.value && !original.value)
</script>
<template>
  <view class="answer">
    <view v-if="call" class="tool-call" role="status" aria-live="polite">
      <view
        v-if="call.status === 'running' || call.status === 'formatting'"
        class="thinking-dot"
        aria-hidden="true"
      />
      <AppIcon v-else name="plugin" :size="15" />
      <text>{{ callLabels[call.status] }}</text>
      <text class="tool-call-name" selectable>{{ call.name }}</text>
    </view>
    <AssistantToolCreationProgress
      v-if="turn.toolCreations?.length"
      :items="turn.toolCreations"
      :original="original"
      :hide-completed-output="showMixed"
      :can-open="!!canOpenTool"
      @open-tool="$emit('openTool', $event)"
      @change-model="$emit('changeModel')"
    />
    <text v-if="turn.toolRead && !showMixed" class="literal" selectable>{{
      original ? turn.toolRead.text : turn.reply
    }}</text>
    <view
      v-if="item.text && (!toolOutput || showMixed)"
      :class="{ 'running-reply': turn.feature?.status === 'running' }"
      :role="turn.feature?.status === 'running' ? 'status' : undefined"
    >
      <MessageContent
        :class="{ 'tool-answer': turn.toolCreations?.length }"
        :item="item"
        :project-id="turn.feature?.task?.projectId || ''"
        :expanded="false"
        :presentation="original ? undefined : presentation"
        :remote-images="preferences.mixedAnswerEnabled && !original"
      />
      <view
        v-if="turn.feature?.status === 'running'"
        class="loading-orbit loading-orbit--inline"
        aria-hidden="true"
      />
    </view>
    <view
      v-if="!turn.reply && !turn.error && !turn.toolCreations && !call"
      class="pending"
      role="status"
      aria-live="polite"
    >
      <view class="thinking-dot" aria-hidden="true" />
      <text>{{
        turn.programTask?.kind === 'richText.images'
          ? '小R 正在处理生图任务'
          : turn.steps
            ? '正在执行'
            : '正在思考'
      }}</text>
    </view>
    <text
      v-else-if="
        turn.error ||
        activity ||
        (!item.text && !turn.toolCreations && !turn.toolRead && !call)
      "
      class="literal"
      selectable
      >{{ turn.toolCreations ? turn.error : turn.reply || turn.error }}</text
    >
    <MixedMessageActions
      v-if="
        presentation ||
        turn.toolCreations?.some((item) => item.execution?.toolPresentation)
      "
      :item="
        activity && turn.reply
          ? { ...item, text: item.text + '\n\n' + turn.reply }
          : item
      "
      project-id=""
      :thread-id="turn.session"
      :original="original"
      @toggle="original = !original"
    />
  </view>
</template>
<style scoped>
.answer {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.running-reply {
  display: flex;
  align-items: flex-start;
  gap: 7px;
}
.running-reply .loading-orbit--inline {
  margin-top: 7px;
}
.tool-call {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 0 10px;
  color: var(--neutral-aa);
  font-size: 12px;
  line-height: 20px;
}
.tool-call-name {
  min-width: 0;
  color: var(--neutral-dd);
  overflow-wrap: anywhere;
}
.tool-answer {
  margin-top: 12px;
}
.literal {
  display: block;
  margin-top: 10px;
  white-space: pre-wrap;
}
.pending {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-left: 5px;
  margin-top: 10px;
  font-size: 12px;
  line-height: 20px;
  color: var(--neutral-77);
}
</style>
