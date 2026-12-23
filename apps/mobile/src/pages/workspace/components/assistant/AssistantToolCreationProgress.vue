<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import MessageContent from '../chat/MessageContent.vue'
import { validateMixedAnswer } from '@coder/mixed-answer/source'
import type { AssistantToolCreation } from '@coder/protocol/assistant'

const props = defineProps<{
  items: AssistantToolCreation[]
  canOpen: boolean
  hideCompletedOutput: boolean
  original: boolean
}>()

const displays = computed(() =>
  props.items.map(
    ({ execution }) =>
      execution?.toolPresentation &&
      validateMixedAnswer(execution.toolPresentation, new Set()),
  ),
)

defineEmits<{ openTool: [id: string]; changeModel: [] }>()

const action = computed(() =>
  props.items[0]?.operation === 'update' ? '修改' : '创建',
)
const labels = computed<Record<AssistantToolCreation['status'], string>>(
  () => ({
    waiting: '等待' + action.value,
    creating: action.value + '中',
    created: action.value + '完成',
    existing: '已有工具',
    failed: action.value + '失败',
    interrupted: action.value + '中断',
  }),
)
const executionLabels = {
  running: '正在运行',
  completed: '运行结果',
  failed: '运行失败',
  interrupted: '运行中断',
}
const ready = computed(() => props.items.filter(({ tool }) => tool).length)
const pending = computed(() =>
  props.items.some(
    ({ status }) => status === 'creating' || status === 'waiting',
  ),
)
const title = computed(() => {
  if (pending.value) {
    return '正在' + action.value + '工具'
  }

  if (props.items.length === 1) {
    return labels.value[props.items[0].status]
  }

  return ready.value === props.items.length ? '创建工具完成' : '工具创建结果'
})
</script>

<template>
  <view class="tool-creation" :aria-label="'工具' + action + '进度'">
    <view class="tool-creation-heading" role="status" aria-live="polite">
      <AppIcon name="plugin" :size="16" />
      <text>{{ title }}</text>
      <text v-if="items.length > 1" class="tool-creation-count"
        >{{ ready }}/{{ items.length }} 可用</text
      >
    </view>
    <view v-for="(item, i) in items" :key="i" class="tool-creation-item">
      <view class="tool-creation-row">
        <view class="tool-creation-main">
          <view class="tool-creation-name">
            <view
              v-if="item.status === 'creating'"
              class="thinking-dot"
              aria-hidden="true"
            />
            <text>{{ item.name }}</text>
            <text v-if="item.tool" class="tool-creation-version"
              >v{{ item.tool.version }}</text
            >
          </view>
          <text v-if="item.error || item.tool" class="tool-creation-detail">{{
            item.error || item.tool?.description
          }}</text>
        </view>
        <view class="tool-creation-actions">
          <text
            v-if="items.length > 1"
            :class="['tool-creation-state', item.status]"
            >{{ labels[item.status] }}</text
          >
          <button
            v-if="item.tool"
            class="tool-creation-open"
            :disabled="!canOpen"
            @click="$emit('openTool', item.tool.pluginId)"
          >
            打开工具
          </button>
          <button
            v-else-if="
              item.status === 'failed' &&
              (item.errorCode === 'model-output-limit' ||
                item.error?.startsWith('模型达到输出长度上限'))
            "
            class="tool-creation-open"
            @click="$emit('changeModel')"
          >
            更换模型
          </button>
        </view>
      </view>
      <view
        v-if="
          item.execution &&
          (item.execution.toolPresentation ||
            !hideCompletedOutput ||
            item.execution.status !== 'completed')
        "
        class="tool-execution"
      >
        <view class="tool-execution-heading" role="status" aria-live="polite">
          <view
            v-if="item.execution.status === 'running'"
            class="thinking-dot"
            aria-hidden="true"
          />
          <text>{{ executionLabels[item.execution.status] }}</text>
        </view>
        <MessageContent
          v-if="!original && displays[i] && item.execution.text"
          :item="{
            id: item.tool?.pluginId || String(i),
            type: 'agentMessage',
            text: item.execution.text,
          }"
          project-id=""
          :expanded="false"
          :presentation="displays[i]"
        />
        <text
          v-else-if="item.execution.text"
          class="tool-execution-output"
          selectable
          >{{ item.execution.text }}</text
        >
      </view>
    </view>
  </view>
</template>

<style scoped>
.tool-creation {
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-10);
  background: var(--surface-panel);
  color: var(--neutral-dd);
  font-size: 13px;
  overflow: hidden;
}
.tool-creation-heading,
.tool-creation-row,
.tool-creation-name,
.tool-creation-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tool-creation-heading,
.tool-creation-row {
  padding: 9px 12px;
}
.tool-creation-heading {
  font-weight: 600;
}
.tool-creation-row {
  justify-content: space-between;
  flex-wrap: wrap;
}
.tool-creation-item {
  border-top: 1px solid var(--neutral-33);
}
.tool-creation-main {
  flex: 1 1 145px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.tool-creation-name {
  flex-wrap: wrap;
}
.tool-creation-detail {
  display: block;
  margin-top: 2px;
}
.tool-creation-count,
.tool-creation-detail,
.tool-creation-version,
.tool-creation-state {
  font-size: 12px;
  color: var(--neutral-77);
}
.tool-creation-count {
  margin-left: auto;
  font-weight: 400;
}
.tool-creation-state.created,
.tool-creation-state.existing {
  color: var(--toast-success-text);
}
.tool-creation-state.creating,
.tool-creation-open {
  color: var(--control-accent);
}
.tool-creation-state.failed {
  color: var(--text-error);
}
.tool-creation-actions {
  margin-left: auto;
}
.tool-creation-open {
  min-height: 30px;
  padding: 0 8px;
  background: transparent;
  font-size: 12px;
}
.tool-creation-open::after {
  border: 0;
}
.tool-execution {
  padding: 0 12px 12px;
}
.tool-execution-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--neutral-aa);
}
.tool-execution-output {
  display: block;
  margin-top: 4px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
