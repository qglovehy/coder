<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import AppIcon from '@/components/AppIcon.vue'
import { localizeUsageLimitError } from '@/services/usageLimitError'

const props = defineProps<{
  entries: {
    id: string
    kind?: 'compact'
    text: string
    attachments: { name: string }[]
    status: 'pending' | 'sending' | 'error'
    error: string
    remote?: boolean
    movingToNewThread?: boolean
    executionTarget?: string
  }[]
  busy: boolean
  disabled: boolean
  sending: boolean
  steeringAll?: boolean
  canSteer: boolean
  canSendInNewThread?: boolean
  newThreadSending?: ReadonlySet<string>
  remote?: boolean
}>()
const emit = defineEmits<{
  send: [id: string]
  remove: [id: string]
  edit: [id: string]
  move: [id: string, targetId: string]
  sendInNewThread: [id: string]
}>()

/** 判断是否允许上移，不跨过正在发送或尚未同步的内容。
 * @param index 当前列表位置。
 */
function canMoveUp(index: number) {
  const entry = props.entries[index]
  const previous = props.entries[index - 1]

  return Boolean(
    !props.disabled &&
    !props.sending &&
    previous &&
    entry.status !== 'sending' &&
    previous.status !== 'sending' &&
    isRemote(entry) === isRemote(previous),
  )
}

/** 将当前引导与上一条交换，保持原有附件和发送方式。
 * @param index 点击时的列表位置。
 */
function moveUp(index: number) {
  if (canMoveUp(index)) {
    emit('move', props.entries[index].id, props.entries[index - 1].id)
  }
}

/** 判断合并队列条目的归属，兼容单独使用时传入的整体归属。
 * @param entry 当前待发送条目。
 */
function isRemote(entry: { remote?: boolean }) {
  return entry.remote ?? props.remote ?? false
}

/** 将多行引导转换为单行预览，不修改实际发送的原文。
 * @param entry 引导文字及附件名称。
 */
function queuePreview(entry: {
  text: string
  attachments: { name: string }[]
}) {
  return (entry.text || entry.attachments.map((file) => file.name).join('、'))
    .replace(new RegExp('\\s+', 'g'), ' ')
    .trim()
}
</script>

<template>
  <view
    v-if="entries.length"
    class="prompt-queue workspace-surface"
    aria-label="待发送内容"
    :style="{
      '--queue-count': entries.length,
      '--queue-extra':
        entries.filter(
          (entry) =>
            newThreadSending?.has(entry.id) ||
            (entry.error && !entry.movingToNewThread),
        ).length *
          24 +
        'px',
    }"
  >
    <view class="workspace-surface-layer" aria-hidden="true" />
    <AppScrollView scroll-y class="queue-scroll">
      <view
        v-for="(entry, index) in entries"
        :key="entry.id"
        class="queue-entry"
      >
        <view class="queue-row">
          <button
            hover-class="none"
            class="queue-icon queue-up"
            aria-label="上移待发送内容"
            data-tooltip="上移"
            :disabled="!canMoveUp(index)"
            @click.stop="moveUp(index)"
          >
            <AppIcon name="arrow-up" :size="14" />
          </button>

          <button
            v-if="canSendInNewThread && entry.kind !== 'compact'"
            hover-class="none"
            class="queue-icon queue-new-thread"
            :aria-label="
              entry.movingToNewThread ? '重试发送到新会话' : '在新会话发送'
            "
            :data-tooltip="
              entry.movingToNewThread ? '重试发送到新会话' : '在新会话发送'
            "
            :disabled="
              disabled ||
              sending ||
              entry.status === 'sending' ||
              Boolean(entry.executionTarget) ||
              newThreadSending?.has(entry.id) === true
            "
            @click.stop="emit('sendInNewThread', entry.id)"
          >
            <AppIcon name="chat-plus" :size="16" />
          </button>

          <view class="queue-text" :data-tooltip="entry.text">{{
            queuePreview(entry)
          }}</view>

          <text v-if="entry.attachments.length" class="file-count"
            >{{ entry.attachments.length }} 附件</text
          >

          <view class="queue-actions">
            <text
              v-if="entry.kind === 'compact' && entry.status === 'sending'"
              class="queue-send"
            >
              压缩中
            </text>

            <button
              v-if="
                entry.kind === 'compact'
                  ? entry.status === 'error'
                  : !entry.movingToNewThread &&
                    (!isRemote(entry) || busy || entry.status === 'error')
              "
              hover-class="none"
              class="queue-send"
              :disabled="
                disabled ||
                sending ||
                entry.status === 'sending' ||
                newThreadSending?.has(entry.id) === true ||
                (busy && (entry.kind === 'compact' || !canSteer))
              "
              :aria-label="
                entry.kind === 'compact'
                  ? '继续压缩上下文'
                  : busy
                    ? '立即引导当前任务'
                    : '立即发送'
              "
              @click.stop="emit('send', entry.id)"
            >
              <AppIcon
                v-if="entry.kind !== 'compact'"
                name="steer"
                :size="16"
              />

              <text>{{
                entry.kind === 'compact'
                  ? '继续'
                  : entry.status === 'sending'
                    ? '发送中'
                    : busy
                      ? '引导'
                      : isRemote(entry)
                        ? '继续'
                        : '发送'
              }}</text>
            </button>

            <button
              hover-class="none"
              class="queue-icon"
              :disabled="
                entry.status === 'sending' ||
                steeringAll ||
                Boolean(entry.executionTarget) ||
                newThreadSending?.has(entry.id) === true ||
                (isRemote(entry) && (disabled || sending))
              "
              aria-label="删除待发送内容"
              @click.stop="emit('remove', entry.id)"
            >
              <AppIcon name="trash" :size="15" />
            </button>

            <button
              v-if="entry.kind !== 'compact'"
              hover-class="none"
              class="queue-icon"
              :disabled="
                disabled ||
                sending ||
                entry.status === 'sending' ||
                Boolean(entry.executionTarget) ||
                newThreadSending?.has(entry.id) === true ||
                entry.movingToNewThread === true
              "
              :aria-label="
                isRemote(entry)
                  ? '编辑待发送文字（保留附件）'
                  : '在输入框重新编辑文字和附件'
              "
              @click.stop="emit('edit', entry.id)"
            >
              <AppIcon name="edit" :size="16" />
            </button>
          </view>
        </view>

        <text
          v-if="newThreadSending?.has(entry.id)"
          class="queue-status"
          role="status"
          >正在发送...</text
        >
        <text
          v-else-if="entry.error && !entry.movingToNewThread"
          class="queue-error"
          role="alert"
          >{{ localizeUsageLimitError(entry.error) }}</text
        >
      </view>
    </AppScrollView>
  </view>
</template>

<style scoped lang="scss">
.prompt-queue {
  --queue-row-height: 32px;
  --queue-inline-end: 8px;
  min-width: 0;
  overflow: hidden;
  margin: 0 var(--composer-queue-inset) -24px;
  padding: 2px 0 23px;
  border: 1px solid var(--neutral-62);
  border-radius: var(--radius-17) var(--radius-17) var(--radius-none)
    var(--radius-none);
  background: var(--surface-queue);
}
.queue-scroll {
  width: 100%;
  height: min(
    25vh,
    190px,
    calc(var(--queue-row-height) * var(--queue-count) + var(--queue-extra))
  );
  overflow-y: auto;
}
.queue-entry {
  min-width: 0;
  padding-inline: 8px var(--queue-inline-end);
}
.queue-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  min-height: 32px;
}
.queue-text {
  display: block;
  flex: 1 1 0%;
  width: 0;
  min-width: 0;
  line-height: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--neutral-ee);
}
.file-count {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--neutral-aa);
}
.queue-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 2px;
}
.queue-send,
.queue-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 28px;
  padding: 4px 6px;
  box-sizing: border-box;
  border-radius: var(--radius-6);
  color: var(--neutral-bf);
  font-size: 12px;
}
.queue-icon {
  width: 28px;
  height: 28px;
  padding: 6px;
}
.queue-up[disabled],
.queue-new-thread:disabled,
.queue-actions button:disabled {
  opacity: 0.4;
}
.queue-new-thread:hover:not(:disabled),
.queue-actions button:hover {
  background: var(--hover-08);
}
.queue-status,
.queue-error {
  display: block;
  padding: 2px 22px 8px;
  font-size: 11px;
  line-height: 14px;
  overflow-wrap: anywhere;
}
.queue-status {
  color: var(--neutral-aa);
}
.queue-error {
  color: var(--text-error);
}
@media (max-width: 699px) {
  .prompt-queue {
    --queue-inline-end: 6px;
  }
  .queue-row {
    gap: 5px;
  }
  .file-count {
    display: none;
  }
}
</style>
