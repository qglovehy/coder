<script setup lang="ts">
import {
  computed,
  inject,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
} from 'vue'
import AppIcon from './AppIcon.vue'
import AppInput from './AppInput.vue'
import TaskModelPicker from './TaskModelPicker.vue'
import TiptapSurface from './TiptapSurface.vue'
import RichTextPreview from './RichTextPreview.vue'
import colorPresets from './richTextColorPresets.json'
import {
  openImageTaskKey,
  useRichTextFormat,
} from '@/composables/useRichTextFormat'
// #ifdef H5
import AttachmentPreview from './AttachmentPreview.vue'
import ImageCopyMenu from './ImageCopyMenu.vue'

const imagePreview = ref('')
const copyMenu = ref<InstanceType<typeof ImageCopyMenu>>()
// #endif
const openImageTask = inject(openImageTaskKey)
import { richTextFormatRequirementsLimit } from '@coder/protocol/richText'
import type {
  RichTextAction,
  RichTextCommand,
  RichTextImage,
  RichTextImageStorage,
  RichTextState,
} from './richTextEditor'

const props = withDefaults(
  defineProps<{
    initialMarkdown: string
    label: string
    placeholder?: string
    readonly?: boolean
    preview?: boolean
    previewMarkdown?: string
    disabled?: boolean
    images?: Record<string, RichTextImage>
    allowImages?: boolean
    formatImageStorage?: RichTextImageStorage
    allowFileDrop?: boolean
    maxlength?: number
    preferredFormatModel?: string
    saveShortcut?: boolean
    saveDisabled?: boolean
  }>(),
  {
    placeholder: '',
    previewMarkdown: undefined,
    images: () => ({}),
    formatImageStorage: undefined,
    maxlength: -1,
    preferredFormatModel: '',
  },
)
const emit = defineEmits<{
  change: [markdown: string]
  link: [url: string]
  pickImages: []
  pasteImages: [files: File[]]
  dropFiles: [files: File[]]
  ready: []
  save: []
}>()
const initialMarkdown = props.initialMarkdown
const markdown = ref(initialMarkdown)
const showPreview = computed(() => props.readonly || props.preview)
const editorRoot = ref<HTMLElement | { $el: HTMLElement }>()

// #ifdef H5
let dropListeners: AbortController | undefined

onMounted(() => {
  const root = editorRoot.value

  if (!root) {
    return
  }
  const element = '$el' in root ? root.$el : root

  dropListeners = new AbortController()
  const options = { capture: true, signal: dropListeners.signal }

  // uni-view normalizes drag events and can omit the original DataTransfer.
  element.addEventListener('dragover', (event) => {
    if (!props.allowFileDrop || !event.dataTransfer?.types.includes('Files')) {
      return
    }

    event.preventDefault()

    event.dataTransfer.dropEffect = showPreview.value || props.disabled ? 'none' : 'copy'
  }, options)

  element.addEventListener('drop', (event) => {
    const files = Array.from(event.dataTransfer?.files ?? [])

    if (!props.allowFileDrop || !files.length) {
      return
    }

    event.preventDefault()

    // Keep ProseMirror from handling the same file drop as document content.
    event.stopPropagation()

    if (!showPreview.value && !props.disabled) {
      emit('dropFiles', files)
    }
  }, options)
})

onBeforeUnmount(() => dropListeners?.abort())
// #endif

const toolbar = [
  ['undo', '↶', '撤销'],
  ['redo', '↷', '重做'],
  ['paragraph', '¶', '正文'],
  ['heading2', 'H2', '二级标题'],
  ['heading3', 'H3', '三级标题'],
  ['bold', 'B', '粗体'],
  ['italic', 'I', '斜体'],
  ['underline', 'U', '下划线'],
  ['strike', 'S', '删除线'],
  ['textColor', 'A', '字体颜色'],
  ['backgroundColor', 'A', '文字背景色'],
  ['bulletList', '•≡', '无序列表'],
  ['orderedList', '1≡', '有序列表'],
  ['blockquote', '❝', '引用'],
  ['code', '</>', '行内代码'],
  ['codeBlock', '{ }', '代码块'],
  ['horizontalRule', '━', '分隔线'],
  ['link', '', '插入链接'],
  ['image', '', '添加图片'],
  ['table', '', '插入表格'],
] as const
const tableToolbar = [
  ['addRow', '增加行'],
  ['addColumn', '增加列'],
  ['deleteRow', '删除行'],
  ['deleteColumn', '删除列'],
  ['deleteTable', '删除表格'],
] as const
const icons = { link: 'link', image: 'picture', table: 'table' }
const ready = ref(false)
const command = shallowRef<RichTextCommand>()
const state = shallowRef<RichTextState>()
const linkOpen = ref(false)
const linkUrl = ref('')
const linkError = ref(false)
const colorAction = ref<'textColor' | 'backgroundColor'>()
const options = computed(() => ({
  initialMarkdown,
  label: props.label,
  placeholder: props.placeholder,
  readonly: showPreview.value,
  disabled: props.disabled,
  images: props.images,
  imagePaste: props.allowImages,
  formatImages: Boolean(props.formatImageStorage),
  maxlength: props.maxlength,
  saveShortcut: props.saveShortcut,
  saveDisabled:
    props.saveDisabled || props.disabled || Boolean(formatPreview.value),
}))
const toolsDisabled = computed(
  () =>
    !ready.value ||
    props.disabled ||
    showPreview.value ||
    Boolean(formatPreview.value),
)
const {
  settingsOpen: formatSettingsOpen,
  loadingModels,
  formatting,
  processingImages,
  checkingImageTask,
  taskSession,
  preview: formatPreview,
  error: formatError,
  selected: formatModel,
  models: formatModels,
  modelId: formatModelId,
  agent: formatAgent,
  effort,
  requirements,
  selectEffort,
  selectModel,
  toggleSettings: toggleFormatSettings,
  refreshModels: refreshFormatModels,
  start: startFormat,
  receive: receiveFormat,
  confirmPreview,
  discardPreview,
} = useRichTextFormat(
  () => props.preferredFormatModel,
  dispatch,
  () => props.readonly ? undefined : props.formatImageStorage,
  updateMarkdown,
)
const hasRequirements = computed(() => !!requirements.value.trim())
const formatPreviewImages = computed(() => ({
  ...props.images,
  ...Object.fromEntries(
    Object.entries(formatPreview.value?.images ?? {}).map(([source, file]) => [
      source,
      { src: 'data:' + file.mime + ';base64,' + file.data, label: file.name },
    ]),
  ),
}))
const formatSettingsDisabled = computed(
  () => toolsDisabled.value || formatting.value,
)
const formatDisabled = computed(
  () =>
    formatSettingsDisabled.value ||
    loadingModels.value ||
    (!state.value?.hasText &&
      !(
        props.formatImageStorage &&
        hasRequirements.value &&
        Object.keys(props.images).length
      )),
)

/** Store the extra formatting instructions from the cross-platform textarea.
 * @param event Input event and current textarea value.
 */
function updateRequirements(event: Event) {
  requirements.value =
    (
      (event as CustomEvent<{ value: string }>).detail?.value ??
      (event.target as HTMLTextAreaElement)?.value ??
      ''
    ).slice(0, richTextFormatRequirementsLimit)
}

/** Forward a command to the editor view, including asynchronous format results.
 * @param action Editor command.
 * @param value Optional command payload.
 */
function dispatch(
  action: RichTextCommand['action'],
  value?: RichTextCommand['value'],
) {
  command.value = {
    action,
    value,
    sequence: (command.value?.sequence ?? 0) + 1,
  }
}

/** Send a formatting action while preserving the editor selection.
 * @param action Editor toolbar action.
 * @param value Link URL or image references when applicable.
 */
function execute(action: RichTextAction, value?: string | string[]) {
  if (!toolsDisabled.value) {
    dispatch(action, value)
  }
}

/** Open an input or dispatch a formatting command.
 * @param action Selected toolbar action.
 */
function select(action: RichTextAction) {
  if (action === 'textColor' || action === 'backgroundColor') {
    linkOpen.value = false

    colorAction.value = colorAction.value === action ? undefined : action

    return
  }

  colorAction.value = undefined

  if (action === 'link') {
    linkUrl.value = state.value?.link || ''

    linkError.value = false

    linkOpen.value = !linkOpen.value
  } else if (action === 'image') {
    emit('pickImages')
  } else {
    execute(action)
  }
}

/** Apply or reset the active color on the current selection.
 * @param color Selected hex color or an empty string to reset.
 */
function applyColor(color: string) {
  if (colorAction.value) {
    execute(colorAction.value, color)

    colorAction.value = undefined
  }
}

/** Validate the web address and apply the link to the current selection. */
function submitLink() {
  const url = linkUrl.value.trim()

  if (
    !new RegExp('^https?:\\/\\/[^\\s/?#]+(?:[/?#][^\\s]*)?$', 'i').test(url)
  ) {
    linkError.value = true

    return
  }

  execute('link', url)

  linkOpen.value = false
}

/** Remove the current link and dismiss the form. */
function removeLink() {
  execute('unlink')

  linkOpen.value = false
}

/** Enable editor actions once the surface has mounted. */
function markReady() {
  ready.value = true

  emit('ready')
}

/** Keep the reading view in sync with the mounted editor's draft.
 * @param value Markdown emitted by the editor.
 */
function updateMarkdown(value: string) {
  markdown.value = value

  emit('change', value)
}

/** Insert application-provided image references at the active selection.
 * @param sources Image references returned by the caller.
 */
function insertImages(sources: string[]) {
  if (sources.length) {
    execute('image', sources)
  }
}

/** Open a rendered image at full size.
 * @param src Resolved picture URL.
 */
function previewImage(src: string) {
  // #ifdef H5
  if (typeof document !== 'undefined') {
    imagePreview.value = src

    return
  }

  // #endif
  uni.previewImage({ urls: [src] })
}

/** Open the clipboard action only for images inside the editor.
 * @param event Browser context-menu event.
 */
function copyContext(event: MouseEvent) {
  // #ifdef H5
  const target = event.target

  if (target instanceof HTMLImageElement && target.closest('.rich-text-body')) {
    copyMenu.value?.open(event, target.currentSrc || target.src)
  }
  // #endif
}

defineExpose({ insertImages })
</script>

<template>
  <view
    ref="editorRoot"
    class="app-rich-text-editor"
    :class="{ 'rich-text-editable workspace-surface': !showPreview }"
    @contextmenu="copyContext"
  >
    <view
      v-if="!showPreview"
      class="workspace-surface-layer"
      aria-hidden="true"
    />
    <!-- #ifdef H5 || APP-PLUS -->
    <view
      v-show="!showPreview && !formatPreview"
      class="rich-text-toolbar"
      role="group"
      aria-label="正文格式"
    >
      <button
        class="rich-text-tool rich-text-ai workspace-surface-control"
        hover-class="none"
        role="button"
        :loading="formatting"
        :aria-busy="formatting"
        :aria-disabled="formatDisabled"
        :tabindex="formatDisabled ? -1 : 0"
        :disabled="formatDisabled"
        @mousedown.prevent
        @click="startFormat"
        @keydown.enter.prevent="!formatDisabled && startFormat()"
        @keydown.space.prevent="!formatDisabled && startFormat()"
      >
        {{
          formatting
            ? processingImages
              ? '小R 正在处理生图任务…'
              : checkingImageTask
                ? '正在查看生图任务…'
                : '正在格式化…'
            : formatError
              ? '重试 AI 格式化'
              : 'AI 格式化'
        }}
      </button>
      <button
        v-if="processingImages && taskSession && openImageTask"
        class="rich-text-tool"
        hover-class="none"
        @click="openImageTask(taskSession)"
      >
        查看小R任务
      </button>
      <button
        class="rich-text-tool rich-text-ai-settings"
        :class="{ 'has-requirements': hasRequirements }"
        hover-class="none"
        role="button"
        aria-label="AI 格式化设置"
        data-tooltip="AI 格式化设置"
        :aria-expanded="formatSettingsOpen"
        :aria-disabled="formatSettingsDisabled"
        :tabindex="formatSettingsDisabled ? -1 : 0"
        :disabled="formatSettingsDisabled"
        @mousedown.prevent
        @click="toggleFormatSettings"
        @keydown.enter.prevent="
          !formatSettingsDisabled && toggleFormatSettings()
        "
        @keydown.space.prevent="
          !formatSettingsDisabled && toggleFormatSettings()
        "
      >
        <view class="rich-text-settings-icon" aria-hidden="true" />
      </button>
      <template v-for="[action, symbol, name] in toolbar" :key="action">
        <button
          v-if="action !== 'image' || allowImages"
          class="rich-text-tool"
          role="button"
          :class="[action, { active: state?.active.includes(action) }]"
          :aria-label="name"
          :data-tooltip="name"
          :aria-expanded="
            action === 'textColor' || action === 'backgroundColor'
              ? colorAction === action
              : undefined
          "
          :tabindex="
            !toolsDisabled &&
            (action === 'textColor' || action === 'backgroundColor')
              ? 0
              : undefined
          "
          :style="
            action === 'textColor' || action === 'backgroundColor'
              ? { '--editor-tool-color': state?.[action] }
              : undefined
          "
          :disabled="
            toolsDisabled ||
            (action === 'undo' && !state?.undo) ||
            (action === 'redo' && !state?.redo)
          "
          hover-class="none"
          @mousedown.prevent
          @click="select(action)"
          @keydown.enter.prevent="!toolsDisabled && select(action)"
          @keydown.space.prevent="!toolsDisabled && select(action)"
        >
          <text v-if="symbol">{{ symbol }}</text>
          <AppIcon
            v-else
            :name="icons[action as keyof typeof icons]"
            :size="16"
            svg
          />
        </button>
      </template>
      <view v-if="formatSettingsOpen" class="rich-text-extra">
        <TaskModelPicker
          label="格式化模型"
          :model="formatModelId"
          :models="formatModels"
          :effort="effort"
          :agent="formatAgent"
          :loading="loadingModels"
          :disabled="toolsDisabled || formatting"
          @model="selectModel"
          @effort="selectEffort"
          @agent="formatAgent = $event"
          @refresh="refreshFormatModels"
        />
        <text v-if="loadingModels" role="status">正在读取模型…</text>
        <text v-else-if="!formatModel && !formatError" role="status"
          >请先配置可用的文本模型</text
        >
        <view class="rich-text-requirements">
          <view class="rich-text-requirements-label">
            <text>格式化特殊要求</text>
            <text
              >{{ requirements.length }} /
              {{ richTextFormatRequirementsLimit }}</text
            >
          </view>
          <textarea
            class="rich-text-requirements-input"
            aria-label="格式化特殊要求"
            :value="requirements"
            :maxlength="richTextFormatRequirementsLimit"
            :disabled="toolsDisabled || formatting"
            :placeholder="
              formatImageStorage
                ? '例如：参考第 1 张图生成两张相似的新图，或给正文配三张图'
                : '例如：按主题归并，保留原句'
            "
            @input="updateRequirements"
          />
        </view>
      </view>
      <text
        v-if="formatError"
        class="rich-text-extra error-text"
        role="alert"
        >{{ formatError }}</text
      >
      <view
        v-if="colorAction"
        class="rich-text-extra rich-text-colors"
        role="group"
        :aria-label="
          colorAction === 'textColor' ? '字体颜色选项' : '文字背景色选项'
        "
      >
        <button
          v-for="{ label: name, value: color } in colorPresets[colorAction]"
          :key="color"
          class="rich-text-tool"
          role="button"
          :class="{ active: state?.[colorAction] === color }"
          :disabled="toolsDisabled"
          :aria-disabled="toolsDisabled"
          :tabindex="toolsDisabled ? -1 : 0"
          :aria-label="name"
          :data-tooltip="name"
          :aria-pressed="state?.[colorAction] === color"
          hover-class="none"
          @mousedown.prevent
          @click="applyColor(color)"
          @keydown.enter.prevent="applyColor(color)"
          @keydown.space.prevent="applyColor(color)"
        >
          <text class="rich-text-swatch" :style="{ backgroundColor: color }" />
        </button>
        <button
          class="rich-text-tool"
          hover-class="none"
          role="button"
          :disabled="toolsDisabled"
          :aria-disabled="toolsDisabled"
          :tabindex="toolsDisabled ? -1 : 0"
          @mousedown.prevent
          @click="applyColor('')"
          @keydown.enter.prevent="applyColor('')"
          @keydown.space.prevent="applyColor('')"
        >
          默认色
        </button>
      </view>
      <button
        v-if="state?.image"
        class="rich-text-tool"
        role="button"
        :tabindex="toolsDisabled ? -1 : 0"
        aria-label="移除图片"
        :disabled="toolsDisabled"
        @mousedown.prevent
        @click="execute('deleteSelection')"
      >
        <AppIcon name="close" :size="16" svg />
      </button>
      <view v-if="state?.table" class="rich-text-extra">
        <button
          v-for="[action, name] in tableToolbar"
          :key="action"
          class="rich-text-tool"
          :disabled="toolsDisabled"
          @mousedown.prevent
          @click="execute(action)"
        >
          {{ name }}
        </button>
      </view>
      <view v-if="linkOpen" class="rich-text-extra rich-text-link">
        <AppInput
          v-model="linkUrl"
          label="网页地址"
          placeholder="https://"
          :disabled="toolsDisabled"
          @confirm="submitLink"
        />
        <button
          class="secondary-button"
          :disabled="toolsDisabled || !linkUrl.trim()"
          @click="submitLink"
        >
          插入
        </button>
        <button
          v-if="state?.link"
          class="secondary-button"
          :disabled="toolsDisabled"
          @click="removeLink"
        >
          移除链接
        </button>
        <text v-if="linkError" class="error-text" role="alert"
          >请输入以 http:// 或 https:// 开头的网页地址</text
        >
      </view>
    </view>
    <view
      v-if="formatPreview && !showPreview"
      class="rich-text-toolbar"
      role="group"
      aria-label="格式化预览"
    >
      <text class="rich-text-extra" role="status"
        >预览格式化后的正文和图片</text
      >
      <button
        class="rich-text-tool rich-text-ai"
        :disabled="disabled || formatting"
        @click="confirmPreview"
      >
        应用到正文
      </button>
      <button
        class="rich-text-tool rich-text-ai"
        :disabled="formatting"
        @click="discardPreview"
      >
        取消预览
      </button>
    </view>
    <TiptapSurface
      v-if="!readonly || ready"
      v-show="!showPreview && !formatPreview"
      class="rich-text-body"
      :options="options"
      :command="command"
      @ready="markReady"
      @state="state = $event"
      @format="receiveFormat"
      @change="updateMarkdown"
      @paste-images="emit('pasteImages', $event)"
      @link="emit('link', $event)"
      @preview-image="previewImage"
      @save="emit('save')"
    />
    <!-- #endif -->
    <!-- #ifdef MP-WEIXIN -->
    <slot v-if="!showPreview" name="fallback">
      <textarea
        class="rich-text-fallback"
        :value="initialMarkdown"
        :aria-label="label"
        :placeholder="placeholder"
        :disabled="disabled"
        :maxlength="maxlength"
        @input="
          updateMarkdown(
            ($event as CustomEvent<{ value: string }>).detail.value,
          )
        "
      />
    </slot>
    <!-- #endif -->
    <view
      v-if="showPreview || formatPreview"
      class="rich-text-body rich-text-preview-body"
    >
      <RichTextPreview
        :source="
          showPreview
            ? (previewMarkdown ?? markdown)
            : (formatPreview?.markdown ?? markdown)
        "
        :images="showPreview ? images : formatPreviewImages"
        @link="emit('link', $event)"
      />
    </view>
    <slot name="attachments" />
    <!-- #ifdef H5 -->
    <AttachmentPreview
      v-if="imagePreview"
      :source="imagePreview"
      name="正文图片"
      @close="imagePreview = ''"
    />
    <ImageCopyMenu ref="copyMenu" />
    <!-- #endif -->
  </view>
</template>

<style scoped>
.app-rich-text-editor {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.rich-text-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  flex: none;
  position: relative;
  z-index: 1;
  gap: 3px;
  padding: 4px var(--rich-text-padding-inline, 0px) 10px;
}
.rich-text-body {
  min-height: 0;
  max-height: var(--rich-text-body-max-height, max(12rem, 55vh));
  overflow-y: auto;
  overscroll-behavior-y: contain;
}
.rich-text-preview-body {
  padding-block-start: 4px;
}
.rich-text-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  min-height: 32px;
  padding: 0 7px;
  color: var(--neutral-dd);
  font-size: 13px;
}
.rich-text-tool.active {
  background: var(--theme-option-selected);
}
.rich-text-tool:disabled {
  opacity: 0.45;
}
.rich-text-tool.bold {
  font-weight: 700;
}
.rich-text-tool.italic {
  font-style: italic;
}
.rich-text-tool.underline {
  text-decoration: underline;
}
.rich-text-tool.strike {
  text-decoration: line-through;
}
.rich-text-tool.rich-text-ai {
  padding-inline: 9px;
  border-radius: var(--radius-6);
  gap: 4px;
  white-space: nowrap;
}
.rich-text-tool.rich-text-ai.workspace-surface-control:is(:disabled, [disabled]) {
  --button-disabled-background: var(--liquid-glass-texture, none)
    var(--liquid-glass-fill, transparent);
}
.rich-text-tool.rich-text-ai-settings {
  margin-inline-end: 4px;
}
.rich-text-settings-icon {
  width: 15px;
  height: 15px;
  background: currentColor;
  mask: url('/static/icons/settings.svg') center / contain no-repeat;
}
.rich-text-ai-settings.has-requirements .rich-text-settings-icon {
  background-color: var(--control-accent);
}
.rich-text-tool.textColor text {
  font-weight: 600;
  border-bottom: 2px solid var(--editor-tool-color, currentColor);
}
.rich-text-tool.backgroundColor text {
  padding-inline: 3px;
  border-radius: var(--radius-2);
  background: var(--editor-tool-color, var(--theme-option-selected));
}
.rich-text-swatch {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: var(--radius-4);
}
.rich-text-extra {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  flex-basis: 100%;
  gap: 4px;
}
.rich-text-requirements {
  flex: 1 0 100%;
  min-width: 0;
  display: grid;
  gap: 4px;
}
.rich-text-requirements-label {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: var(--neutral-aa);
  font-size: 12px;
}
.rich-text-requirements-input {
  box-sizing: border-box;
  width: 100%;
  height: 64px;
  padding: 6px 9px;
  background: var(--surface-input);
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-8);
  color: inherit;
  font: inherit;
}
.rich-text-fallback {
  box-sizing: border-box;
  width: 100%;
  min-height: var(--rich-text-body-min-height, 5em);
  padding-inline: var(--rich-text-padding-inline, 0px);
  color: inherit;
  font: inherit;
}
.rich-text-link :deep(.app-input) {
  flex: 1 0 min(220px, 100%);
}
.rich-text-link .error-text {
  width: 100%;
}
</style>
