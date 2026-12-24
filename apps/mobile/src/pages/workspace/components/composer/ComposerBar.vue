<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
// #ifdef APP-PLUS
import { onUpdated } from 'vue'
// #endif
import type {
  RemoteModelCatalogEntry,
  RemoteSkill,
  RemoteContextUsage,
  RemoteQueuedPrompt,
  RemotePermissionMode,
} from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'
import ModelControls from '@/components/ModelControls.vue'
import type { ModelPickerOption } from '@/services/taskModelPicker'
import PermissionControl from './PermissionControl.vue'
import ComposerAttachmentMenu from './ComposerAttachmentMenu.vue'
import ContextRing from './ContextRing.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import SkillMenu from './SkillMenu.vue'
import { useComposerInput } from '@/composables/useComposerInput'
import AttachmentStrip from '@/components/AttachmentStrip.vue'
import AttachmentPreview from '@/components/AttachmentPreview.vue'
import type { AttachmentDraft } from '@/composables/useAttachments'
import { useSpeechInput } from '@/composables/useSpeechInput'
import PromptQueue from './PromptQueue.vue'
import QueueSteerAllButton from './QueueSteerAllButton.vue'
import {
  canSteerQueuedPrompt,
  type QueuedPrompt,
} from '@/composables/usePromptQueue'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import type { useScreenshotSuggestion } from '@/composables/useScreenshotSuggestion'
import ScreenshotSuggestion from './ScreenshotSuggestion.vue'
import SpeechStatus from './SpeechStatus.vue'
import { cliLabel, type CliProvider } from '@/services/cliProfiles'
import type { ApiConnection } from '@coder/protocol/apiConnections'
import { isLongText } from '@/services/longTextAttachment'
import { splitComposerDraft } from '@/services/composerDraft'
import type { SkillReference } from '@coder/protocol/skillReferences'
// #ifdef H5
import { message as notify } from '@/services/message'
import { recordActivity } from '@/services/activityLog'
import {
  captureBrowserTransfer,
  LocalImageTransferError,
  readBrowserClipboardText,
  readBrowserTransfer,
  type BrowserTransfer,
} from '@/services/browserTransfer'
// #endif

interface ComposerProps {
  textOnly?: boolean
  singleScreen?: boolean
  liquidGlass?: boolean
  showSingleScreenDetails?: boolean
  keepLongText?: boolean
  submittingGuidance?: boolean
  canSendInNewThread?: boolean
  placeholder?: string
  screenshot?: ReturnType<typeof useScreenshotSuggestion>
  attachments: AttachmentDraft[]
  captureDisabled?: boolean
  speechDisabled?: boolean
  hideAttachmentMenu?: boolean
  attachmentError: string
  attachmentLoading: boolean
  projectSelectionAvailable?: boolean
  projectPicking?: boolean
  knowledgeScopeLabel?: string
  knowledgeScopeIconOnly?: boolean
  knowledgeScopeEnabled?: boolean
  knowledgeScopeDisabled?: boolean
  context: RemoteContextUsage | null
  canCompact: boolean
  compacting: boolean
  compactHint?: string
  modelValue: string
  busy: boolean
  disabled: boolean
  draftEditable?: boolean
  stopAvailable?: boolean
  stopping: boolean
  sending: boolean
  accessHint?: string
  modelDisabled?: boolean
  modelSaving?: boolean
  modelDefault?: { modelId: string; effort: string; name: string }
  models: ModelPickerOption[]
  modelCatalog?: RemoteModelCatalogEntry[]
  modelCatalogError?: string
  modelCatalogLoading?: boolean
  connections?: ApiConnection[]
  promptChoices?: { id: string; name: string }[]
  promptCategory?: string
  defaultPromptCategory?: string
  promptDisabled?: boolean
  model: string
  effort: string
  fast: boolean
  provider?: CliProvider
  contextAvailable?: boolean
  compactAvailable?: boolean
  history: string[]
  skills: RemoteSkill[]
  skillsAvailable?: boolean
  skillsLoading: boolean
  skillsError: string
  speechAvailable?: boolean
  speechContext: string
  queuedPrompts: QueuedPrompt[]
  remotePrompts?: RemoteQueuedPrompt[]
  remoteQueueSending?: boolean
  newThreadSending?: ReadonlySet<string>
  queueSending: boolean
  steeringAll?: boolean
  queueAvailable?: boolean
  canSteer: boolean
  permissionMode?: RemotePermissionMode
  permissionAvailable?: boolean
  permissionAskAvailable?: boolean
  permissionBusy?: boolean
  permissionDisabled?: boolean
  executionLocked?: boolean
}

const props = withDefaults(defineProps<ComposerProps>(), {
  stopAvailable: false,
  accessHint: '',
  captureDisabled: undefined,
  modelDisabled: undefined,
  speechDisabled: undefined,
})
const emit = defineEmits<{
  chooseKnowledgeScope: []
  selectProject: []
  pickAttachment: [kind: 'image' | 'file']
  removeAttachment: [key: string]
  addFiles: [files: File[]]
  'update:modelValue': [value: string]
  convertText: [value: string, complete: (converted: boolean) => void]
  model: [id: string]
  catalogModel: [provider: CliProvider, id?: string]
  refreshModelCatalog: []
  selectPrompt: [id: string]
  managePrompts: []
  permission: [mode: RemotePermissionMode]
  effort: [value: string]
  fast: [enabled: boolean]
  resetModelSettings: []
  send: []
  access: []
  steer: []
  stop: []
  loadSkills: [forceReload?: boolean]
  compact: []
  sendQueued: [id: string]
  steerAllQueued: []
  removeQueued: [id: string]
  editQueued: [id: string]
  moveQueued: [id: string, targetId: string]
  sendInNewThread: [id: string]
  retryRemote: [id: string]
  removeRemote: [id: string]
  editRemote: [id: string]
  steerRemote: [id: string]
  moveRemote: [id: string, targetId: string]
  layoutChange: []
  dismissDetails: []
}>()

// #ifdef APP-PLUS
onUpdated(() => {
  if (props.singleScreen) {
    emit('layoutChange')
  }
})
// #endif

const nativeFocus = ref(false)
const editorFocused = ref(false)
const nativeInputRevision = ref(0)
const minInputHeight = 34
const maxInputHeight = 160
const nativeInputHeight = ref(minInputHeight)
const attachmentMenu = ref<InstanceType<typeof ComposerAttachmentMenu>>()
const modelControls = ref<InstanceType<typeof ModelControls> | null>(null)
const permissionControl = ref<InstanceType<typeof PermissionControl> | null>(
  null,
)
const contextControl = ref<InstanceType<typeof ContextRing> | null>(null)
const preview = ref('')
const previewName = ref('')
const dragging = ref(false)
const composer = ref<HTMLElement | { $el: HTMLElement } | null>(null)
const importingFiles = ref(false)
const readingClipboardText = ref(false)
const captureUnavailable = computed(() =>
  props.singleScreen
    ? (props.captureDisabled ?? props.disabled)
    : props.disabled,
)
const speechUnavailable = computed(
  () => props.speechDisabled ?? (captureUnavailable.value || props.sending),
)
const attachmentBusy = computed(
  () =>
    props.attachmentLoading ||
    importingFiles.value ||
    readingClipboardText.value,
)
const sendAfterSpeech = ref(false)
let composerDisposed = false

onBeforeUnmount(() => {
  composerDisposed = true

  sendAfterSpeech.value = false
})
const queueEntries = computed(() => {
  const remote = props.remotePrompts || []
  const acceptedIds = new Set(remote.map((entry) => entry.id))

  return [
    ...remote.map((entry) => ({ ...entry, remote: true })),
    ...props.queuedPrompts
      .filter((entry) => !acceptedIds.has(entry.id))
      .map((entry) => ({ ...entry, remote: false })),
  ]
})
const showSteerAll = computed(
  () =>
    queueEntries.value.length > 1 &&
    props.busy &&
    (props.steeringAll ||
      (props.canSteer && queueEntries.value.some(canSteerQueuedPrompt))),
)
const steerAllDisabled = computed(
  () =>
    props.disabled ||
    props.sending ||
    attachmentBusy.value ||
    props.queueSending ||
    props.remoteQueueSending === true ||
    props.steeringAll === true,
)

/** 对电脑队列直接引导或继续，未同步的本地草稿使用原提交逻辑。
 * @param id 待处理队列标识。
 */
function sendQueued(id: string) {
  if (props.remotePrompts?.some((entry) => entry.id === id)) {
    if (props.busy) {
      emit('steerRemote', id)
    } else {
      emit('retryRemote', id)
    }
  } else {
    emit('sendQueued', id)
  }
}

/** 按条目归属删除待发送内容。
 * @param id 要删除的队列标识。
 */
function removeQueued(id: string) {
  if (props.remotePrompts?.some((entry) => entry.id === id)) {
    emit('removeRemote', id)
  } else {
    emit('removeQueued', id)
  }
}

/** 按条目归属打开电脑编辑框或恢复本地完整草稿。
 * @param id 要编辑的队列标识。
 */
function editQueued(id: string) {
  if (props.remotePrompts?.some((entry) => entry.id === id)) {
    emit('editRemote', id)
  } else {
    emit('editQueued', id)
  }
}

/** 按条目归属更新电脑持久队列或本机未提交队列的顺序。
 * @param id 要移动的队列标识。
 * @param targetId 点击时的相邻条目。
 */
function moveQueued(id: string, targetId: string) {
  if (props.remotePrompts?.some((entry) => entry.id === id)) {
    emit('moveRemote', id, targetId)
  } else {
    emit('moveQueued', id, targetId)
  }
}

/** 展示选择中的图片大图。
 * @param key 本地附件标识。
 */
function previewAttachment(key: string) {
  const file = props.attachments.find((item) => item.key === key)

  if (file?.preview) {
    preview.value = file.preview

    previewName.value = file.name
  }
}

/** 接收图文粘贴，事件未暴露文字时独立读取系统剪贴板。
 * @param event 浏览器剪贴板事件。
 */
function onPaste(event: ClipboardEvent) {
  if (props.textOnly || props.submittingGuidance) {
    return
  }
  // #ifdef H5
  const transfer = captureBrowserTransfer(event.clipboardData)
  const text = event.clipboardData?.getData('text/plain') || ''
  const target =
    event.target &&
    typeof event.target === 'object' &&
    'value' in event.target &&
    'selectionStart' in event.target &&
    'selectionEnd' in event.target
      ? (event.target as HTMLTextAreaElement)
      : null

  if (
    !captureUnavailable.value &&
    !props.sending &&
    !attachmentBusy.value &&
    text
  ) {
    const draft = target?.value ?? editorDraft.value.text
    const start = target?.selectionStart ?? draft.length
    const end = target?.selectionEnd ?? start
    const value = draft.slice(0, start) + text + draft.slice(end)

    if (!props.keepLongText && isLongText(value)) {
      event.preventDefault()

      editText(value)

      if (transfer.files.length || transfer.images.length) {
        void importBrowserFiles(transfer)
      }

      return
    }
  }

  if (
    !captureUnavailable.value &&
    !props.sending &&
    !attachmentBusy.value &&
    (transfer.files.length || transfer.images.length)
  ) {
    // 事件已有文字时保留原生粘贴；Chromium 的文件列表可能隐藏 text/plain。
    if (!event.clipboardData?.getData('text/plain')) {
      event.preventDefault()

      if (target) {
        void importClipboardText(readBrowserClipboardText(), target)
      }
    }

    void importBrowserFiles(transfer)
  }
  // #endif
}

/** 接收桌面文件拖拽，拖放目标留在输入区域。
 * @param event 浏览器拖放事件。
 */
function onDrop(event: DragEvent) {
  // #ifdef H5
  event.preventDefault()

  dragging.value = false

  if (
    !props.submittingGuidance &&
    !captureUnavailable.value &&
    !props.sending &&
    !attachmentBusy.value
  ) {
    void importBrowserFiles(captureBrowserTransfer(event.dataTransfer))
  }
  // #endif
}

// #ifdef H5
let dropTarget: HTMLElement | undefined
let transferRevision = 0
let transferDisposed = false

/** 录音状态没有文本框时接收页面上的附件粘贴。
 * @param event 浏览器剪贴板事件。
 */
function onSpeechPaste(event: ClipboardEvent) {
  if (
    event.defaultPrevented ||
    props.textOnly ||
    props.submittingGuidance ||
    captureUnavailable.value ||
    props.sending ||
    attachmentBusy.value ||
    (event.target as Element | null)?.closest?.(
      'input, textarea, [contenteditable]:not([contenteditable="false"])',
    )
  ) {
    return
  }

  const transfer = captureBrowserTransfer(event.clipboardData)

  if (transfer.files.length || transfer.images.length) {
    event.preventDefault()

    void importBrowserFiles(transfer)
  }
}

/** 接收原生拖动事件，允许浏览器把文件放入输入区域。
 * @param event 浏览器拖动事件。
 */
function onDragOver(event: DragEvent) {
  event.preventDefault()

  dragging.value =
    !props.submittingGuidance &&
    !captureUnavailable.value &&
    !props.sending &&
    !attachmentBusy.value

  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = dragging.value ? 'copy' : 'none'
  }
}

/** 离开整个输入区域时移除拖入状态。
 * @param event 浏览器离开拖放区域的事件。
 */
function onDragLeave(event: DragEvent) {
  if (
    !(event.relatedTarget instanceof Node) ||
    !dropTarget?.contains(event.relatedTarget)
  ) {
    dragging.value = false
  }
}

onMounted(() => {
  const root = composer.value

  dropTarget = props.textOnly
    ? undefined
    : root && '$el' in root
      ? root.$el
      : root || undefined

  // uni-view 的事件转换会丢失 dataTransfer，直接订阅 DOM 以保留系统文件。
  dropTarget?.addEventListener('dragover', onDragOver)

  dropTarget?.addEventListener('dragleave', onDragLeave)

  dropTarget?.addEventListener('drop', onDrop)

  if (speech.listening.value) {
    dropTarget?.ownerDocument.addEventListener('paste', onSpeechPaste)
  }
})

watch(
  () => props.speechContext,
  () => {
    transferRevision++
  },
)

onBeforeUnmount(() => {
  transferDisposed = true

  dropTarget?.removeEventListener('dragover', onDragOver)

  dropTarget?.removeEventListener('dragleave', onDragLeave)

  dropTarget?.removeEventListener('drop', onDrop)

  dropTarget?.ownerDocument.removeEventListener('paste', onSpeechPaste)

  dropTarget = undefined
})

/** 把独立读取的文字插入原选区，异步期间发生编辑或切换会话时不覆盖草稿。
 * @param pending 在用户粘贴事件内立即发起的文字读取。
 * @param target 本次粘贴的输入框，用于捕获原选区和写回文字。
 */
async function importClipboardText(
  pending: Promise<string>,
  target: HTMLTextAreaElement,
) {
  const revision = transferRevision
  const originalDraft = props.modelValue
  const draft = target.value
  const start = target.selectionStart
  const end = target.selectionEnd

  readingClipboardText.value = true

  try {
    const originalText = await pending
    const text = originalText.replace(new RegExp('\\r\\n?', 'g'), '\n')

    if (!text || transferDisposed || revision !== transferRevision) {
      return
    }

    if (
      captureUnavailable.value ||
      props.sending ||
      props.modelValue !== originalDraft ||
      target.value !== draft ||
      target.selectionStart !== start ||
      target.selectionEnd !== end
    ) {
      throw new Error('输入内容或选区已变化，剪贴板文字未插入，请重新粘贴文字')
    }
    const next = draft.slice(0, start) + originalText + draft.slice(end)

    if (!props.textOnly && !props.keepLongText && isLongText(next)) {
      editText(next)

      return
    }
    const available = Math.max(0, 50000 - (draft.length - (end - start)))

    target.setRangeText(text.slice(0, available), start, end, 'end')

    editText(target.value)
  } catch (error) {
    if (!transferDisposed && revision === transferRevision) {
      notify.warning(
        error instanceof Error
          ? error.message
          : '剪贴板文字读取失败，请单独复制文字粘贴',
      )
    }
  } finally {
    readingClipboardText.value = false
  }
}

/** 异步读取拖入图片，本地路径仅记录日志，其他失败提示，切换会话后不串入旧附件。
 * @param transfer 在事件中已同步捕获的拖放或剪贴板数据。
 */
async function importBrowserFiles(transfer: BrowserTransfer) {
  const revision = transferRevision

  importingFiles.value = true

  try {
    const files = await readBrowserTransfer(transfer)

    if (transferDisposed || revision !== transferRevision) {
      return
    }

    if (captureUnavailable.value || props.sending) {
      throw new Error('会话或发送状态已变化，图片未添加，请重新拖入')
    }

    emit('addFiles', files)
  } catch (error) {
    if (transferDisposed || revision !== transferRevision) {
      return
    }

    if (error instanceof LocalImageTransferError) {
      recordActivity(
        'client.feedback',
        { type: 'warning', message: error.message },
        'warn',
      )

      return
    }

    notify.warning(
      error instanceof Error
        ? error.message
        : '拖入图片读取失败，请保存后重新拖入',
    )
  } finally {
    importingFiles.value = false
  }
}
// #endif

/** 原生端外接键盘由捕获阶段统一处理，避免框架再次触发确认。
 * @param event 输入区域的键盘事件。
 */
function onNativeKeydown(event: KeyboardEvent) {
  input.onKeydown(event)

  if (event.key === 'Enter') {
    event.stopPropagation()
  }
}

/** 阻止原生 textarea 在键盘抬起时重复确认，Shift 回车保留默认换行。
 * @param event 输入区域的键盘抬起事件。
 */
function onNativeKeyup(event: KeyboardEvent) {
  if (event.key === 'Enter') {
    event.stopPropagation()
  }
}

/** 处理软键盘发送按钮，上传和重复提交期间不发送。 */
function confirmSend() {
  if (!props.disabled && !props.sending && !attachmentBusy.value) {
    requestSend()
  }
}
const textarea = ref<HTMLTextAreaElement | null>(null)
const editorDraft = computed(() => splitComposerDraft(props.modelValue))

/** 让长内容进入附件区，转换结果同步确认，失败时保留原文。
 * @param value 由输入、剪贴板、历史或语音产生的完整文本。
 */
function updateText(value: string) {
  const draft = splitComposerDraft(value)

  if (props.textOnly || props.keepLongText || !isLongText(draft.text)) {
    emit('update:modelValue', value)

    return
  }
  let handled = false

  emit('convertText', value, (converted) => {
    handled = true

    emit('update:modelValue', converted ? draft.prefix : value)

    if (converted) {
      nativeInputRevision.value++

      nativeInputHeight.value = minInputHeight

      // #ifdef H5
      if (textarea.value) {
        textarea.value.value = ''

        textarea.value.style.height = minInputHeight + 'px'
      }
      // #endif
    }
  })

  if (!handled) {
    emit('update:modelValue', value)
  }
}

const input = useComposerInput({
  text: () => props.modelValue,
  editableText: () => editorDraft.value.text,
  history: () => props.history,
  skills: () => props.skills,
  disabled: () =>
    (props.disabled && !props.accessHint) ||
    props.sending ||
    attachmentBusy.value ||
    sendAfterSpeech.value,
  update: updateText,
  send: requestSend,
  busy: () => props.busy || props.submittingGuidance === true,
  steer: () => (props.accessHint ? emit('access') : emit('steer')),
  canCompact: () => props.canCompact,
  compactAvailable: () => props.compactAvailable !== false,
  skillsAvailable: () => props.skillsAvailable !== false,
  canSteer: () => props.canSteer,
  compact: () => emit('compact'),
  loadSkills: () => emit('loadSkills', true),
})

/** 显示输入区焦点状态，并恢复技能菜单。 */
function focusEditor() {
  editorFocused.value = true

  input.focus()
}

/** 清除输入区焦点状态和原生聚焦请求。 */
function blurEditor() {
  editorFocused.value = false

  nativeFocus.value = false
}

const skillPosition = usePopoverPosition(input.menuVisible, 360)
const speech = useSpeechInput({
  disabled: () => !props.speechAvailable || speechUnavailable.value,
  context: () => props.speechContext,
  append: (text) => {
    const draft = editorDraft.value.text
    const next =
      draft + (draft && !new RegExp('\\s$').test(draft) ? '\n' : '') + text

    editText(next)
  },
})
const speechMultiline = ref(false)
const composerMultiline = computed(() =>
  speech.listening.value ? speechMultiline.value : nativeInputHeight.value > 38,
)

watch(speech.listening, () => {
  speechMultiline.value = false
})

const hasDraftContent = computed(
  () => !!props.modelValue.trim() || !!props.attachments.length,
)
const hasSubmitContent = computed(
  () =>
    hasDraftContent.value ||
    (speech.listening.value && !!speech.partial.value.trim()),
)
const submitUnavailable = computed(
  () =>
    props.disabled ||
    props.sending ||
    attachmentBusy.value ||
    (props.busy && props.queueAvailable === false),
)
const submitDisabled = computed(
  () =>
    submitUnavailable.value || sendAfterSpeech.value || !hasSubmitContent.value,
)
const submitLoading = computed(() => sendAfterSpeech.value || props.sending)
const showStop = computed(
  () =>
    !sendAfterSpeech.value &&
    !props.sending &&
    ((props.busy && !hasSubmitContent.value) ||
      (props.stopAvailable &&
        (!hasSubmitContent.value ||
          (props.disabled && !props.submittingGuidance)))),
)
const actionDisabled = computed(() =>
  showStop.value
    ? props.stopping
    : props.accessHint
      ? props.sending || attachmentBusy.value
      : submitDisabled.value || submitLoading.value,
)
const actionLabel = computed(() => {
  if (showStop.value) {
    return '停止任务'
  }

  if (submitLoading.value) {
    return '正在发送任务'
  }

  if (props.accessHint) {
    return props.accessHint + '，打开模型与接入'
  }

  if (props.submittingGuidance) {
    return '引导小R'
  }

  if (props.busy) {
    return props.queueAvailable === false
      ? '等待当前任务结束后发送'
      : '加入待发送列表'
  }

  return '发送任务'
})
const screenshotUnavailable = computed(
  () =>
    props.textOnly ||
    captureUnavailable.value ||
    attachmentBusy.value ||
    props.sending,
)
const screenshotSendUnavailable = computed(
  () =>
    screenshotUnavailable.value ||
    submitUnavailable.value ||
    sendAfterSpeech.value ||
    props.submittingGuidance,
)

/** 添加截图后，复用当前草稿的发送流程。 */
async function sendScreenshot() {
  if (screenshotSendUnavailable.value || !props.screenshot?.add()) {
    return
  }
  const context = props.speechContext

  await nextTick()

  if (
    !composerDisposed &&
    context === props.speechContext &&
    !screenshotSendUnavailable.value
  ) {
    requestSend()
  }
}

/** 允许录音期间手动结束，附件读取完成后才开启下一轮。 */
function toggleSpeech() {
  if (
    speech.listening.value ||
    (!attachmentBusy.value && !sendAfterSpeech.value)
  ) {
    speech.toggle()
  }
}

/** 发送识别中的内容时，先结束本轮识别，再提交最终草稿。 */
function requestSend() {
  if (props.accessHint) {
    emit('access')

    return
  }

  if (submitDisabled.value) {
    return
  }

  if (speech.listening.value) {
    const context = props.speechContext

    sendAfterSpeech.value = true

    speech.stop(async (completed) => {
      await nextTick()

      if (
        completed &&
        sendAfterSpeech.value &&
        context === props.speechContext &&
        props.speechAvailable &&
        !speechUnavailable.value &&
        !submitUnavailable.value &&
        hasDraftContent.value
      ) {
        emit('send')
      }

      sendAfterSpeech.value = false
    })

    return
  }

  emit('send')
}

// #ifdef H5
watch(
  speech.listening,
  (listening) => {
    if (listening) {
      dropTarget?.ownerDocument.addEventListener('paste', onSpeechPaste)
    } else {
      dropTarget?.ownerDocument.removeEventListener('paste', onSpeechPaste)
    }
  },
  { flush: 'sync' },
)
// #endif

// #ifdef H5
/** 用当前宽度测量草稿。空白时保持单行，避免占位文字参与测量。 */
function resizeBrowserInput() {
  const editor = textarea.value

  if (!editor) {
    return
  }

  editor.style.height = props.singleScreen ? '0px' : 'auto'

  nativeInputHeight.value =
    props.singleScreen && !editorDraft.value.text
      ? minInputHeight
      : Math.max(minInputHeight, Math.min(maxInputHeight, editor.scrollHeight))

  editor.style.height = nativeInputHeight.value + 'px'
}

watch(
  [textarea, () => props.singleScreen, () => editorDraft.value.text],
  resizeBrowserInput,
  { flush: 'post' },
)

watch(textarea, (editor, _previous, onCleanup) => {
  if (!editor || typeof ResizeObserver === 'undefined') {
    return
  }
  let width = editor.getBoundingClientRect().width
  const observer = new ResizeObserver(() => {
    const nextWidth = editor.getBoundingClientRect().width

    if (nextWidth !== width) {
      width = nextWidth

      if (width > 0) {
        resizeBrowserInput()
      }
    }
  })

  observer.observe(editor, { box: 'border-box' })

  onCleanup(() => observer.disconnect())
})
// #endif

// #ifndef H5
watch(
  () => editorDraft.value.text,
  (text) => {
    if (!text) {
      nativeInputHeight.value = minInputHeight
    }
  },
)
// #endif

/** 选择技能后把光标恢复到输入框末尾。
 * @param skill 当前项目技能目录中的选择项。
 */
async function chooseSkill(skill: RemoteSkill) {
  input.choose(skill)

  await focusInput()
}

/** 移除所选技能，保留草稿中的其余内容。
 * @param reference 要移除的技能在当前草稿中的位置。
 */
async function removeSkill(reference: SkillReference) {
  const draft = props.modelValue
  const end = reference.end + (draft[reference.end] === ' ' ? 1 : 0)

  input.update(draft.slice(0, reference.start) + draft.slice(end))

  await focusInput()
}

/** 将编辑后的正文和已选技能合并为可发送的草稿。
 * @param value 输入框中的正文。
 * @param composing 是否仍在输入法组词。
 */
function editText(value: string, composing = false) {
  const draft = editorDraft.value.prefix + value

  if (composing) {
    emit('update:modelValue', draft)

    return
  }

  input.update(draft)
}

/** 聚焦主输入框，重新编辑和技能选择均将光标恢复到末尾。 */
async function focusInput() {
  nativeFocus.value = false

  await nextTick()

  // #ifdef H5
  textarea.value?.focus()

  textarea.value?.setSelectionRange(
    textarea.value.value.length,
    textarea.value.value.length,
  )

  // #endif
  // #ifndef H5
  nativeFocus.value = true
  // #endif
}

/** 回填排队草稿后重建原生输入控件，避免复用控件的延迟同步留下空值。 */
async function restoreInput() {
  nativeInputRevision.value++

  await focusInput()
}

/** 按文本实际高度扩展输入框，超过上限后使用 textarea 内部滚动。
 * @param event uni-app textarea 的行数和内容高度事件。
 */
function onLineChange(event: Event) {
  const detail = (event as CustomEvent<{ height: number; lineCount?: number }>)
    .detail
  const height = detail?.height

  if (typeof height === 'number' && Number.isFinite(height)) {
    nativeInputHeight.value =
      props.singleScreen && (!editorDraft.value.text || detail?.lineCount === 1)
        ? minInputHeight
        : Math.max(minInputHeight, Math.min(maxInputHeight, height))
  }
}

/** 顶部操作和侧栏接管交互时收起输入区菜单，保留草稿和录音状态。 */
function dismissMenus() {
  attachmentMenu.value?.dismiss()

  input.menuVisible.value = false

  modelControls.value?.dismiss()

  permissionControl.value?.dismiss()

  contextControl.value?.dismiss()
}

defineExpose({
  focusInput,
  restoreInput,
  dismissMenus,
  toggleSpeech,
  listening: speech.listening,
  showSteerAll,
  steerAllDisabled,
})

/**
 * 更新输入草稿。
 * @param event uni-app textarea 输入事件。
 */
function onInput(event: Event) {
  const detail = (
    event as CustomEvent<{ value: string; isComposing?: boolean }>
  ).detail
  const value =
    detail?.value ?? (event.target as HTMLTextAreaElement)?.value ?? ''

  editText(value, (event as InputEvent).isComposing || detail?.isComposing)
}
</script>

<template>
  <view
    class="composer-wrap"
    :class="{
      'single-screen-composer': singleScreen,
      'single-screen-composer-more-open':
        singleScreen && showSingleScreenDetails,
    }"
  >
    <text v-if="accessHint" class="composer-access-notice" role="status">
      {{ accessHint }}
    </text>
    <AttachmentStrip
      v-if="singleScreen"
      class="single-screen-attachments"
      :files="attachments"
      :removable="!sending"
      @remove="emit('removeAttachment', $event)"
      @preview="previewAttachment"
    />

    <QueueSteerAllButton
      v-if="showSteerAll && !singleScreen"
      class="composer-steer-all"
      :disabled="steerAllDisabled"
      :sending="steeringAll"
      @send="emit('steerAllQueued')"
    />

    <PromptQueue
      :entries="queueEntries"
      :busy="busy"
      :disabled="disabled || sending || attachmentBusy"
      :sending="queueSending || remoteQueueSending === true"
      :steering-all="steeringAll"
      :can-steer="canSteer"
      :can-send-in-new-thread="canSendInNewThread"
      :new-thread-sending="newThreadSending"
      @send="sendQueued"
      @remove="removeQueued"
      @edit="editQueued"
      @move="moveQueued"
      @send-in-new-thread="emit('sendInNewThread', $event)"
    />

    <view
      ref="composer"
      :class="
        singleScreen
          ? 'single-screen-composer-content'
          : [
              'composer composer-surface',
              {
                'composer-dragging': dragging,
                'composer-speech-active': speech.listening.value,
                'is-focused': editorFocused,
              },
            ]
      "
    >
      <view
        v-if="!singleScreen && editorFocused && !speech.listening.value"
        class="composer-glow"
        aria-hidden="true"
      >
        <view class="composer-glow-ring" />
      </view>

      <AttachmentStrip
        v-if="!singleScreen"
        :files="attachments"
        :removable="!sending"
        @remove="emit('removeAttachment', $event)"
        @preview="previewAttachment"
      />

      <text v-if="attachmentError" class="error-text">{{
        attachmentError
      }}</text>

      <text
        v-if="importingFiles || readingClipboardText"
        class="composer-import-status"
        role="status"
        >正在读取粘贴或拖入的内容…</text
      >

      <text v-if="screenshot?.error.value" class="error-text" role="alert">{{
        screenshot.error.value
      }}</text>

      <text v-if="speech.error.value" class="error-text" role="alert">{{
        speech.error.value
      }}</text>

      <SkillMenu
        :style="skillPosition.style.value"
        :visible="input.menuVisible.value"
        :skills="input.matches.value"
        :loading="skillsLoading"
        :error="skillsError"
        :active-index="input.activeIndex.value"
        @select="chooseSkill"
        @retry="emit('loadSkills', true)"
      />

      <view
        v-if="screenshot?.suggestion.value && !textOnly"
        class="composer-screenshot"
      >
        <ScreenshotSuggestion
          :source="screenshot.suggestion.value.preview"
          :name="screenshot.suggestion.value.name"
          :disabled="screenshotUnavailable"
          :send-disabled="screenshotSendUnavailable"
          :queue="busy && queueAvailable !== false"
          @add="screenshot.add"
          @send="sendScreenshot"
          @dismiss="screenshot.dismiss"
        />
      </view>

      <view
        class="composer-input-surface"
        :class="{
          'composer composer-surface': singleScreen,
          'composer-glass-enabled': singleScreen && liquidGlass,
          'composer-dragging': singleScreen && dragging,
          'composer-speech-active': singleScreen && speech.listening.value,
          'is-focused': singleScreen && editorFocused,
          'composer-more-open': singleScreen && showSingleScreenDetails,
          'composer-multiline': singleScreen && composerMultiline,
        }"
      >
        <view
          v-if="singleScreen && liquidGlass"
          class="liquid-glass composer-glass"
          aria-hidden="true"
        />
        <view
          v-if="singleScreen && !speech.listening.value"
          class="composer-glow"
          aria-hidden="true"
        >
          <view class="composer-glow-ring" />
        </view>

        <view class="composer-editor">
          <view v-if="editorDraft.references.length" class="composer-skills">
            <view
              v-for="reference in editorDraft.references"
              :key="reference.start"
              class="composer-skill"
            >
              <text class="composer-skill-name">${{ reference.name }}</text>

              <button
                hover-class="none"
                class="composer-skill-remove"
                :aria-label="'移除技能 ' + reference.name"
                :disabled="
                  (disabled && !draftEditable) || sending || attachmentBusy
                "
                @click="removeSkill(reference)"
              >
                <AppIcon name="close" :size="12" />
              </button>
            </view>
          </view>

          <SpeechStatus
            v-if="speech.listening.value"
            :draft="editorDraft.text"
            :partial="speech.partial.value"
            :seconds="speech.seconds.value"
            :volume="speech.volume.value"
            @multiline="speechMultiline = $event"
          />

          <template v-else>
            <!-- H5 使用直接受控的 textarea，避免 uni 输入同步的 100ms 防抖影响历史快捷键。 -->
            <!-- #ifdef H5 -->
            <component
              :is="'textarea'"
              :id="skillPosition.anchorId"
              ref="textarea"
              class="composer-input"
              :value="editorDraft.text"
              :placeholder="
                placeholder ||
                '随心输入，让 ' + cliLabel(provider || 'codex') + ' 开始工作'
              "
              :disabled="disabled && !draftEditable"
              :rows="singleScreen ? 1 : 2"
              :aria-label="singleScreen ? '任务输入' : undefined"
              @input="onInput"
              @focus="focusEditor"
              @blur="blurEditor"
              @keydown="input.onKeydown"
              @paste="onPaste"
              @compositionend="onInput"
            />
            <!-- #endif -->

            <!-- #ifndef H5 -->
            <view
              @keydown.capture="onNativeKeydown"
              @keyup.capture="onNativeKeyup"
            >
              <textarea
                :id="skillPosition.anchorId"
                :key="nativeInputRevision"
                class="composer-input"
                :value="editorDraft.text"
                :disabled="disabled && !draftEditable"
                :focus="nativeFocus"
                :maxlength="-1"
                :style="{ height: nativeInputHeight + 'px' }"
                :auto-height="false"
                :adjust-position="false"
                confirm-type="send"
                :confirm-hold="true"
                :placeholder="
                  placeholder ||
                  '随心输入，让 ' + cliLabel(provider || 'codex') + ' 开始工作'
                "
                placeholder-style="color: var(--neutral-88); font-size: 14px;"
                @input="onInput"
                @confirm="confirmSend"
                @linechange="onLineChange"
                @focus="focusEditor"
                @blur="blurEditor"
              />
            </view>
            <!-- #endif -->
          </template>
        </view>

        <view class="composer-toolbar">
          <view
            v-if="!singleScreen || showSingleScreenDetails"
            :id="singleScreen ? 'omni-more-panel' : undefined"
            class="composer-options"
            :class="{ 'single-screen-details workspace-surface': singleScreen }"
            :role="singleScreen ? 'region' : undefined"
            :aria-label="singleScreen ? '会话设置' : undefined"
          >
            <view
              v-if="singleScreen"
              class="workspace-surface-layer"
              aria-hidden="true"
            />
            <view class="composer-actions">
              <slot name="actions" />
              <ComposerAttachmentMenu
                v-if="
                  !singleScreen &&
                  !hideAttachmentMenu &&
                  !textOnly &&
                  !submittingGuidance
                "
                ref="attachmentMenu"
                :disabled="disabled || sending || attachmentBusy"
                :project-available="projectSelectionAvailable"
                :busy="sending || attachmentBusy"
                :project-picking="projectPicking"
                @pick="emit('pickAttachment', $event)"
                @project="emit('selectProject')"
              />

              <text v-if="singleScreen" class="omni-option-label"
                >会话权限</text
              >
              <PermissionControl
                v-if="!textOnly && permissionMode"
                ref="permissionControl"
                :mode="permissionMode"
                :show-caption="singleScreen"
                :available="permissionAvailable"
                :ask-available="permissionAskAvailable"
                :busy="permissionBusy"
                :disabled="disabled || busy || sending || permissionDisabled"
                @change="emit('permission', $event)"
              />
              <slot v-else-if="singleScreen" name="single-screen-permission">
                <text class="omni-option-value">尚未开启会话</text>
              </slot>

              <button
                v-if="!singleScreen && knowledgeScopeLabel"
                role="button"
                class="icon-button knowledge-scope-trigger"
                :class="{
                  'knowledge-scope-enabled': knowledgeScopeEnabled,
                  'knowledge-scope-icon-only': knowledgeScopeIconOnly,
                }"
                hover-class="none"
                :disabled="knowledgeScopeDisabled"
                :aria-label="'会话知识库 · ' + knowledgeScopeLabel"
                :data-tooltip="'会话知识库 · ' + knowledgeScopeLabel"
                aria-haspopup="dialog"
                @click="emit('chooseKnowledgeScope')"
              >
                <view class="scope-book-icon" aria-hidden="true" />
                <text v-if="!knowledgeScopeIconOnly">知识库</text>
              </button>
            </view>

            <view class="model-controls">
              <view
                v-if="singleScreen && knowledgeScopeLabel"
                class="composer-option-row"
              >
                <text class="omni-option-label">会话知识库</text>
                <AppSwitch
                  :model-value="!!knowledgeScopeEnabled"
                  :disabled="knowledgeScopeDisabled"
                  label="会话知识库"
                  @update:model-value="emit('chooseKnowledgeScope')"
                />
              </view>

              <view
                v-if="singleScreen || contextAvailable !== false"
                class="composer-option-row"
              >
                <text v-if="singleScreen" class="omni-option-label"
                  >上下文用量</text
                >
                <ContextRing
                  ref="contextControl"
                  :usage="context"
                  :show-usage="singleScreen"
                  :compacting="compacting"
                  :can-compact="canCompact"
                  :compact-available="compactAvailable"
                  :compact-hint="compactHint"
                  @compact="emit('compact')"
                />
              </view>

              <view class="composer-option-row">
                <text v-if="singleScreen" class="omni-option-label"
                  >模型与参数</text
                >
                <ModelControls
                  ref="modelControls"
                  :model-default="modelDefault"
                  :keep-open-on-disable="!!modelDefault && sending"
                  :provider="provider"
                  :models="models"
                  :catalog="modelCatalog"
                  :catalog-error="modelCatalogError"
                  :catalog-loading="modelCatalogLoading"
                  :connections="connections"
                  :prompt-choices="promptChoices"
                  :prompt-category="promptCategory"
                  :default-prompt-category="defaultPromptCategory"
                  :prompt-disabled="promptDisabled"
                  :model="model"
                  :effort="effort"
                  :fast="fast"
                  :busy="busy"
                  :disabled="
                    (modelDisabled ??
                      ((disabled || sending) && !modelSaving)) ||
                    attachmentBusy ||
                    executionLocked === true
                  "
                  @model="emit('model', $event)"
                  @catalog-model="
                    (provider, id) => emit('catalogModel', provider, id)
                  "
                  @refresh-catalog="emit('refreshModelCatalog')"
                  @configure-models="emit('access')"
                  @select-prompt="emit('selectPrompt', $event)"
                  @manage-prompts="emit('managePrompts')"
                  @dismiss-backdrop="singleScreen && emit('dismissDetails')"
                  @effort="emit('effort', $event)"
                  @fast="emit('fast', $event)"
                  @reset="emit('resetModelSettings')"
                />
              </view>

              <button
                v-if="speechAvailable && !singleScreen"
                hover-class="none"
                class="icon-button speech-trigger"
                :class="{ 'speech-active': speech.listening.value }"
                :disabled="
                  !speech.listening.value &&
                  (speechUnavailable || attachmentBusy || sendAfterSpeech)
                "
                :aria-label="
                  speech.listening.value ? '结束录音并转文字' : '语音转文字'
                "
                :aria-pressed="speech.listening.value"
                @click="toggleSpeech"
              >
                <AppIcon name="microphone" :size="18" />
              </button>
            </view>
          </view>

          <button
            hover-class="none"
            class="submit-button"
            :class="{ 'liquid-glass': singleScreen && liquidGlass }"
            :role="singleScreen ? 'button' : undefined"
            :data-omni-keyboard="singleScreen ? '' : undefined"
            :data-tooltip="accessHint || (singleScreen ? '' : undefined)"
            :tabindex="singleScreen && !actionDisabled ? 0 : undefined"
            :aria-disabled="singleScreen ? actionDisabled : undefined"
            :disabled="actionDisabled"
            :aria-label="actionLabel"
            :aria-busy="submitLoading ? 'true' : undefined"
            @click="showStop ? emit('stop') : requestSend()"
          >
            <view
              v-if="submitLoading"
              class="loading-orbit loading-orbit--inline submit-loading"
              aria-hidden="true"
            />
            <AppIcon
              v-if="showStop"
              name="stop"
              :size="submitLoading ? 10 : 20"
            />
            <AppIcon
              v-else-if="!submitLoading"
              :name="accessHint ? 'link' : singleScreen ? 'arrow-up' : 'arrow'"
              :size="singleScreen ? 15 : 21"
            />
          </button>
        </view>
      </view>
    </view>

    <!-- #ifdef H5 -->
    <text v-if="!singleScreen" class="composer-footnote">
      Enter 发送 · Shift + Enter 换行
      <text v-if="canSteer || (busy && queueAvailable !== false)">
        · Ctrl / ⌘ + Enter {{ canSteer ? '引导' : '排队' }}
      </text>
    </text>
    <!-- #endif -->

    <slot v-if="singleScreen" name="directory" />

    <AttachmentPreview
      :source="preview"
      :name="previewName"
      @close="preview = ''"
    />
  </view>
</template>

<style scoped lang="scss">
.composer-access-notice {
  padding-inline: 12px;
  color: var(--omni-muted, var(--neutral-cc));
  font-size: 12px;
  line-height: 1.5;
}
.composer-wrap {
  --composer-queue-inset: var(--omni-queue-inset, 12px);
  flex-shrink: 0;
  width: 100%;
  max-width: var(--chat-column-width, 780px);
  margin: 0 auto;
  padding: 0 var(--chat-column-padding, 34px) 10px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
@media (max-width: 699px) {
  .composer-wrap {
    --composer-queue-inset: var(--omni-queue-inset, 8px);
  }
}
.single-screen-composer .single-screen-attachments {
  --attachment-tile-size: 56px;
  flex-wrap: nowrap;
  gap: 8px;
  padding: 6px var(--composer-queue-inset) 2px;
  overflow: auto hidden;
  scrollbar-width: thin;
}
.single-screen-composer :deep(.prompt-queue) {
  margin-block-end: 0;
  padding-block-end: 2px;
  border-radius: var(--radius-17);
}
.composer-steer-all {
  align-self: flex-end;
  margin-inline-end: var(--composer-queue-inset);
}
.composer {
  position: relative;
  padding: 16px 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 15px;
}
.composer-surface.composer-speech-active {
  border: 0;
  box-shadow: none;
}
.composer-wrap :deep(.prompt-queue) + .composer {
  margin-top: -6px;
}
.composer-screenshot {
  display: flex;
  justify-content: flex-end;
  width: 100%;
  min-width: 0;
}
.composer-input-surface {
  display: flex;
  flex-direction: column;
  gap: 15px;
  min-width: 0;
}
.composer-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.composer-skills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.composer-skill {
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding-left: 7px;
  border: 1px solid var(--neutral-55);
  border-radius: var(--radius-6);
  color: var(--text-link);
  background: var(--surface-dialog);
  font-size: 13px;
}
.composer-skill-name {
  overflow-wrap: anywhere;
}
.composer-skill-remove {
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--neutral-aa);
}
.composer-skill-remove:not(:disabled):hover {
  color: var(--neutral-ee);
}
.composer-input {
  padding: 0;
  resize: none;
  box-sizing: border-box;
  width: 100%;
  min-height: 34px;
  max-height: 160px;
  overflow-y: auto;
  scrollbar-width: none;
  color: var(--neutral-ee);
  font-size: 14px;
  font-family: var(--font-sans);
  line-height: 1.6;
  background: var(--transparent);
  border: none;
  outline: none;
}
.composer-input::placeholder {
  color: var(--neutral-88);
  font: inherit;
}
.composer-input :deep(textarea) {
  scrollbar-width: none;
  border: none;
  outline: none;
  font: inherit;
}
.composer-input::-webkit-scrollbar,
.composer-input :deep(textarea::-webkit-scrollbar) {
  display: none;
  width: 0;
  height: 0;
}
.composer-toolbar {
  flex-wrap: nowrap;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 3px;
}
.composer-options,
.composer-option-row {
  display: contents;
}
.composer-toolbar
  .icon-button.knowledge-scope-trigger:not(.knowledge-scope-icon-only) {
  width: auto;
  gap: 4px;
  padding: 0 6px;
  font-size: 12px;
  white-space: nowrap;
}
.composer-toolbar .icon-button.knowledge-scope-trigger {
  color: var(--neutral-aa);
  transition: color 220ms ease;
}
.composer-toolbar .icon-button.knowledge-scope-trigger:not(:disabled):hover {
  background: transparent;
}
.composer-toolbar .icon-button.knowledge-scope-enabled {
  color: var(--control-accent);
}
.scope-book-icon {
  width: 18px;
  height: 18px;
  background: currentColor;
  mask: url('/static/icons/knowledge.svg') center / contain no-repeat;
}
@media (prefers-reduced-motion: reduce) {
  .composer-toolbar .icon-button.knowledge-scope-trigger {
    transition: none;
  }
}
.composer-actions {
  flex-shrink: 0;
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  margin-inline-end: 5px;
}
.composer-dragging {
  outline: 1px solid var(--focus-ring);
  outline-offset: 2px;
}

.composer-import-status {
  display: block;
  color: var(--neutral-99);
  font-size: 12px;
  line-height: 1.5;
}
.model-controls {
  margin-left: auto;
  max-width: 100%;
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  flex-wrap: nowrap;
  justify-content: flex-end;
}
.speech-trigger {
  flex-shrink: 0;
  margin-right: 4px;
  border-radius: var(--radius-circle);
}
.speech-active {
  background: var(--hover-12);
  box-shadow: 0 0 0 1px var(--focus-ring);
}
.speech-active :deep(.app-icon) {
  filter: var(--icon-active-filter);
}
.submit-button {
  position: relative;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border-radius: var(--radius-circle);
  display: flex;
  align-items: center;
  justify-content: center;
}
.composer-wrap:not(.single-screen-composer) .submit-button {
  background: var(--neutral-ee);
  color: var(--neutral-33);
}
.submit-button :deep(.app-icon) {
  filter: var(--submit-icon-filter, var(--icon-inverse-filter));
}
.submit-button:disabled:not([aria-busy='true']) {
  opacity: 0.3;
}
.submit-button .submit-loading {
  position: absolute;
  width: 18px;
  height: 18px;
  border-color: transparent;
  border-top-color: currentColor;
  border-right-color: currentColor;
}
.composer-footnote {
  text-align: center;
  color: var(--neutral-60);
  font-size: 11px;
}
@media (max-width: 699px) {
  .composer-wrap {
    padding: 0 12px 8px;
  }
  .composer {
    border-radius: var(--radius-18);
    padding: 14px 12px 11px;
  }
  .model-controls {
    flex: 1;
    justify-content: flex-end;
    gap: 0;
  }
  .composer-toolbar {
    gap: 0;
  }
  .composer-actions {
    gap: 2px;
    margin-inline-end: 4px;
  }
  .composer-toolbar .icon-button,
  .composer-toolbar .submit-button {
    width: 32px;
    height: 32px;
  }
  .model-controls :deep(.context-trigger:not(.context-trigger-with-usage)) {
    width: 28px;
    height: 28px;
  }
  .composer-footnote {
    display: none;
  }
}
</style>
