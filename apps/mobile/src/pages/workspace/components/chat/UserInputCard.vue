<script setup lang="ts">
import { computed, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import type { RemoteInputRequest } from '@/types/protocol'

const props = defineProps<{
  request: RemoteInputRequest
  disabled: boolean
  sending: boolean
  optionActions?: boolean
}>()
const emit = defineEmits<{
  answer: [
    request: RemoteInputRequest,
    answers: Record<string, { answers: string[] }>,
  ]
  queue: [text: string, threadId: string]
}>()
const selected = ref<Record<string, string>>(Object.create(null))
const selectedMany = ref<Record<string, string[]>>(Object.create(null))
const custom = ref<Record<string, string>>(Object.create(null))
const collapsed = ref(false)
const complete = computed(() =>
  props.request.questions.every((question) =>
    question.multiSelect
      ? Boolean(selectedMany.value[question.id]?.length)
      : Boolean(
          (custom.value[question.id] || selected.value[question.id])?.trim(),
        ),
  ),
)

/** 单题单选点击后立即回答，多选和多题保留确认步骤。
 * @param id 所选问题的标识。
 * @param label CLI 定义的选项文本。
 */
function choose(id: string, label: string) {
  if (props.disabled || props.sending) {
    return
  }

  if (
    props.request.questions.find((question) => question.id === id)?.multiSelect
  ) {
    const values = selectedMany.value[id] || []

    selectedMany.value[id] = values.includes(label)
      ? values.filter((value) => value !== label)
      : [...values, label]
  } else {
    selected.value[id] = label
  }

  custom.value[id] = ''

  if (
    props.request.questions.length === 1 &&
    !props.request.questions[0].multiSelect
  ) {
    submit()
  }
}

/** Reuse the existing choice style for both single and multiple selection.
 * @param id Question identifier.
 * @param label Choice label provided by the CLI.
 */
function isSelected(id: string, label: string) {
  return props.request.questions.find((question) => question.id === id)
    ?.multiSelect
    ? (selectedMany.value[id] || []).includes(label)
    : selected.value[id] === label
}

/** 将文本选项加入当前会话的引导队列，保留主输入框内容。
 * @param label 用户点击的选项文本。
 */
function queueOption(label: string) {
  if (props.disabled || props.sending) {
    return
  }

  emit('queue', label, props.request.threadId)
}

/** 立即提交单题选项，运行中的任务由工作区执行引导。
 * @param id 选项所属的问题标识。
 * @param label 用户确认发送的选项文本。
 */
function sendOption(id: string, label: string) {
  if (props.disabled || props.sending || props.request.questions.length !== 1) {
    return
  }

  choose(id, label)
}

/** 更新卡片内自由回答，不占用会话输入框。
 * @param id 问题标识。
 * @param event 平台输入事件。
 */
function input(id: string, event: Event) {
  const value = event as unknown as {
    detail?: { value?: string }
    target?: { value?: string }
  }

  custom.value[id] = value.detail?.value ?? value.target?.value ?? ''

  selected.value[id] = ''
}

/** 提交所有真实选择的答案，不自动采用推荐选项。 */
function submit() {
  if (!complete.value || props.disabled || props.sending) {
    return
  }

  const answers: Record<string, { answers: string[] }> = Object.create(null)

  for (const question of props.request.questions) {
    answers[question.id] = {
      answers: question.multiSelect
        ? selectedMany.value[question.id] || []
        : [custom.value[question.id] || selected.value[question.id]],
    }
  }

  emit('answer', props.request, answers)
}

/** 明确跳过整组问题，返回空答案而非替用户采用默认选项。 */
function skip() {
  if (props.disabled || props.sending) {
    return
  }

  const answers: Record<string, { answers: string[] }> = Object.create(null)

  for (const question of props.request.questions) {
    answers[question.id] = { answers: [] }
  }

  emit('answer', props.request, answers)
}
</script>

<template>
  <view class="input-card workspace-surface workspace-card" aria-label="会话内回答问题">
    <view class="workspace-surface-layer" aria-hidden="true" />
    <view class="card-header">
      <text class="question-mark">?</text>

      <text class="card-caption"
        >问题{{
          request.questions.length > 1
            ? ' · ' + request.questions.length + ' 项'
            : ''
        }}</text
      >

      <button
        v-if="collapsed"
        hover-class="none"
        class="card-expand workspace-surface-control"
        @click="collapsed = false"
      >
        展开回答
      </button>

      <button
        v-else
        hover-class="none"
        class="card-close workspace-surface-control"
        aria-label="收起问题"
        @click="collapsed = true"
      >
        <AppIcon name="close" :size="12" />
      </button>
    </view>

    <view
      v-for="question in collapsed ? [] : request.questions"
      :key="question.id"
      class="input-question"
    >
      <text class="question-title"
        >{{ question.question
        }}{{ question.multiSelect ? '（可多选）' : '' }}</text
      >

      <view class="question-options">
        <view
          v-for="(option, index) in question.options || []"
          :key="option.label"
          class="option-row"
        >
          <button
            hover-class="none"
            class="question-option workspace-surface-control"
            :class="{
              'workspace-selection-surface': isSelected(question.id, option.label),
            }"
            :aria-pressed="isSelected(question.id, option.label)"
            :disabled="disabled || sending"
            @click="choose(question.id, option.label)"
          >
            <text class="option-number">{{ index + 1 }}</text>

            <view class="option-content">
              <text class="option-label">{{ option.label }}</text>

              <text v-if="option.description" class="option-description">{{
                option.description
              }}</text>
            </view>

            <AppIcon
              v-if="isSelected(question.id, option.label)"
              name="check"
              :size="16"
              class="option-selected"
            />

            <text v-else class="option-arrow">→</text>
          </button>

          <view
            v-if="
              optionActions &&
              request.questions.length === 1 &&
              !question.multiSelect
            "
            class="option-actions"
          >
            <button
              hover-class="none"
              class="option-action workspace-surface-control"
              :aria-label="'加入引导队列：' + option.label"
              data-tooltip="加入引导队列"
              :disabled="disabled || sending"
              @click.stop="queueOption(option.label)"
            >
              <AppIcon name="queued" :size="18" />
            </button>

            <button
              hover-class="none"
              class="option-action workspace-surface-control"
              :aria-label="'立即发送：' + option.label"
              data-tooltip="立即发送；任务运行中直接引导"
              :disabled="disabled || sending"
              @click.stop="sendOption(question.id, option.label)"
            >
              <AppIcon name="steer" :size="18" />
            </button>
          </view>
        </view>
      </view>

      <view class="question-reply">
        <AppIcon v-if="!question.multiSelect" name="edit" :size="15" />

        <input
          v-if="!question.multiSelect"
          class="question-input"
          :value="custom[question.id] || ''"
          :password="question.isSecret === true"
          :type="question.isSecret ? 'password' : 'text'"
          :disabled="disabled || sending"
          :maxlength="10000"
          placeholder="或自行撰写回复"
          @input="input(question.id, $event)"
        />

        <view v-if="request.questions.length === 1" class="card-actions">
          <button
            hover-class="none"
            class="skip-button workspace-surface-control"
            :disabled="disabled || sending"
            @click="skip"
          >
            跳过
          </button>

          <button
            hover-class="none"
            class="answer-button primary-button"
            :disabled="!complete || disabled || sending"
            @click="submit"
          >
            {{ sending ? '发送中' : '发送' }}
          </button>
        </view>
      </view>
    </view>

    <view
      v-if="!collapsed && request.questions.length > 1"
      class="card-actions multiple-actions"
    >
      <button
        hover-class="none"
        class="skip-button workspace-surface-control"
        :disabled="disabled || sending"
        @click="skip"
      >
        跳过
      </button>

      <button
        hover-class="none"
        class="answer-button primary-button"
        :disabled="!complete || disabled || sending"
        @click="submit"
      >
        {{ sending ? '发送中' : '发送' }}
      </button>
    </view>

    <text v-if="disabled" class="answer-hint"
      >当前暂不能提交，待压缩完成或连接恢复后再回答</text
    >
  </view>
</template>

<style scoped lang="scss">
.input-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--neutral-62);
  border-radius: var(--radius-20);
  background: var(--surface-queue);
  color: var(--neutral-ee);
}
.input-question,
.question-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.question-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.question-option {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 6px 8px;
  border-radius: var(--radius-10);
  text-align: left;
  white-space: normal;
  color: var(--neutral-ee);
  line-height: 1.5;
}
.option-row,
.option-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.option-actions {
  flex-shrink: 0;
}
.option-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: var(--radius-10);
  color: var(--neutral-bb);
}
.option-selected {
  flex-shrink: 0;
  color: var(--neutral-ee);
}
.option-label {
  font-size: 13px;
}
.option-description,
.answer-hint {
  font-size: 13px;
  color: var(--neutral-aa);
}
.question-input {
  flex: 1;
  min-width: 0;
  min-height: 32px;
  color: var(--neutral-ee);
  font-size: 13px;
}
.question-input,
.question-input :deep(.uni-input-input) {
  background: transparent;
  border: 0;
}
.answer-button.primary-button {
  padding: 5px 10px;
  border-radius: var(--radius-18);
  font-size: 13px;
}
:global(.omni-effects) .answer-button.primary-button:not([disabled]):hover {
  background-color: var(--liquid-glass-fill);
}
.input-card button:is(:disabled, [disabled]) {
  opacity: 0.4;
}
.card-header,
.question-reply,
.card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.card-header {
  min-height: 20px;
  color: var(--neutral-bb);
  font-size: 13px;
}
.card-caption {
  flex: 1;
}
.question-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  border: 1px solid currentColor;
  border-radius: var(--radius-circle);
  font-size: 9px;
}
.card-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
}
.card-expand {
  padding: 4px 8px;
  color: var(--neutral-bb);
  font-size: 13px;
}
.option-number {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border: 1px solid var(--neutral-62);
  border-radius: var(--radius-5);
  background: var(--hover-08);
  font-size: 12px;
  color: var(--neutral-bb);
}
.option-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  gap: 3px;
  overflow-wrap: anywhere;
}
.option-arrow {
  font-size: 17px;
  color: var(--neutral-aa);
}
.question-reply {
  padding-left: 8px;
  margin-top: 4px;
  color: var(--neutral-aa);
}
.card-actions {
  flex-shrink: 0;
}
.multiple-actions {
  justify-content: flex-end;
}
.skip-button {
  padding: 4px 9px;
  border: 1px solid var(--neutral-62);
  border-radius: var(--radius-18);
  color: var(--neutral-ee);
  font-size: 13px;
}
</style>
