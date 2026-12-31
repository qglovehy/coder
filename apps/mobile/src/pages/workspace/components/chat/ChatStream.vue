<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  RemoteConversation,
  RemoteTurn,
  RemoteInputRequest,
  RemoteItem,
  RemoteExecution,
} from '@/types/protocol'
import UserInputCard from './UserInputCard.vue'
import { messageQuestionGroup } from '@/services/messageChoices'
import { localizeUsageLimitError } from '@/services/usageLimitError'
import { turnStatusLabel } from '@/store/turn'
import MessageContent from './MessageContent.vue'
import MixedMessageActions from './MixedMessageActions.vue'
import MessageCopyButton from './MessageCopyButton.vue'
import AppIcon from '@/components/AppIcon.vue'
import MessageNavigator from './MessageNavigator.vue'
import ChatScroll from './ChatScroll.vue'
import { chatConversationRows, type ChatItemRow } from '@/services/chatRows'
import ActivityGroup from './ActivityGroup.vue'
import TurnDuration from './TurnDuration.vue'
import ExecutionSource from './ExecutionSource.vue'
import FileChangesSummary from './FileChangesSummary.vue'
import { turnFileChanges } from '@/services/fileChanges'
import { messageNavigationIndex } from '@/services/messageNavigation'
import {
  cliConnectionIcon,
  cliLabel,
  type CliProvider,
} from '@/services/cliProfiles'
import { CONVERSATION_HISTORY_LIMIT } from '@coder/protocol/thread'
import type { ApiConnection } from '@coder/protocol/apiConnections'
import type { KnowledgeCitation } from '@coder/protocol/personalKnowledge'
import type { KnowledgeRetrievalActivity } from '@coder/protocol/knowledgeEmbedding'
import KnowledgeCitationList from '@/components/KnowledgeCitationList.vue'
import { knowledgeActivityLabel } from '../knowledge/knowledgeActivityLabel'
import { transport } from '@/services/transport'
import { useTurnKnowledge } from '@/composables/useTurnKnowledge'
import TurnKnowledgeButton from './TurnKnowledgeButton.vue'
import {
  mixedAnswerReferences,
  validateMixedAnswer,
} from '@coder/protocol/mixedAnswer'
import {
  conversationAnswer,
  conversationMixedFence,
} from '@coder/protocol/conversationMixedAnswer'

const props = defineProps<{
  provider?: CliProvider
  thread: RemoteConversation | null
  busy: boolean
  compacting?: boolean
  automaticallyCompacting?: boolean
  opening: boolean
  diff: string
  revision: number
  questions?: RemoteInputRequest[]
  questionBusy?: string
  interactionDisabled?: boolean
  knowledgeDisabled?: boolean
  knowledgeOwner?: number
  knowledgeEnabled?: boolean
  knowledgeRetrieval?: KnowledgeRetrievalActivity
  runtimeError?: string
  olderTurns?: RemoteTurn[]
  hasOlderHistory?: boolean
  historyReduced?: boolean
  loadingOlder?: boolean
  loadOlderHistory?: () => Promise<boolean | undefined>
  mixedAnswerEnabled?: boolean
  singleScreen?: boolean
  liquidGlass?: boolean
  connections?: readonly Pick<ApiConnection, 'id' | 'name' | 'type' | 'kind'>[]
}>()
const emit = defineEmits<{
  answer: [
    request: RemoteInputRequest,
    answers: Record<string, { answers: string[] }>,
  ]
  choose: [text: string, threadId: string]
  queueChoice: [text: string, threadId: string]
  openCitation: [citation: KnowledgeCitation]
}>()
const following = ref(false)

/** Build the visible Q&A exactly as it was stored by earlier versions.
 * @param thread Conversation supplying the fallback title and date.
 * @param turn Completed turn being checked or captured.
 */
function turnMaterial(thread: RemoteConversation, turn: RemoteTurn) {
  const messages = turn.items.filter(
    ({ type, text }) =>
      (type === 'userMessage' || type === 'agentMessage') && text.trim(),
  )
  const text = messages
    .map(
      (item) =>
        (item.type === 'userMessage' ? '提问' : '回答') +
        '\n\n' +
        item.text.trim(),
    )
    .join('\n\n')

  const question = messages.find(({ type }) => type === 'userMessage')?.text
  const title = (question?.trim() || thread.name.trim() || '会话内容')
    .replace(new RegExp('\\s+', 'g'), ' ')
    .slice(0, 160)
  const time = new Date(turn.completedAt ?? turn.startedAt ?? thread.updatedAt)
  const date = new Date(time.getTime() - time.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10)

  return { title, date, text }
}

/** 使用本轮接入的图标，接入配置缺失时按历史模型名回退。
 * @param execution 该轮持久化的模型及执行来源。
 */
function executionIcon(execution: RemoteExecution) {
  return cliConnectionIcon(execution.provider, props.connections, () => {
    const family = execution.model
      ?.toLowerCase()
      .match(
        new RegExp('(?:^|\\/)(deepseek|gpt|codex|o1|o3|o4)(?=[-_.:/]|$)'),
      )?.[1]

    if (family === 'deepseek') {
      return 'deepseek'
    }

    return family ? 'codex' : 'terminal'
  })
}

const list = ref<{
  scrollToKey: (key: string) => void
  scrollToBottom: () => void
  pauseFollowing: () => void
  scheduleMeasurement: () => void
} | null>(null)
const expandedItems = ref(new Set<string>())
const turns = computed(() => {
  const latest = props.thread?.archived
    ? props.thread.turns
    : props.thread?.turns.slice(-CONVERSATION_HISTORY_LIMIT) || []
  const ids = new Set(latest.map((turn) => turn.id))

  return [
    ...(props.olderTurns || []).filter((turn) => !ids.has(turn.id)),
    ...latest,
  ]
})

/** 前插历史后保留已读消息的位置。 */
async function loadPreviousPage() {
  const id = props.thread?.id
  const anchor = anchorKey.value || rows.value[0]?.key

  if ((await props.loadOlderHistory?.()) && id === props.thread?.id && anchor) {
    list.value?.scrollToKey(anchor)
  }
}

const {
  saved: savedKnowledge,
  saving: savingKnowledge,
  reading: readingKnowledge,
  toggle: toggleTurnKnowledge,
} = useTurnKnowledge({
  threadId: () => props.thread?.id,
  owner: () => props.knowledgeOwner,
  disabled: () => Boolean(props.knowledgeDisabled),
  turns: () => turns.value.filter(({ status }) => status === 'completed'),
  legacyMaterial: (turn) => turnMaterial(props.thread!, turn),
  write: (turn, threadId, saved) =>
    transport.request<{ saved: boolean }>('knowledge.setChatTurn', {
      threadId,
      turnId: turn.id,
      saved,
      ...turnMaterial(props.thread!, turn),
    }),
})

const count = computed(() => turns.value.length)
const compactingTurnId = computed(() => {
  if (!props.compacting) {
    return ''
  }

  // 压缩请求可能先于新任务到达；此时在当前会话末尾立即显示进度。
  const active = turns.value
    .slice()
    .reverse()
    .find((turn) => ['starting', 'inProgress'].includes(turn.status))

  return active?.id || turns.value[turns.value.length - 1]?.id || ''
})
const mixedAssets = computed(
  () =>
    new Map(
      turns.value.map((turn) => [
        turn.id,
        turn.items.flatMap(({ attachments }) => attachments ?? []),
      ]),
    ),
)
const mixedReplies = computed(() => {
  const replies = new Map<string, ReturnType<typeof conversationAnswer>>()

  for (const turn of turns.value) {
    if (['starting', 'inProgress', 'running'].includes(turn.status)) {
      continue
    }

    const provider =
      turn.execution?.provider ??
      props.thread?.sourceProvider ??
      props.thread?.execution?.provider
    const allowUnmarkedJson =
      props.mixedAnswerEnabled === true &&
      turn.status === 'completed' &&
      props.connections?.some(
        ({ id, kind }) => id === provider && kind === 'local',
      ) === true

    for (const item of turn.items) {
      if (item.type !== 'agentMessage' || item.presentation) {
        continue
      }

      const marked = item.text.includes(conversationMixedFence)

      if (marked || (allowUnmarkedJson && item.text.includes('```'))) {
        const answer = conversationAnswer(
          item.text,
          mixedAssets.value.get(turn.id),
          allowUnmarkedJson,
        )

        if (marked || answer.presentation) {
          replies.set(item.id, answer)
        }
      }
    }
  }

  return replies
})
const choices = computed(() => {
  const result = new Map<
    string,
    { before: string; after: string; request: RemoteInputRequest }
  >()

  if (
    !props.thread ||
    props.thread.readOnly ||
    (props.questions || []).length
  ) {
    return result
  }

  // 输出继续或追加空任务时保留未回答问题；出现新用户输入后立即停止沿用旧选项。
  for (let turnIndex = turns.value.length - 1; turnIndex >= 0; turnIndex--) {
    const turn = turns.value[turnIndex]

    for (let index = turn.items.length - 1; index >= 0; index--) {
      const item = turn.items[index]

      if (item.type === 'userMessage') {
        return result
      }

      // ACP 回复经常没有状态。完整选项不等整轮结束；明确仍在输出的消息继续等待。
      const streaming =
        item.status === 'inProgress' || item.status === 'running'

      if (
        item.type !== 'agentMessage' ||
        streaming ||
        (props.mixedAnswerEnabled === true &&
          (item.presentation || mixedReplies.value.get(item.id)?.presentation))
      ) {
        continue
      }
      const choice = messageQuestionGroup(item)

      if (choice) {
        result.set(item.id, {
          before: choice.before,
          after: choice.after,
          request: {
            id: 'message_' + item.id,
            itemId: item.id,
            threadId: props.thread.id,
            turnId: turn.id,
            questions: choice.questions,
          },
        })
      }
    }
  }

  return result
})
const files = computed(() =>
  turnFileChanges(
    props.thread?.turns[props.thread.turns.length - 1],
    props.diff,
  ),
)
const originalAnswers = ref(new Set<string>())

watch([() => props.thread?.id, () => props.mixedAnswerEnabled], () => {
  originalAnswers.value.clear()
})

/** Apply the display preference without replacing the original message.
 * @param row Original assistant row and its owning turn.
 */
function presentationFor(row: Extract<ChatItemRow, { kind: 'item' }>) {
  if (
    props.mixedAnswerEnabled !== true ||
    row.streaming ||
    originalAnswers.value.has(row.item.id) ||
    choices.value.has(row.item.id)
  ) {
    return
  }

  const fallback = mixedReplies.value.get(row.item.id)

  return row.item.presentation
    ? validateMixedAnswer(
        row.item.presentation,
        new Set(mixedAnswerReferences(row.item.text, () => true).numbers),
        new Set(
          mixedAssets.value
            .get(row.turnId)
            ?.filter(
              ({ kind, unavailableReason }) =>
                kind === 'image' && !unavailableReason,
            )
            .map(({ id }) => id),
        ),
      )
    : fallback?.presentation
}

/** Switch the current message between plain Markdown and the validated presentation.
 * @param id Original item identifier in the current conversation.
 */
function togglePresentation(id: string) {
  if (originalAnswers.value.has(id)) {
    originalAnswers.value.delete(id)
  } else {
    originalAnswers.value.add(id)
  }
}

/** 兼容普通回复中的选择提问，回答从卡片直接发送。
 * @param request 当前助手消息对应的选项。
 * @param answers 卡片内实际选择、自由回复或跳过。
 */
function answerChoice(
  request: RemoteInputRequest,
  answers: Record<string, { answers: string[] }>,
) {
  const text =
    request.questions
      .map(({ id, question }, index) => {
        const answer = answers[id]?.answers[0]

        if (!answer || request.questions.length === 1) {
          return answer
        }

        return index + 1 + '. ' + question + '\n' + answer
      })
      .filter(Boolean)
      .join('\n') || '跳过这个问题，请继续。'

  emit('choose', text, request.threadId)
}

/** 问题和选项已在卡片显示，正文只保留前面的解释。
 * @param item 原始助手消息。
 */
function choiceMessage(item: RemoteItem): RemoteItem {
  if (!choices.value.has(item.id)) {
    const fallback = mixedReplies.value.get(item.id)

    return fallback &&
      (!originalAnswers.value.has(item.id) ||
        item.text.includes(conversationMixedFence))
      ? { ...item, text: fallback.text }
      : item
  }

  return { ...item, text: choices.value.get(item.id)!.before }
}
const anchorKey = ref('')
const knowledgeStatus = computed(() =>
  knowledgeActivityLabel(props.knowledgeRetrieval),
)
type ChatRow =
  | ReturnType<typeof chatConversationRows>[number]
  | { key: string; kind: 'error'; text: string }
  | { key: string; kind: 'knowledge'; text: string; searching: boolean }
const rows = computed<ChatRow[]>(() => [
  ...chatConversationRows(turns.value, props.questions || []),
  ...(props.runtimeError &&
  !turns.value.some((turn) => turn.error === props.runtimeError)
    ? [
        {
          key: 'runtime-error',
          kind: 'error' as const,
          text: props.runtimeError,
        },
      ]
    : []),
  ...(knowledgeStatus.value
    ? [
        {
          key: 'knowledge-retrieval',
          kind: 'knowledge' as const,
          text: knowledgeStatus.value,
          searching: props.knowledgeRetrieval?.stage === 'searching',
        },
      ]
    : []),
  {
    key: 'tail',
    kind: 'padding',
    height: props.singleScreen ? 8 : files.value.length ? 74 : 28,
  },
])
const navigation = computed(() => messageNavigationIndex(rows.value))
const activeMessageId = computed(
  () => navigation.value.rows.get(anchorKey.value) || navigation.value.first,
)
const turnKeys = computed(() => {
  const keys = new Map<string, string>()

  for (const row of rows.value) {
    if (
      (row.kind === 'item' || row.kind === 'activity') &&
      !keys.has(row.turnId)
    ) {
      keys.set(row.turnId, row.key)
    } else if (row.kind === 'footer' && !keys.has(row.turn.id)) {
      keys.set(row.turn.id, row.key)
    }
  }

  return keys
})

/** 保存折叠状态，消息移出可视区再返回时仍保持用户选择。
 * @param key 要更新的消息标识。
 * @param expanded 是否展开工具输出。
 */
function setExpanded(key: string, expanded: boolean) {
  if (expanded) {
    list.value?.pauseFollowing()

    expandedItems.value.add(key)
  } else {
    expandedItems.value.delete(key)
  }
}

/** Jump to an already rendered message and stop following the current output.
 * @param turnId Target conversation turn.
 * @param itemId Specific user message within that turn.
 */
function jumpToTurn(turnId: string, itemId?: string) {
  following.value = false

  const key = itemId
    ? JSON.stringify(['item', turnId, itemId])
    : turnKeys.value.get(turnId)

  if (key) {
    list.value?.scrollToKey(key)
  }
}

/** 用户主动点击后定位到最新内容。 */
function toBottom() {
  following.value = true

  list.value?.scrollToBottom()
}

/** 在 App 的输入区或底栏改变高度后重新测量聊天范围。 */
function syncLayout() {
  list.value?.scheduleMeasurement()
}

defineExpose({ scrollToBottom: toBottom, syncLayout })

watch(
  () => props.thread?.id,
  () => {
    expandedItems.value.clear()

    following.value = false

    anchorKey.value = ''
  },
)

// 新提问或引导回显时保持阅读位置，不随队列发送强制跳到最底部。
watch(
  () => {
    const thread = props.thread
    const turn = thread?.turns[thread.turns.length - 1]
    const input = turn?.items
      .slice()
      .reverse()
      .find((item) => item.type === 'userMessage')

    return [thread?.id, input ? JSON.stringify([turn?.id, input.id]) : '']
  },
  ([threadId, input], [previousThreadId, previousInput]) => {
    if (threadId === previousThreadId && input && input !== previousInput) {
      following.value = false
    }
  },
)
</script>

<template>
  <view class="chat-container" :class="{ 'single-screen-chat': singleScreen }">
    <view v-if="opening" class="empty-chat">
      <view class="loading-orbit" />

      <text>正在恢复会话…</text>
    </view>

    <view
      v-else-if="
        !thread ||
        (!turns.length &&
          !runtimeError &&
          !knowledgeStatus &&
          !hasOlderHistory &&
          !historyReduced)
      "
      class="empty-chat"
    >
      <view class="empty-mark"><AppIcon name="edit" :size="29" /></view>

      <text class="empty-title">从一个想法开始</text>

      <text class="empty-subtitle">{{
        '选择项目，让电脑上的 ' +
        cliLabel(provider || 'codex') +
        ' 帮你完成任务。'
      }}</text>
    </view>

    <ChatScroll
      v-else
      :key="thread.id"
      ref="list"
      class="chat-scroll"
      :rows="rows"
      :revision="revision"
      :single-screen="singleScreen"
      @following="following = $event"
      @anchor="anchorKey = $event"
    >
      <template #before>
        <button
          v-if="hasOlderHistory"
          class="chat-history-button"
          :disabled="loadingOlder"
          @click="loadPreviousPage"
        >
          {{ loadingOlder ? '正在加载…' : '加载更早的消息' }}
        </button>
        <view v-if="historyReduced" class="chat-history-note">
          部分超长轮次已简化显示，完整记录保存在电脑上。
        </view>
      </template>
      <template #default="{ row }">
        <view
          v-if="row.kind === 'padding'"
          :style="{ height: row.height + 'px' }"
        />

        <view v-else-if="row.kind === 'timing'" class="response-timing">
          <view
            v-if="row.turn.execution"
            class="response-model"
            :title="
              row.turn.execution.model || cliLabel(row.turn.execution.provider)
            "
          >
            <AppIcon :name="executionIcon(row.turn.execution)" :size="18" />

            <text class="execution-label">{{
              row.turn.execution.model || cliLabel(row.turn.execution.provider)
            }}</text>
          </view>

          <TurnDuration :turn="row.turn" />

          <ExecutionSource
            :provider="row.turn.execution?.provider"
            :connections="connections"
          />
        </view>

        <text
          v-else-if="row.kind === 'error'"
          class="error-text quota-error"
          role="alert"
          >{{ localizeUsageLimitError(row.text) }}</text
        >

        <view
          v-else-if="row.kind === 'knowledge'"
          class="turn-knowledge-status"
          role="status"
        >
          <view v-if="row.searching" class="thinking-dot" aria-hidden="true" />
          <text>{{ row.text }}</text>
        </view>

        <view
          v-else-if="row.kind === 'item'"
          class="chat-item"
          :class="{
            'chat-item-user': row.item.type === 'userMessage',
            'compact-tool':
              row.item.type !== 'userMessage' &&
              row.item.type !== 'agentMessage',
          }"
        >
          <MessageContent
            v-if="choiceMessage(row.item).text || !choices.has(row.item.id)"
            :project-id="thread.projectId"
            :thread-id="thread.id"
            :item="choiceMessage(row.item)"
            :liquid-glass="singleScreen && liquidGlass"
            :presentation="presentationFor(row)"
            :mixed-assets="mixedAssets.get(row.turnId)"
            :streaming="row.streaming"
            :remote-images="
              mixedAnswerEnabled === true && !originalAnswers.has(row.item.id)
            "
            :expanded="expandedItems.has(row.key)"
            @update:expanded="setExpanded(row.key, $event)"
          />

          <view v-if="choices.has(row.item.id)" class="message-choices">
            <UserInputCard
              :request="choices.get(row.item.id)!.request"
              :disabled="interactionDisabled === true"
              :sending="Boolean(questionBusy)"
              option-actions
              @answer="answerChoice"
              @queue="(text, threadId) => emit('queueChoice', text, threadId)"
            />
          </view>

          <MessageContent
            v-if="choices.get(row.item.id)?.after"
            :project-id="thread.projectId"
            :thread-id="thread.id"
            :item="{ ...row.item, text: choices.get(row.item.id)!.after }"
            :streaming="row.streaming"
            :remote-images="
              mixedAnswerEnabled === true && !originalAnswers.has(row.item.id)
            "
            :expanded="false"
          />

          <MixedMessageActions
            v-if="
              mixedAnswerEnabled === true &&
              !choices.has(row.item.id) &&
              (row.item.presentation ||
                mixedReplies.get(row.item.id)?.presentation) &&
              !row.streaming
            "
            :original="originalAnswers.has(row.item.id)"
            :project-id="thread.projectId"
            :thread-id="thread.id"
            :item="choiceMessage(row.item)"
            @toggle="togglePresentation(row.item.id)"
          />

          <view
            v-if="
              row.item.type === 'userMessage' &&
              (row.item.text ||
                row.item.attachments?.some((file) => file.kind === 'image'))
            "
            class="message-actions"
          >
            <MessageCopyButton
              :project-id="thread.projectId"
              :thread-id="thread.id"
              :item="row.item"
            />
          </view>
        </view>

        <view
          v-else-if="row.kind === 'activity'"
          class="chat-item compact-tool"
        >
          <ActivityGroup
            :items="row.items"
            :turn-id="row.turnId"
            :turn-status="row.turnStatus"
            :project-id="thread.projectId"
            :expanded="expandedItems.has(row.key)"
            :expanded-items="expandedItems"
            @update:expanded="setExpanded(row.key, $event)"
            @item-expanded="setExpanded"
          />
        </view>

        <view v-else-if="row.kind === 'question'" class="chat-item">
          <UserInputCard
            :request="row.request"
            :disabled="interactionDisabled === true"
            :sending="Boolean(questionBusy)"
            @answer="(request, answers) => emit('answer', request, answers)"
          />
        </view>

        <view v-else-if="row.kind === 'footer'" class="conversation-footer">
          <KnowledgeCitationList
            v-if="
              row.turn.knowledgeCitations?.some(
                (citation) => knowledgeEnabled || citation.origin === 'soul',
              ) && row.turn.id !== compactingTurnId
            "
            :citations="
              row.turn.knowledgeCitations.filter(
                (citation) => knowledgeEnabled || citation.origin === 'soul',
              )
            "
            compact
            @open="emit('openCitation', $event)"
          />
          <view class="turn-footer-line">
            <view
              class="turn-footer"
              :class="{
                'turn-completed':
                  row.turn.status === 'completed' &&
                  row.turn.id !== compactingTurnId,
              }"
              role="status"
              aria-live="polite"
            >
              <view
                v-if="
                  row.turn.status === 'inProgress' ||
                  row.turn.id === compactingTurnId
                "
                class="turn-status-icon"
                aria-hidden="true"
              >
                <view class="thinking-dot" />
              </view>

              <view
                v-else-if="row.turn.status === 'completed'"
                class="turn-status-icon"
                aria-hidden="true"
              >
                <AppIcon
                  name="check-bold"
                  class="turn-completed-icon"
                  :size="16"
                />
              </view>

              <text class="turn-status-text">{{
                row.turn.id === compactingTurnId
                  ? automaticallyCompacting
                    ? '正在自动压缩上下文…'
                    : '正在压缩上下文…'
                  : turnStatusLabel(row.turn.status)
              }}</text>
            </view>
            <TurnKnowledgeButton
              v-if="
                row.turn.status === 'completed' &&
                row.turn.id !== compactingTurnId &&
                row.turn.items.some(
                  (item) => item.type === 'agentMessage' && item.text.trim(),
                )
              "
              :saved="savedKnowledge.has(row.turn.id)"
              :saving="savingKnowledge === row.turn.id"
              :reading="readingKnowledge"
              :disabled="
                Boolean(knowledgeDisabled || readingKnowledge || savingKnowledge)
              "
              @toggle="toggleTurnKnowledge(row.turn)"
            />
          </view>

          <text v-if="row.turn.error" class="error-text quota-error">{{
            localizeUsageLimitError(row.turn.error)
          }}</text>
        </view>
      </template>
    </ChatScroll>

    <MessageNavigator
      v-if="!singleScreen"
      :turns="turns"
      :thread-id="thread?.id || ''"
      :active-message-id="activeMessageId"
      @select="jumpToTurn"
    />

    <view
      v-if="count || files.length || $slots['trailing-action']"
      class="chat-bottom-actions"
      :class="{
        'chat-bottom-actions--with-jump': count && !following,
        'chat-bottom-actions--with-trailing': $slots['trailing-action'],
      }"
    >
      <view class="chat-bottom-center">
        <button
          v-if="count"
          hover-class="none"
          class="jump-latest workspace-jump-latest workspace-surface-control"
          :class="{ 'jump-latest-hidden': following }"
          aria-label="回到最新"
          :aria-hidden="following"
          :tabindex="following ? -1 : 0"
          :disabled="following"
          @click="toBottom"
        >
          <AppIcon name="arrow" :size="14" class="jump-latest-arrow" />

          <text class="jump-latest-label">回到最新</text>
        </button>

        <FileChangesSummary
          :key="thread?.turns[thread.turns.length - 1]?.id || ''"
          :files="files"
          :thread-id="thread?.id || ''"
        />
      </view>
      <slot name="trailing-action" />
    </view>
  </view>
</template>

<style scoped lang="scss">
.chat-history-button {
  display: block;
  margin: 8px auto;
  font-size: 13px;
}

.chat-history-note {
  margin: 8px auto;
  text-align: center;
  font-size: 13px;
}

.quota-error {
  display: block;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.message-choices {
  margin-top: 12px;
}
.turn-knowledge-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-block: 4px 10px;
  color: var(--neutral-aa);
  font-size: 13px;
  line-height: 20px;
}
.turn-knowledge-status .thinking-dot {
  flex: none;
}
@media (prefers-reduced-motion: reduce) {
  .turn-knowledge-status .thinking-dot {
    animation: none;
  }
}
.chat-container {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.chat-container :deep(.error-text),
.chat-container :deep(.muted) {
  font-size: 13px;
}
.chat-scroll :deep(.chat-content) {
  max-width: var(--chat-column-width, 780px);
  margin: 0 auto;
  padding-inline: var(--chat-column-padding, 34px);
  box-sizing: border-box;
}
.empty-chat {
  flex: 1;
  padding: 32px;
  min-height: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 17px;
  color: var(--neutral-88);
}
.empty-mark {
  width: 60px;
  height: 60px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--neutral-1e);
  border: 1px solid var(--neutral-2a);
  border-radius: var(--radius-18);
  color: var(--neutral-b5);
}
.empty-title {
  color: var(--neutral-d5);
  font-size: 23px;
  font-weight: 500;
  letter-spacing: -0.5px;
}
.empty-subtitle {
  color: var(--neutral-73);
  font-size: 13px;
  text-align: center;
  line-height: 1.8;
}
.conversation-footer {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-bottom: 35px;
}
.chat-item {
  display: flex;
  flex-direction: column;
  padding-bottom: 24px;
}
.chat-item.compact-tool {
  padding-bottom: 8px;
}
.response-timing {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 22px;
  margin-bottom: 16px;
}
.response-model {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.execution-label {
  overflow: hidden;
  color: var(--neutral-d5);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.message-actions {
  display: flex;
  align-self: flex-start;
  margin-top: 4px;
}

.chat-item-user .message-actions {
  align-self: flex-end;
}
@media (hover: hover) and (pointer: fine) {
  .message-actions {
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease;
  }
  .chat-item:hover .message-actions,
  .chat-item:focus-within .message-actions {
    opacity: 1;
    pointer-events: auto;
  }
}
.turn-footer-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.turn-footer {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--neutral-77);
  font-size: 12px;
  line-height: 20px;
}
.turn-completed {
  font-size: 13px;
}
.turn-status-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 16px;
  height: 20px;
}
.turn-status-text {
  display: block;
  min-width: 0;
}
.turn-footer :deep(.turn-completed-icon) {
  filter: var(--icon-success-filter);
}
.chat-bottom-actions {
  position: absolute;
  z-index: 12;
  inset-inline: 0;
  bottom: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-inline: 8px;
  pointer-events: none;
}
.chat-bottom-center {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 0;
  transition: gap 220ms cubic-bezier(0.2, 0.7, 0.2, 1);
}
.chat-bottom-actions--with-jump .chat-bottom-center {
  gap: 8px;
}
.jump-latest {
  margin: 0;
  pointer-events: auto;
  transition:
    max-width 220ms cubic-bezier(0.2, 0.7, 0.2, 1),
    padding 220ms cubic-bezier(0.2, 0.7, 0.2, 1),
    border-color 220ms ease,
    opacity 180ms ease,
    background-color var(--workspace-button-ease, 180ms ease-out);
}
.jump-latest.jump-latest-hidden {
  max-width: 0;
  padding-inline: 0;
  border-width: 0;
  visibility: hidden;
  opacity: 0;
  pointer-events: none;
}
.single-screen-chat .chat-bottom-actions {
  position: relative;
  z-index: 1;
  bottom: auto;
  flex: none;
  min-height: 42px;
}
.chat-bottom-actions--with-trailing {
  display: grid;
  grid-template-columns:
    minmax(0, 1fr) minmax(0, max-content)
    minmax(max-content, 1fr);
  column-gap: 6px;
  width: calc(
    var(--chat-column-width, 780px) -
      2 * (var(--composer-inline-padding) + var(--composer-queue-inset))
  );
  margin-inline: auto;
  padding-inline: 0;
}
.single-screen-chat .chat-bottom-actions--with-trailing {
  width: calc(var(--omni-column) - 2 * var(--composer-queue-inset));
}
.chat-bottom-actions--with-trailing .chat-bottom-center {
  grid-column: 2;
}
.chat-bottom-actions--with-trailing > :last-child {
  grid-column: 3;
  justify-self: end;
}
@media (max-width: 699px) {
  .chat-scroll :deep(.chat-content) {
    padding-inline: 18px;
  }
  .empty-title {
    font-size: 21px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .jump-latest,
  .chat-bottom-center {
    transition-duration: 1ms;
  }
}
</style>
