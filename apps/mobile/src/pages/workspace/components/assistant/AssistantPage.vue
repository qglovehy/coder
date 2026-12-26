<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue'
// #ifdef APP-PLUS
import { getCurrentInstance, onBeforeUnmount, onUpdated } from 'vue'
// #endif
import TurnDuration from '../chat/TurnDuration.vue'
import ExecutionSource from '../chat/ExecutionSource.vue'
import { formatLocalDateTime } from '@/services/timeFormat'
import ComposerBar from '../composer/ComposerBar.vue'
import PermissionControl from '../composer/PermissionControl.vue'
import {
  modelSelectionEffort,
  resolveModelSettings,
} from '@/services/modelSettings'
import { showAssistantFeatureCard } from '@/services/assistantTaskCard'
import { assistantTurnTiming } from '@/services/turnDuration'
import { taskModelSource } from '@/services/taskModelPicker'
import type { ApiConnection } from '@coder/protocol/apiConnections'
import { usePreferencesStore } from '@/store/preferences'
import AppIcon from '@/components/AppIcon.vue'
import AppScrollView from '@/components/AppScrollView.vue'
import AssistantReply from './AssistantReply.vue'
import AssistantFeature from './AssistantFeature.vue'
import AssistantTaskProgress from './AssistantTaskProgress.vue'
import type { AssistantWorkspaceControl } from './useAssistantWorkspace'
import KnowledgeCitationList from '@/components/KnowledgeCitationList.vue'
import type { KnowledgeCitation } from '@coder/protocol/personalKnowledge'
import { knowledgeActivityLabel } from '../knowledge/knowledgeActivityLabel'
import AssistantMark from './AssistantMark.vue'
import OmniGreeting from '../../omni/OmniGreeting.vue'
import type { AssistantClient } from './useAssistant'
import MessageAttachments from '../chat/MessageAttachments.vue'
import TurnKnowledgeButton from '../chat/TurnKnowledgeButton.vue'
import { useTurnKnowledge } from '@/composables/useTurnKnowledge'
import { transport } from '@/services/transport'
import {
  assistantKnowledgeAnswer,
  assistantKnowledgeThreadPrefix,
} from '@coder/protocol/assistant'
import { assistantAttachmentScope } from '@coder/protocol/attachments'
import type { useScreenshotSuggestion } from '@/composables/useScreenshotSuggestion'
const props = defineProps<{
  speechAvailable?: boolean
  compact: boolean
  knowledgeChanging: boolean
  knowledgeTurnSupported?: boolean
  connections: ApiConnection[]
  client: AssistantClient
  workspaceControl?: AssistantWorkspaceControl
  supported: boolean
  connected: boolean
  tools: boolean
  promptChoices: { id: string; name: string }[]
  promptDisabled: boolean
  singleScreen?: boolean
  showSingleScreenDetails?: boolean
  screenshot?: ReturnType<typeof useScreenshotSuggestion>
  captureDisabled?: boolean
  switchingDirectory?: boolean
  accessHint?: string
}>()

defineEmits<{
  toggleKnowledge: []
  citation: [citation: KnowledgeCitation]
  managePrompts: []
  tools: []
  openTool: [id: string]
  changeModel: []
  layoutChange: []
  dismissDetails: []
  access: []
}>()
const {
  state,
  context,
  compacting,
  avatarImage,
  displayName,
  error,
  sessionError,
  draft,
  session,
  modelCatalogError,
  loading,
  catalog,
  saving,
  selectedModel,
  knowledgeEnabled,
  updateModel,
  send,
  steer,
  attachments,
  uploading,
  apply,
  refresh,
} = props.client
const preferences = usePreferencesStore()
const composer = ref<InstanceType<typeof ComposerBar> | null>(null)
const logFrame = ref<HTMLElement | { $el: HTMLElement } | null>(null)
const composerDisabled = computed(
  () =>
    props.switchingDirectory ||
    !state.value ||
    (!!busy.value && !canSteer.value) ||
    props.knowledgeChanging,
)

const canJumpToLatest = ref(false)
// #ifdef H5
let logViewport: HTMLElement | undefined

/** 更新滚动到底部的状态，包含输入区上方的留白。 */
function measureLatest() {
  const scroll = logViewport

  canJumpToLatest.value = Boolean(
    scroll &&
    scroll.clientHeight > 0 &&
    scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop > 2,
  )
}

watch(
  [logFrame, () => props.singleScreen],
  ([frame, singleScreen], _previous, onCleanup) => {
    canJumpToLatest.value = false
    const root = frame && ('$el' in frame ? frame.$el : frame)
    const viewport =
      singleScreen &&
      root?.querySelector<HTMLElement>(
        '.log > .uni-scroll-view > .uni-scroll-view',
      )

    if (!viewport) {
      return
    }

    logViewport = viewport

    viewport.addEventListener('scroll', measureLatest, { passive: true })
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(measureLatest)
    const column = viewport.querySelector('.column')

    observer?.observe(viewport)

    if (column) {
      observer?.observe(column)
    }

    measureLatest()

    onCleanup(() => {
      viewport.removeEventListener('scroll', measureLatest)

      observer?.disconnect()

      logViewport = undefined
    })
  },
  { flush: 'post' },
)
// #endif

// #ifdef APP-PLUS
const assistantInstance = getCurrentInstance()
let appLogTop = 0
let appLogHeight = 0
let appLogPending = false
let appLogDisposed = false

/** 读取 App 滚动容器和内容高度，内容更新也会刷新按钮。 */
function measureAppLatest() {
  if (!props.singleScreen || !logFrame.value) {
    canJumpToLatest.value = false

    appLogHeight = 0

    appLogTop = 0

    return
  }

  if (appLogPending || appLogDisposed) {
    return
  }

  appLogPending = true
  const query = uni.createSelectorQuery().in(assistantInstance?.proxy)

  query.select('.log').boundingClientRect()

  query.select('.log .column').boundingClientRect()

  query.exec((results) => {
    appLogPending = false
    const [viewport, column] = (results ?? []) as ({ height: number } | null)[]

    if (
      !appLogDisposed &&
      props.singleScreen &&
      logFrame.value &&
      viewport &&
      column
    ) {
      appLogHeight = viewport.height

      canJumpToLatest.value =
        appLogHeight > 0 && column.height - appLogHeight - appLogTop > 2
    }
  })
}

onUpdated(measureAppLatest)

onBeforeUnmount(() => {
  appLogDisposed = true
})
// #endif

/** 用 App 的实际滚动位置更新回到最新按钮。
 * @param event 滚动位置与内容高度。
 */
function onAppLogScroll(event: {
  detail: { scrollTop: number; scrollHeight: number }
}) {
  // #ifdef APP-PLUS
  appLogTop = event.detail.scrollTop

  canJumpToLatest.value =
    Boolean(props.singleScreen) &&
    appLogHeight > 0 &&
    event.detail.scrollHeight - appLogHeight - appLogTop > 2

  measureAppLatest()
  // #endif
}

/** 滚到末尾，让最后一条回复停在输入区上方。 */
function jumpToLatest() {
  // #ifdef H5
  if (logViewport) {
    logViewport.scrollTop = logViewport.scrollHeight

    measureLatest()
  }
  // #endif
  // #ifdef APP-PLUS

  void scrollToLogEnd()
  // #endif
}

const examples = [
  {
    icon: 'folder-plus',
    text: '帮我把一个已有项目导入工作区。',
  },
  {
    icon: 'tool-settings',
    text: '帮我创建一个整理下载文件的工具。',
  },
  { icon: 'backup', text: '帮我从备份恢复知识库。' },
]

/** 将示例放入草稿，留给用户编辑和发送。
 * @param text 点击的示例原文。
 */
function fillExample(text: string) {
  draft.value = text

  void composer.value?.focusInput()
}

/** 按项目会话的规则选择模型档位。
 * @param id 所选模型标识。
 */
function selectModel(id: string) {
  const selected = pickerModels.value.find((item) => item.id === id)

  if (selected && selected.id !== active.value.id) {
    const { effort } = resolveModelSettings(
      [selected],
      id,
      modelSelectionEffort(selected) ?? active.value.effort,
      false,
    )

    updateModel({ id, effort })
  }
}
const { active, fallback, modelSaving, pickerModels } = props.client
const activeSource = computed(
  () => pickerModels.value.find(({ id }) => id === active.value.id)?.source,
)
const modelDefault = computed(() => {
  const model = pickerModels.value.find((item) => item.id === fallback.value.id)

  return {
    modelId: fallback.value.id,
    effort: fallback.value.effort,
    name: model?.displayName || model?.name || '跟随默认模型',
  }
})
const turns = computed(
  () => state.value?.turns.filter((t) => t.session === session.value) || [],
)
const turnKnowledgeDisabled = computed(
  () =>
    !props.knowledgeTurnSupported ||
    !props.connected ||
    !!props.switchingDirectory,
)
const {
  saved: savedKnowledge,
  saving: savingKnowledge,
  reading: readingKnowledge,
  toggle: toggleTurnKnowledge,
} = useTurnKnowledge({
  threadId: () =>
    session.value ? assistantKnowledgeThreadPrefix + session.value : undefined,
  owner: () => props.client.owner.value,
  disabled: () => turnKnowledgeDisabled.value,
  turns: () => turns.value.filter(assistantKnowledgeAnswer),
  write: (turn, _threadId, saved) =>
    transport.request<{ saved: boolean }>('knowledge.setAssistantTurn', {
      session: turn.session,
      turnId: turn.id,
      saved,
    }),
})
const busy = computed(
  () =>
    saving.value ||
    uploading.value ||
    state.value?.compactingSession === session.value ||
    turns.value.some((t) => !t.reply && !t.error),
)
const canSteer = computed(() =>
  Boolean(
    state.value?.guidanceSupported &&
    turns.value.some((turn) => turn.id === state.value?.guidingTurnId) &&
    !saving.value &&
    !uploading.value &&
    !props.knowledgeChanging &&
    !attachments.files.value.length,
  ),
)
const stoppableTurn = computed(() =>
  state.value?.stopSupported
    ? turns.value.find(
        (turn) =>
          turn.id ===
          (state.value?.stoppableTurnId ?? state.value?.guidingTurnId),
      )
    : undefined,
)
const stopping = computed(
  () =>
    saving.value ||
    !props.connected ||
    (!!stoppableTurn.value &&
      stoppableTurn.value.id === state.value?.stoppingTurnId),
)

/** 停止当前会话正在处理的请求或已派发的项目任务。 */
function stopTask() {
  const turn = stoppableTurn.value

  if (turn) {
    void apply({ kind: 'stop', session: turn.session, target: turn.id })
  }
}
const canCompact = computed(() =>
  Boolean(
    context.value &&
    !busy.value &&
    !state.value?.compactingSession &&
    turns.value.some((turn) => turn.reply),
  ),
)
const dismissedCompactionError = ref('')
const compactionError = computed(
  () => state.value?.contextErrors?.[session.value] || '',
)
const activeError = computed(
  () =>
    sessionError.value ||
    error.value ||
    (compactionError.value !== dismissedCompactionError.value
      ? compactionError.value
      : ''),
)

watch([session, compacting], () => {
  dismissedCompactionError.value = ''
})

/** 压缩当前小R会话。 */
function compactContext() {
  if (canCompact.value) {
    void apply({ kind: 'compact', session: session.value })
  }
}

defineExpose({ composer, logFrame, canCompact, compactContext })

/** 关闭当前提示。 */
function dismissError() {
  if (sessionError.value) {
    props.client.setSessionError(session.value, '')
  } else if (error.value) {
    error.value = ''
  } else {
    dismissedCompactionError.value = compactionError.value
  }
}
const target = ref('')
const lastTurn = computed(() => turns.value[turns.value.length - 1])

/** 清空旧定位后重新滚到末尾，允许连续点击同一目标。 */
async function scrollToLogEnd() {
  target.value = ''

  await nextTick()

  target.value = 'assistant-end'
}

watch(
  [
    session,
    () => lastTurn.value?.id,
    () => lastTurn.value?.reply,
    () => lastTurn.value?.error,
  ],
  async ([current, id], [previous, previousId]) => {
    const feature = lastTurn.value?.feature

    // 当前任务的长回执从进展下方开始阅读，切换会话或发送新消息仍定位到末尾。
    if (
      current === previous &&
      id === previousId &&
      feature?.task &&
      feature.status === 'completed'
    ) {
      return
    }

    await scrollToLogEnd()
  },
  { immediate: true },
)
const moreOpen = ref(false)

watch(session, () => {
  moreOpen.value = false
})

const format = formatLocalDateTime
</script>
<template>
  <view
    class="assistant"
    :class="{
      'omni-assistant-home':
        singleScreen && connected && supported && !turns.length,
    }"
  >
    <view v-if="!connected || !supported" class="empty">
      <AssistantMark class="hero" :avatar="avatarImage" />
      <text>{{
        !connected ? '请先连接电脑代理' : '请升级电脑代理后使用助手'
      }}</text>
    </view>
    <template v-else>
      <view class="center">
        <OmniGreeting
          v-if="!turns.length && singleScreen"
          :title="'你好，我是' + displayName"
        >
          <AssistantMark :avatar="avatarImage" animated />
        </OmniGreeting>
        <view v-else-if="!turns.length" class="empty">
          <AssistantMark class="hero" :avatar="avatarImage" animated />
          <text class="hello"
            >你好，我是{{ displayName }}，今天想做点什么？</text
          >
          <view class="choices">
            <button
              v-for="example in examples"
              :key="example.text"
              :title="example.text"
              @click="fillExample(example.text)"
            >
              <AppIcon :name="example.icon" :size="15" />
              {{ example.text }}
            </button>
          </view>
        </view>
        <view v-else ref="logFrame" class="log-frame">
          <AppScrollView
            class="log"
            scroll-y
            :scroll-into-view="target"
            @scroll="onAppLogScroll"
          >
            <view class="column">
              <view v-for="turn in turns" :key="turn.id" class="turn">
                <view
                  v-if="
                    turn.text ||
                    (turn.attachments?.length &&
                      turn.feature?.call.id !== 'knowledge.capture')
                  "
                  class="mine"
                  :class="{
                    'liquid-glass': singleScreen && preferences.glassEnabled,
                  }"
                >
                  <text v-if="turn.text" selectable>{{ turn.text }}</text>
                  <MessageAttachments
                    v-if="turn.attachments?.length"
                    :files="turn.attachments"
                    :project-id="assistantAttachmentScope"
                  />
                </view>
                <view
                  v-for="(guidance, index) in turn.guidance"
                  :key="index"
                  class="mine"
                  :class="{
                    'liquid-glass': singleScreen && preferences.glassEnabled,
                  }"
                >
                  <text selectable>{{ guidance }}</text>
                </view>
                <view class="row byline">
                  <view class="row byline-meta">
                    <AssistantMark class="small" :avatar="avatarImage" />
                    <text class="assistant-name">{{ displayName }}</text>
                    <text class="muted">{{ format(turn.startedAt) }}</text>
                    <TurnDuration
                      v-if="
                        turn.completedAt ||
                        (!turn.reply && !turn.error) ||
                        turn.feature?.task
                      "
                      :turn="assistantTurnTiming(turn)"
                    />
                  </view>
                  <ExecutionSource
                    :provider="taskModelSource(turn.model.id)"
                    :connections="connections"
                  />
                </view>
                <text v-if="turn.compacted" class="muted"
                  >已自动压缩上下文</text
                >
                <AssistantFeature
                  v-if="
                    turn.feature &&
                    workspaceControl &&
                    showAssistantFeatureCard(
                      turn,
                      workspaceControl.waitingForAutomaticDispatch(turn),
                    )
                  "
                  :turn="turn"
                  :control="workspaceControl"
                  :assistant-name="displayName"
                  :busy="!!busy || !connected"
                  :connected="connected"
                  :tools="tools"
                  @open-tool="$emit('openTool', $event)"
                />
                <AssistantTaskProgress
                  v-if="turn.feature?.task?.progress?.length"
                  :turn="turn"
                >
                  <template v-if="turn.feature?.status === 'running'" #status>
                    <AssistantReply
                      :turn="turn"
                      :can-open-tool="tools && connected"
                      @open-tool="$emit('openTool', $event)"
                      @change-model="$emit('changeModel')"
                    />
                  </template>
                </AssistantTaskProgress>
                <AssistantReply
                  v-if="
                    turn.feature?.status !== 'running' ||
                    !turn.feature.task?.progress?.length
                  "
                  :turn="turn"
                  :can-open-tool="tools && connected"
                  @open-tool="$emit('openTool', $event)"
                  @change-model="$emit('changeModel')"
                />
                <button
                  v-if="
                    workspaceControl &&
                    turn.feature?.task?.threadId &&
                    !showAssistantFeatureCard(
                      turn,
                      workspaceControl.waitingForAutomaticDispatch(turn),
                    )
                  "
                  class="pill"
                  :disabled="!connected || !!workspaceControl.running.value"
                  @click="workspaceControl.openTask(turn)"
                >
                  查看执行会话
                </button>
                <view
                  v-if="
                    knowledgeEnabled &&
                    turn.knowledge &&
                    (turn.reply || turn.error)
                  "
                  class="muted"
                >
                  <KnowledgeCitationList
                    v-if="turn.knowledge.citations?.length"
                    compact
                    :citations="turn.knowledge.citations"
                    @open="$emit('citation', $event)"
                  />
                  <text v-else>{{
                    knowledgeActivityLabel(turn.knowledge)
                  }}</text>
                </view>
                <button
                  v-if="tools && turn.tool"
                  class="pill"
                  :disabled="!connected"
                  @click="$emit('openTool', turn.tool.pluginId)"
                >
                  打开工具
                </button>
                <button
                  v-if="turn.error && turn.steps"
                  class="pill"
                  :disabled="busy"
                  @click="apply({ kind: 'retry', target: turn.id })"
                >
                  从失败步骤继续
                </button>
                <button
                  v-if="turn.error"
                  class="pill"
                  @click="draft = turn.text"
                >
                  重新编辑
                </button>
                <button
                  v-if="turn.errorCode === 'model-output-limit'"
                  class="pill"
                  @click="$emit('changeModel')"
                >
                  更换模型
                </button>
                <view
                  v-if="
                    knowledgeTurnSupported && assistantKnowledgeAnswer(turn)
                  "
                  class="turn-knowledge-actions"
                >
                  <TurnKnowledgeButton
                    :saved="savedKnowledge.has(turn.id)"
                    :saving="savingKnowledge === turn.id"
                    :reading="readingKnowledge"
                    :disabled="
                      Boolean(
                        turnKnowledgeDisabled ||
                        readingKnowledge ||
                        savingKnowledge,
                      )
                    "
                    @toggle="toggleTurnKnowledge(turn)"
                  />
                </view>
              </view>
              <view id="assistant-end" />
            </view>
          </AppScrollView>
          <!-- #ifdef H5 || APP-PLUS -->
          <button
            v-if="canJumpToLatest"
            class="assistant-jump-latest workspace-jump-latest workspace-surface-control"
            hover-class="none"
            role="button"
            tabindex="0"
            aria-label="回到最新"
            data-omni-keyboard
            @click="jumpToLatest"
          >
            <AppIcon name="arrow" :size="14" class="jump-latest-arrow" />
            <text class="jump-latest-label">回到最新</text>
          </button>
          <!-- #endif -->
        </view>

        <view
          v-if="activeError && !moreOpen"
          class="assistant-notice"
          role="alert"
        >
          <AppIcon name="shield-alert" :size="16" />
          <text>{{ activeError }}</text>
          <button v-if="accessHint" hover-class="none" @click="$emit('access')">
            模型与接入
          </button>
          <button
            aria-label="关闭提示"
            hover-class="none"
            @click="dismissError"
          >
            <AppIcon name="close" :size="14" />
          </button>
          <button v-if="!state" hover-class="none" @click="() => refresh()">
            重试
          </button>
        </view>
        <ComposerBar
          :key="session"
          ref="composer"
          v-model="draft"
          :single-screen="singleScreen"
          :access-hint="accessHint"
          :liquid-glass="preferences.glassEnabled"
          :show-single-screen-details="showSingleScreenDetails"
          :screenshot="screenshot"
          :capture-disabled="captureDisabled"
          :text-only="!state?.attachmentsSupported"
          keep-long-text
          hide-attachment-menu
          :placeholder="
            accessHint
              ? '可以先写下想做的事…'
              : '和' + displayName + '聊聊，或交代一件事…'
          "
          :attachments="attachments.files.value"
          :attachment-error="attachments.error.value"
          :attachment-loading="
            attachments.uploading.value || attachments.picking.value
          "
          :context="context"
          :context-available="!!context || compacting"
          :compact-available="!!context"
          :can-compact="canCompact"
          :compacting="compacting"
          :busy="false"
          :disabled="composerDisabled"
          :speech-disabled="!connected || composerDisabled || saving"
          :knowledge-scope-icon-only="compact"
          :knowledge-scope-label="
            state?.knowledgeSessions
              ? knowledgeEnabled
                ? '已启用'
                : '未启用'
              : undefined
          "
          :knowledge-scope-enabled="knowledgeEnabled"
          :knowledge-scope-disabled="
            !connected ||
            knowledgeChanging ||
            (singleScreen ? saving || uploading : !!busy)
          "
          draft-editable
          :stop-available="!!stoppableTurn"
          :stopping="stopping"
          :sending="saving || uploading"
          :model-disabled="
            !connected ||
            !state ||
            uploading ||
            compacting ||
            (saving && !modelSaving)
          "
          :model-saving="modelSaving"
          :models="pickerModels"
          :model="active.id"
          :effort="active.effort"
          :provider="activeSource || preferences.cliProvider"
          :connections="connections"
          :model-default="modelDefault"
          :model-catalog-loading="loading"
          :model-catalog-error="modelCatalogError"
          :prompt-choices="promptChoices"
          :prompt-category="selectedModel?.agentId || ''"
          :default-prompt-category="preferences.promptCategories.activeId"
          :prompt-disabled="promptDisabled"
          :speech-available="speechAvailable"
          :fast="false"
          :history="turns.map((turn) => turn.text)"
          :skills="[]"
          :skills-available="false"
          :skills-loading="false"
          skills-error=""
          :speech-context="session"
          :queued-prompts="[]"
          :queue-sending="false"
          :can-steer="canSteer"
          :submitting-guidance="canSteer"
          @add-files="attachments.addBrowser"
          @remove-attachment="attachments.remove"
          @compact="compactContext"
          @steer="steer"
          @stop="stopTask"
          @choose-knowledge-scope="$emit('toggleKnowledge')"
          @refresh-model-catalog="catalog(true)"
          @model="selectModel"
          @reset-model-settings="updateModel({ id: '', effort: '' })"
          @select-prompt="updateModel({ agentId: $event })"
          @manage-prompts="$emit('managePrompts')"
          @layout-change="$emit('layoutChange')"
          @dismiss-details="$emit('dismissDetails')"
          @effort="updateModel({ id: active.id, effort: $event })"
          @send="canSteer ? steer() : send()"
          @access="$emit('access')"
        >
          <template #single-screen-permission>
            <PermissionControl
              v-if="workspaceControl?.automaticEnabled.value"
              available
              show-caption
              :review-mode="client.review.value ? 'review' : 'automatic'"
              @review="client.toggleReview()"
            />
            <text v-else class="omni-option-value">按任务确认</text>
          </template>
          <template #actions>
            <button
              v-if="!singleScreen"
              hover-class="none"
              aria-label="新对话"
              @click="client.newSession()"
            >
              <AppIcon name="edit" :size="18" />
            </button>
            <button
              v-if="tools && !singleScreen"
              hover-class="none"
              class="tools-trigger"
              @click="$emit('tools')"
            >
              <AppIcon name="plugin" :size="16" />工具
            </button>
            <button
              v-if="!singleScreen && workspaceControl?.automaticEnabled.value"
              hover-class="none"
              aria-label="更多"
              @click="moreOpen = true"
            >
              <AppIcon name="more" :size="17" />
            </button>
          </template>
        </ComposerBar>
        <slot v-if="singleScreen" name="directory" />
      </view>

      <view
        v-if="!singleScreen && moreOpen"
        class="shade"
        @click.self="moreOpen = false"
      >
        <view class="sheet" role="dialog" aria-label="更多">
          <view class="row heading">
            更多
            <button class="close" aria-label="关闭" @click="moreOpen = false">
              ×
            </button>
          </view>
          <button aria-label="切换任务确认方式" @click="client.toggleReview()">
            日常任务 · {{ client.review.value ? '先核对再执行' : '自动执行' }}
          </button>
        </view>
      </view>
    </template>
  </view>
</template>
<style scoped>
.assistant,
.center,
.row,
.empty,
.assistant button,
.sheet {
  display: flex;
}
.assistant,
.center,
.log-frame,
.log,
.empty {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.assistant {
  position: relative;
  color: var(--neutral-ff);
  font-size: 14px;
}
.assistant button:where(:not(.workspace-jump-latest)),
.row {
  align-items: center;
  gap: 8px;
}
.assistant button:where(:not(.workspace-jump-latest)) {
  margin: 0;
  background: transparent;
  color: inherit;
  font-size: 14px;
  line-height: 1.5;
  padding: 7px 4px;
  border: 0;
  cursor: pointer;
  max-width: 100%;
  border-radius: var(--radius-12);
}
.assistant button:after {
  border: 0;
}
.assistant button:where(:not(.workspace-jump-latest)):hover {
  background: var(--neutral-33);
}
.assistant .composer-actions > button:hover {
  background: var(--transparent);
}
.center,
.empty,
.sheet {
  flex-direction: column;
}
.omni-assistant-home .center {
  flex: 0 1 auto;
  width: 100%;
  margin-block: auto;
}
.empty {
  align-items: center;
  justify-content: center;
  justify-content: safe center;
  gap: 14px;
  text-align: center;
  overflow: auto;
  padding: 16px;
}
.hero {
  font-size: 96px;
}
.small {
  font-size: 17px;
}
.turn .byline {
  font-size: 13px;
  line-height: 20px;
}
.byline-meta {
  min-width: 0;
  flex-wrap: wrap;
  row-gap: 2px;
}
.turn .byline .assistant-name {
  overflow-wrap: anywhere;
  max-width: calc(100% - 32px);
  font-weight: 600;
}
.turn .byline .muted {
  font-size: 12px;
  color: var(--neutral-99);
}
.hello {
  display: block;
  width: fit-content;
  max-width: 100%;
  white-space: nowrap;
  font-size: clamp(12px, 4.5vw, 26px);
  font-weight: 600;
  line-height: 1.3;
  text-align: center;
}
.assistant .muted {
  color: var(--neutral-aa);
  font-size: 13px;
}
.choices {
  --icon-filter: var(--icon-monochrome-filter);
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
  width: min(300px, 100%);
  max-width: 100%;
  flex-shrink: 0;
}
.assistant .pill,
.sheet {
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-12);
}
.assistant .choices button {
  box-sizing: border-box;
  justify-content: flex-start;
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  border: 1px solid var(--neutral-29);
  background: color-mix(in srgb, var(--surface-panel) 35%, transparent);
  border-radius: var(--radius-pill);
  font-size: 13px;
  font-weight: 400;
  color: var(--neutral-dd);
  text-align: left;
  white-space: normal;
}
.assistant .choices button:is(:hover, :focus-visible) {
  background: var(--neutral-33);
}
.assistant .pill {
  display: inline-flex;
  margin: 8px 8px 0 0;
  padding: 5px 12px;
  font-size: 13px;
  border-radius: var(--radius-pill);
}
.sheet .heading {
  width: 100%;
  font-weight: 600;
  padding: 12px 0;
}
.log-frame {
  position: relative;
  display: flex;
  flex-direction: column;
}
.assistant-jump-latest {
  position: absolute;
  inset-block-end: 4px;
  inset-inline-start: 50%;
  z-index: 1;
  transform: translateX(-50%);
}
.log {
  margin-bottom: 12px;
}
.column {
  box-sizing: border-box;
  width: var(--chat-column-width);
  max-width: 100%;
  padding-inline: var(--chat-column-padding);
  padding-block: 18px 12px;
  margin: 0 auto;
}
.turn {
  padding: 16px 0 24px;
  font-size: 15px;
  line-height: 1.75;
  color: var(--neutral-e8);
}
.turn :deep(.answer) {
  margin: 8px 0 12px;
}
.turn :deep(.task-progress-status .answer) {
  margin: 0;
}
.turn-knowledge-actions {
  display: flex;
  justify-content: flex-end;
}
.turn :deep(.feature + .task-progress .task-progress-status) {
  margin-inline-end: 17px;
}
.mine,
.sheet {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.mine {
  -webkit-user-select: text;
  user-select: text;
  line-height: 1.75;
  width: fit-content;
  max-width: 85%;
  margin: 0 0 20px auto;
  padding: 10px 15px;
  border-radius: var(--radius-18);
}
.mine:not(.liquid-glass) {
  background: var(--surface-raised);
}

.shade {
  position: absolute;
  inset: 0;
  background: var(--overlay-0007);
  display: grid;
  place-items: center;
  z-index: 31;
}
.sheet {
  width: min(430px, 92%);
  box-sizing: border-box;
  padding: 16px 22px 24px;
  gap: 10px;
  max-height: 90%;
  overflow: auto;
  background: var(--surface-raised);
  line-height: 1.7;
}
.sheet > * {
  flex-shrink: 0;
}
.sheet .close {
  margin-left: auto;
  font-weight: 400;
  font-size: 24px;
  padding: 0 8px;
}
.assistant-notice {
  display: flex;
  align-items: center;
  align-self: center;
  gap: 8px;
  width: calc(100% - 32px);
  max-width: var(--chat-column-width, 780px);
  box-sizing: border-box;
  padding: 5px 10px;
  margin: 0 0 8px;
  border: 1px solid var(--neutral-29);
  border-radius: var(--radius-12);
  color: var(--text-error);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.assistant-notice text {
  flex: 1;
  min-width: 0;
}
.assistant .assistant-notice button {
  flex: none;
  padding: 6px;
}
@media (max-width: 640px) {
  .column {
    padding-inline: 18px;
  }
}
@media (max-width: 360px) {
  .empty {
    padding-inline: 8px;
  }
  .assistant .choices button {
    gap: 5px;
    padding-inline: 7px;
    font-size: 12px;
  }
}
@media (max-height: 520px) {
  .empty {
    justify-content: flex-start;
  }
  .hero {
    display: none;
  }
}
</style>
