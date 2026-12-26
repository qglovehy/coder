<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  PluginAction,
  PluginAttachment,
  PluginView,
} from '../../plugin-sdk/src/index'
import PluginFields from './PluginFields.vue'
import AppIcon from '@/components/AppIcon.vue'
import AttachmentStrip from '@/components/AttachmentStrip.vue'
import AttachmentPreview from '@/components/AttachmentPreview.vue'
import {
  useAttachments,
  type AttachmentDraft,
} from '@/composables/useAttachments'
import { attachmentLimits } from '@coder/protocol/attachments'
import { fieldValues, formInput, frameDocument } from './view'
// #ifdef H5
import {
  captureBrowserTransfer,
  readBrowserTransfer,
  type BrowserTransfer,
} from '@/services/browserTransfer'
// #endif

defineOptions({ name: 'PluginSurface' })

const props = defineProps<{
  view: PluginView
  busy: boolean
  disabled: boolean
  projectId?: string
  draft?: string
  draftAttachments?: AttachmentDraft[]
  invoke: (action: string, input: Record<string, unknown>) => Promise<unknown>
}>()
const emit = defineEmits<{
  error: [message: string]
  preparing: [value: boolean]
}>()
const submitting = ref(false)
const importing = ref(false)
const previewKey = ref('')
let attachmentRevision = 0
let disposed = false
const values = ref<Record<string, string>>({})
const kept = ref<PluginAttachment[]>([])
const uploadedIds = new Map<string, string>()
const syncedDrafts = ref<AttachmentDraft[]>([])
const excludedDraftKeys = ref<string[]>([])
let draftEdited = false
const {
  files: draftFiles,
  error: draftError,
  addBrowser,
  remove: removeDraft,
  prepare,
  clear: clearDrafts,
} = useAttachments()
const locked = computed(
  () => props.busy || props.disabled || submitting.value || importing.value,
)
const formActions = computed(() =>
  props.view.formLayout === 'inline'
    ? props.view.actions?.filter((action) => action.submitForm !== false)
    : props.view.actions,
)
const navigationActions = computed(() =>
  props.view.formLayout === 'inline'
    ? props.view.actions?.filter((action) => action.submitForm === false)
    : undefined,
)
const previewFile = computed(() =>
  [...syncedDrafts.value, ...draftFiles.value].find(
    (file) => file.key === previewKey.value,
  ),
)
const attachmentFiles = computed(() => [
  ...kept.value.map((file) => ({
    key: file.id,
    name: file.name,
    size: file.size,
    mime: file.mime,
    status: 'ready' as const,
  })),
  ...syncedDrafts.value,
  ...draftFiles.value,
])
const channel =
  'plugin-' + Date.now() + '-' + Math.random().toString(36).slice(2)
const frame = ref<HTMLIFrameElement | null>(null)
const document = computed(() => frameDocument(props.view.html || '', channel))
let customViews = false

// #ifdef H5
customViews = true
// #endif

watch(
  () => props.view.fields,
  (fields) => {
    values.value = fieldValues(fields)

    draftEdited = false

    excludedDraftKeys.value = []

    syncDraftText()
  },
  { immediate: true },
)

/** 更新尚未手动修改的消息，保留用户在定时表单中的独立编辑。 */
function syncDraftText() {
  const key = props.view.composerDraftField

  if (key && props.draft !== undefined && !draftEdited) {
    values.value[key] = props.draft
  }
}

watch(() => [props.draft, props.view.composerDraftField], syncDraftText)

watch(
  () => [
    props.view.composerDraftField,
    props.view.acceptAttachments,
    props.draftAttachments
      ?.filter((file) => !file.removed)
      .map((file) => file.key)
      .join('\n'),
    excludedDraftKeys.value.join('\n'),
  ],
  () => {
    attachmentRevision++

    const previous = new Map(syncedDrafts.value.map((file) => [file.key, file]))

    syncedDrafts.value =
      props.view.composerDraftField && props.view.acceptAttachments
        ? (props.draftAttachments || [])
            .filter(
              (file) =>
                !file.removed && !excludedDraftKeys.value.includes(file.key),
            )
            .map((file) => previous.get(file.key) || { ...file })
        : []

    for (const key of previous.keys()) {
      if (!syncedDrafts.value.some((file) => file.key === key)) {
        uploadedIds.delete(key)
      }
    }
  },
  { immediate: true },
)

/** 更新表单字段，并停止覆盖用户主动编辑的消息。
 * @param key 字段标识。
 * @param value 用户输入。
 */
function changeField(key: string, value: string) {
  values.value[key] = value

  if (key === props.view.composerDraftField) {
    draftEdited = true
  }
}

watch(
  () => (props.view.attachments || []).map((file) => file.id).join('\n'),
  () => {
    attachmentRevision++

    previewKey.value = ''

    kept.value = (props.view.attachments || []).map((file) => ({ ...file }))

    uploadedIds.clear()

    clearDrafts()
  },
  { immediate: true },
)

/** 去掉已保留或刚选择的附件。
 * @param key 附件标识或本地草稿标识。
 */
function removeAttachment(key: string) {
  if (locked.value) {
    return
  }

  if (kept.value.some((file) => file.id === key)) {
    kept.value = kept.value.filter((file) => file.id !== key)

    return
  }

  if (syncedDrafts.value.some((file) => file.key === key)) {
    excludedDraftKeys.value = [...excludedDraftKeys.value, key]

    return
  }

  uploadedIds.delete(key)

  removeDraft(key)
}

/** 接收消息框内的截图或图文粘贴，普通文字继续使用原生粘贴。
 * @param event 浏览器提供的剪贴板事件。
 */
function pasteAttachments(event: ClipboardEvent) {
  // #ifdef H5
  if (!props.view.acceptAttachments || locked.value) {
    return
  }
  const transfer = captureBrowserTransfer(event.clipboardData)

  if (!transfer.files.length && !transfer.images.length) {
    return
  }

  if (!event.clipboardData?.getData('text/plain')) {
    event.preventDefault()
  }

  void importAttachments(transfer)
  // #endif
}

/** 接收拖入消息框的图片和文件，阻止浏览器打开文件。
 * @param event 浏览器提供的拖放事件。
 */
function dropAttachments(event: DragEvent) {
  // #ifdef H5
  event.preventDefault()

  if (props.view.acceptAttachments && !locked.value) {
    void importAttachments(captureBrowserTransfer(event.dataTransfer))
  }
  // #endif
}

// #ifdef H5
/** 复用会话图片读取流程，异步结束时丢弃已离开视图的附件。
 * @param transfer 事件内捕获的文件和图片。
 */
async function importAttachments(transfer: BrowserTransfer) {
  const revision = attachmentRevision

  importing.value = true

  emit('preparing', true)

  try {
    const files = await readBrowserTransfer(transfer)

    if (disposed || revision !== attachmentRevision || props.disabled) {
      return
    }

    addBrowser(files)
  } catch (error) {
    if (!disposed && revision === attachmentRevision) {
      emit('error', (error as Error).message)
    }
  } finally {
    importing.value = false

    if (!disposed) {
      emit('preparing', false)
    }
  }
}
// #endif

/** 上传新文件，并与仍保留的附件合成提交标识。 */
async function collectAttachmentIds() {
  if (!props.projectId) {
    throw new Error('请先打开会话')
  }
  const files = [...syncedDrafts.value, ...draftFiles.value]
  const all = [...kept.value, ...files]

  if (
    all.length > attachmentLimits.count ||
    all.reduce((sum, file) => sum + file.size, 0) > attachmentLimits.totalBytes
  ) {
    throw new Error('最多 8 个附件，总计不超过 50 MB')
  }
  const revision = attachmentRevision
  const pending = files.filter((file) => !uploadedIds.has(file.key))

  if (pending.length) {
    const saved = await prepare(props.projectId, pending)

    if (disposed || revision !== attachmentRevision) {
      throw new Error('附件已变更，请重新提交')
    }

    pending.forEach((file, index) => {
      uploadedIds.set(file.key, saved[index].id)
    })
  }

  return [
    ...kept.value.map((file) => file.id),
    ...files.map((file) => {
      const id = uploadedIds.get(file.key)

      if (!id) {
        throw new Error('附件尚未上传完成')
      }

      return id
    }),
  ]
}

/** 调用表单或卡片操作，失败时保留表单供修正。
 * @param action 插件定义的具名操作。
 * @param form 是否携带当前表单。
 */
async function perform(action: PluginAction, form = false) {
  if (locked.value) {
    return
  }

  submitting.value = true

  emit('preparing', true)

  try {
    const input: Record<string, unknown> = form
      ? formInput(props.view.fields || [], values.value)
      : {}

    if (form && props.view.acceptAttachments) {
      input.attachmentIds = await collectAttachmentIds()
    }

    if (disposed) {
      return
    }

    emit('preparing', false)

    await props.invoke(action.id, { ...input, ...action.input })

    if (form && props.view.acceptAttachments) {
      uploadedIds.clear()

      clearDrafts()
    }
  } catch (error) {
    emit('error', (error as Error).message)
  } finally {
    submitting.value = false

    if (!disposed) {
      emit('preparing', false)
    }
  }
}

/** 仅向当前隔离视图同步展示数据，不传会话授权及连接凭据。 */
function syncFrame() {
  frame.value?.contentWindow?.postMessage(
    { channel, kind: 'state', state: { ...props.view, html: undefined } },
    '*',
  )
}

/** 校验消息来源和通道，插件只能请求自己的具名操作。
 * @param event 隔离 iframe 的消息。
 */
async function receive(event: MessageEvent) {
  if (
    !frame.value ||
    event.source !== frame.value.contentWindow ||
    event.data?.channel !== channel ||
    event.data.kind !== 'invoke'
  ) {
    return
  }
  const { id, action, input } = event.data

  try {
    if (
      props.disabled ||
      props.busy ||
      typeof action !== 'string' ||
      action.length > 100 ||
      !input ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      JSON.stringify(input).length > 100000
    ) {
      throw new Error('插件操作不可用或参数无效')
    }
    const result = await props.invoke(action, input)

    frame.value?.contentWindow?.postMessage(
      { channel, kind: 'result', id, result },
      '*',
    )
  } catch (error) {
    frame.value?.contentWindow?.postMessage(
      { channel, kind: 'result', id, error: (error as Error).message },
      '*',
    )

    emit('error', (error as Error).message)
  }
}

/** 将 ISO 时间按当前设备时区展示，其余正文保持原样。
 * @param text 插件卡片正文。
 */
function cardText(text = '') {
  return new RegExp('^\\d{4}-\\d\\d-\\d\\dT.*Z$').test(text)
    ? new Date(text).toLocaleString()
    : text
}

onMounted(() => {
  // #ifdef H5
  window.addEventListener('message', receive)
  // #endif
})

onBeforeUnmount(() => {
  disposed = true

  emit('preparing', false)

  // #ifdef H5
  window.removeEventListener('message', receive)
  // #endif
})

watch(() => props.view, syncFrame)
</script>

<template>
  <view
    class="plugin-surface"
    :class="{ 'plugin-card-grid': view.cardLayout === 'grid' }"
  >
    <!-- #ifdef H5 -->
    <iframe
      v-if="view.html"
      ref="frame"
      :srcdoc="document"
      :title="view.title"
      sandbox="allow-scripts"
      referrerpolicy="no-referrer"
      class="plugin-frame workspace-surface-control"
      @load="syncFrame"
    />
    <!-- #endif -->

    <text
      v-if="
        view.html && !customViews && !view.fields?.length && !view.cards?.length
      "
      class="plugin-muted"
      >{{ view.fallback || '此插件自定义视图请在网页版打开' }}</text
    >

    <view :class="{ 'plugin-form-inline': view.formLayout === 'inline' }">
      <PluginFields
        :fields="view.fields || []"
        :values="values"
        :disabled="locked"
        @change="changeField"
        @paste="pasteAttachments"
        @drop="dropAttachments"
      >
        <template v-if="view.acceptAttachments" #attachments>
          <AttachmentStrip
            :files="attachmentFiles"
            :removable="!locked"
            @remove="removeAttachment"
            @preview="previewKey = $event"
          />

          <text v-if="draftError" class="plugin-error">{{ draftError }}</text>

          <text v-if="importing" class="plugin-import-status" role="status"
            >正在读取附件…</text
          >
        </template>
      </PluginFields>

      <view
        v-if="
          view.acceptAttachments &&
          !view.fields?.some((field) => field.type === 'textarea')
        "
        class="plugin-attachments"
      >
        <AttachmentStrip
          :files="attachmentFiles"
          :removable="!locked"
          @remove="removeAttachment"
          @preview="previewKey = $event"
        />

        <text v-if="draftError" class="plugin-error">{{ draftError }}</text>
      </view>

      <view
        v-if="formActions?.length"
        class="plugin-actions plugin-form-actions"
      >
        <button
          v-for="action in formActions"
          :key="action.id"
          class="workspace-surface-control"
          hover-class="none"
          :disabled="locked"
          @click="perform(action, action.submitForm !== false)"
        >
          {{ action.label }}
        </button>
      </view>
    </view>

    <view
      v-if="navigationActions?.length"
      class="plugin-actions plugin-form-actions"
    >
      <button
        v-for="action in navigationActions"
        :key="action.id"
        class="workspace-surface-control"
        hover-class="none"
        :disabled="locked"
        @click="perform(action)"
      >
        {{ action.label }}
      </button>
    </view>

    <view
      v-for="card in view.cards || []"
      :key="card.id"
      class="plugin-card"
      :class="{
        'plugin-card-heading-actions':
          card.actionsAlign === 'heading' && card.actions?.length,
      }"
    >
      <button
        v-if="card.disclosure"
        class="plugin-card-head plugin-card-disclosure workspace-surface-control"
        hover-class="none"
        :aria-expanded="!!card.disclosure.content"
        :disabled="locked"
        @click="perform(card.disclosure.action)"
      >
        <text class="plugin-card-title">{{ card.title }}</text>

        <text class="plugin-muted">{{ card.status }}</text>

        <AppIcon
          name="chevron"
          :size="12"
          aria-hidden="true"
          class="plugin-card-chevron"
        />
      </button>

      <view v-else class="plugin-card-head">
        <text class="plugin-card-title">{{ card.title }}</text>

        <text class="plugin-muted">{{ card.status }}</text>
      </view>

      <text v-if="card.text" class="plugin-muted plugin-card-text">{{
        cardText(card.text)
      }}</text>

      <text v-if="card.files?.length" class="plugin-muted">{{
        card.files.map((file) => file.name).join('、')
      }}</text>

      <text v-if="card.error" class="plugin-error">{{ card.error }}</text>

      <view
        v-if="card.actions?.length"
        class="plugin-actions"
        :class="{ 'plugin-form-actions': card.actionsAlign === 'end' }"
      >
        <button
          v-for="action in card.actions"
          :key="action.id"
          class="workspace-surface-control"
          hover-class="none"
          :disabled="locked"
          @click="perform(action)"
        >
          {{ action.label }}
        </button>
      </view>

      <PluginSurface
        v-if="card.disclosure?.content"
        class="plugin-card-content"
        :view="{
          title: card.title,
          fields: card.disclosure.content.fields,
          actions: card.disclosure.content.actions,
          cards: card.disclosure.content.cards,
          formLayout: card.disclosure.content.formLayout,
        }"
        :busy="locked"
        :disabled="disabled"
        :invoke="invoke"
        @error="emit('error', $event)"
        @preparing="emit('preparing', $event)"
      />
    </view>

    <AttachmentPreview
      v-if="previewFile?.preview"
      :source="previewFile.preview"
      :name="previewFile.name"
      @close="previewKey = ''"
    />
  </view>
</template>

<style scoped>
.plugin-surface {
  min-width: 0;
  font-size: 13px;
}
.plugin-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: 10px;
  align-items: start;
}
.plugin-card-grid > :not(.plugin-card) {
  grid-column: 1 / -1;
}
.plugin-card-grid > .plugin-card {
  margin: 0;
}
.plugin-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
}
.plugin-form-actions {
  justify-content: flex-end;
}
.plugin-form-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.plugin-form-inline :deep(.plugin-field) {
  flex: 1;
  flex-direction: row;
  align-items: center;
  min-width: 0;
  margin: 0;
}
.plugin-form-inline :deep(.plugin-label) {
  flex: none;
}
.plugin-form-inline :deep(.plugin-input-wrap) {
  flex: 1;
}
.plugin-form-inline .plugin-form-actions {
  flex: none;
  margin: 0;
}
.plugin-import-status {
  display: block;
  padding: 6px 10px;
  color: var(--neutral-aa);
  font-size: 12px;
}
button {
  margin: 0;
  padding: 5px 10px;
  line-height: 22px;
  border-radius: var(--radius-6);
  color: var(--neutral-ee);
  background: var(--hover-08);
  font-size: 12px;
}
button:disabled {
  opacity: 0.45;
}
.plugin-card {
  padding: 12px 0;
  border-top: 1px solid var(--hover-08);
}
.plugin-card-heading-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px 8px;
}
.plugin-card-heading-actions > .plugin-card-head {
  grid-area: 1 / 1;
  align-items: center;
  margin: 0;
}
.plugin-card-heading-actions > .plugin-actions {
  grid-area: 1 / 2;
  margin: 0;
}
@media (max-width: 480px) {
  .plugin-card-heading-actions > .plugin-actions {
    display: contents;
  }
  .plugin-card-heading-actions > .plugin-actions > button {
    grid-column: 1 / -1;
    order: -1;
    justify-self: end;
  }
  .plugin-card-heading-actions > .plugin-actions > button:first-child {
    grid-area: 1 / 2;
  }
}
.plugin-card-heading-actions > :not(.plugin-card-head):not(.plugin-actions) {
  grid-column: 1 / -1;
}
.plugin-card-heading-actions > .plugin-card-head .plugin-muted {
  flex: none;
}
.plugin-card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}
.plugin-card-title {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  min-width: 0;
  color: var(--neutral-ee);
}
.plugin-card-disclosure {
  align-items: center;
  width: 100%;
  min-height: 44px;
  padding: 5px 0;
  background: var(--transparent);
  text-align: left;
  font-size: inherit;
}
.omni-effects .plugin-card-disclosure {
  padding-inline: 10px;
}
.plugin-card-disclosure:hover {
  background-color: var(--liquid-glass-fill, var(--transparent));
}
.plugin-card-disclosure:focus-visible {
  outline: none;
}
.plugin-card-disclosure:focus-visible .plugin-card-title {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.plugin-card-disclosure .plugin-card-title {
  flex: 1;
}
.plugin-card-chevron {
  flex: none;
}
.plugin-card-disclosure[aria-expanded='true'] .plugin-card-chevron {
  transform: rotate(90deg);
}
.plugin-card-content {
  margin-top: 12px;
}
.plugin-card-content .plugin-card-text {
  display: block;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.plugin-muted {
  color: var(--neutral-aa);
  font-size: 12px;
}
.plugin-error {
  display: block;
  margin-top: 6px;
  color: var(--text-error);
}
.plugin-frame {
  width: 100%;
  height: 320px;
  border: 0;
  background: var(--transparent);
}
</style>
