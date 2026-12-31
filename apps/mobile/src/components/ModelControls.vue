<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import type { RemoteModelCatalogEntry } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'
import MotionPresence from '@/components/MotionPresence.vue'
import { usePopoverPosition } from '@/composables/usePopoverPosition'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import { modelEfforts, defaultModelSettings } from '@/services/modelSettings'
import type { ModelPickerOption } from '@/services/taskModelPicker'
import {
  cliAccountLabel,
  cliConnectionGroup,
  cliConnectionGroupNames,
  cliConnectionIcon,
  cliConnectionLabel,
  type CliProvider,
} from '@/services/cliProfiles'
import {
  isCodexProvider,
  type ApiConnection,
} from '@coder/protocol/apiConnections'
import { effortLabel } from '@/utils/format'
import { useTheme } from '@/composables/useTheme'

const props = withDefaults(
  defineProps<{
    modelDefault?: { modelId: string; effort: string; name: string }
    selectionOnly?: boolean
    selectionEffort?: boolean
    label?: string
    followDefaultLabel?: string
    models: ModelPickerOption[]
    model: string
    effort: string
    fast: boolean
    busy?: boolean
    disabled: boolean
    keepOpenOnDisable?: boolean
    provider?: CliProvider
    catalog?: RemoteModelCatalogEntry[]
    catalogError?: string
    catalogLoading?: boolean
    connections?: ApiConnection[]
    promptChoices?: { id: string; name: string }[]
    promptCategory?: string
    defaultPromptCategory?: string
    promptDisabled?: boolean
    showModelManagement?: boolean
    showPromptManagement?: boolean
  }>(),
  {
    modelDefault: undefined,
    label: '',
    followDefaultLabel: '',
    provider: 'codex',
    catalog: () => [],
    catalogError: '',
    connections: () => [],
    promptChoices: undefined,
    promptCategory: '',
    defaultPromptCategory: '',
    showModelManagement: true,
    showPromptManagement: true,
  },
)
const emit = defineEmits<{
  model: [id: string]
  effort: [value: string]
  fast: [enabled: boolean]
  reset: []
  refreshCatalog: []
  configureModels: []
  catalogModel: [provider: CliProvider, id?: string]
  selectPrompt: [id: string]
  managePrompts: []
  dismissBackdrop: []
}>()
const open = ref(false)
const theme = useTheme()
const centered = computed(() => Boolean(props.selectionOnly))
const position = usePopoverPosition(
  open,
  props.promptChoices ? 440 : 280,
  'above',
  360,
  'absolute',
)
const panelId = position.anchorId + '-panel'
const backdropId = position.anchorId + '-backdrop'
// #ifdef H5
const workspaceOverlay = ref<Element>()

onMounted(() => {
  workspaceOverlay.value =
    document.getElementById(position.anchorId)?.closest('.workspace') ??
    undefined
})

const overlayTarget = computed(() =>
  centered.value && typeof document !== 'undefined'
    ? workspaceOverlay.value || document.body
    : undefined,
)
// #endif
const menuDisabled = computed(
  () => props.disabled && (!props.promptChoices || props.promptDisabled),
)
const defaultPrompt = computed(
  () =>
    props.promptChoices?.find(({ id }) => id === props.defaultPromptCategory)
      ?.name ?? '',
)
const followsDefaultPrompt = computed(() => !props.promptCategory)
const selected = computed(() =>
  props.models.find((item) => item.id === props.model),
)
const hasEmptyOption = computed(() =>
  Boolean(props.selectionOnly && props.followDefaultLabel),
)
const modelOptions = computed(() =>
  props.models.map((item) => {
    const source =
      item.source ?? (props.selectionOnly ? undefined : props.provider)

    return {
      ...item,
      group: item.local
        ? '本地模型'
        : source
          ? cliConnectionGroup(source, props.connections)
          : '',
      icon: item.local ? 'local-model' : source && providerIcon(source),
      sourceLabel: item.sourceLabel || (source && providerLabel(source)),
    }
  }),
)
// 失效的选择不再显示内部接入标识，由用户明确选择下一次使用的模型。
const selectedName = computed(
  () =>
    selected.value?.displayName ||
    selected.value?.name ||
    (!props.model && props.followDefaultLabel) ||
    (props.catalogLoading ? '正在检查模型…' : '未选择模型'),
)
const selectedLabel = computed(() =>
  selectedName.value.replace(
    new RegExp('^DeepSeek[- ]+(V[\\d.]+)[- ]*', 'i'),
    '$1 ',
  ),
)
const selectedPromptLabel = computed(() =>
  props.promptCategory
    ? props.promptChoices?.find(({ id }) => id === props.promptCategory)
        ?.name || '智能体不可用'
    : defaultPrompt.value,
)
const efforts = computed(() =>
  props.selectionOnly && !props.selectionEffort
    ? []
    : modelEfforts(selected.value),
)
const otherCatalogs = computed(() =>
  (props.catalog || []).filter(
    (entry) =>
      entry.dormant ||
      (entry.provider !== props.provider &&
        (!entry.authentication || entry.authentication === 'authenticated')),
  ),
)
const modelGroups = computed(() =>
  [...cliConnectionGroupNames, '']
    .map((label) => ({
      label,
      options: modelOptions.value.filter(({ group }) => group === label),
      catalogs: otherCatalogs.value.filter(
        ({ provider }) =>
          cliConnectionGroup(provider, props.connections) === label,
      ),
    }))
    .filter(({ options, catalogs }) => options.length || catalogs.length),
)
const unavailableCatalogs = computed(() =>
  props.catalog.filter(
    (entry) =>
      entry.provider !== props.provider &&
      entry.authentication &&
      entry.authentication !== 'authenticated' &&
      entry.error,
  ),
)
const sliderMax = 1000
const dragPosition = ref<number | null>(null)
const dragging = ref(false)
const effortIndex = computed(() =>
  Math.max(0, efforts.value.indexOf(props.effort)),
)
const sliderPosition = computed(
  () =>
    dragPosition.value ??
    Math.round(
      (effortIndex.value / Math.max(1, efforts.value.length - 1)) * sliderMax,
    ),
)
const previewEffort = computed(
  () =>
    efforts.value[
      Math.round(
        (sliderPosition.value / sliderMax) * (efforts.value.length - 1),
      )
    ] || props.effort,
)
const defaults = computed(
  () =>
    props.modelDefault ?? defaultModelSettings(props.models, props.provider),
)
const defaultAvailable = computed(() => Boolean(defaults.value))
const defaultDescription = computed(() =>
  props.modelDefault || !isCodexProvider(props.provider)
    ? (defaults.value?.name || '默认模型') +
      (defaults.value?.effort
        ? ' · ' + effortLabel(defaults.value.effort)
        : '') +
      (props.models.find((model) => model.id === defaults.value?.modelId)
        ?.fastServiceTier
        ? ' · 普通速度'
        : '')
    : 'GPT-6.1 Sol · 高 · 普通速度',
)
const isDefault = computed(
  () =>
    props.model === defaults.value?.modelId &&
    props.effort === defaults.value?.effort &&
    !props.fast,
)

// 遮罩由点击事件关闭，以便同时通知父面板。
useOutsideDismiss(
  open,
  '#' + position.anchorId + ', #' + panelId + ', #' + backdropId,
)

watch([menuDisabled, () => props.keepOpenOnDisable], ([disabled, keepOpen]) => {
  if (disabled && !keepOpen) {
    open.value = false
  }
})

watch([open, () => props.model, () => props.disabled], () => {
  dragPosition.value = null

  dragging.value = false
})

/** 打开模型下拉并刷新已登录接入的真实模型目录。 */
function toggle() {
  open.value = !open.value

  if (open.value) {
    emit('refreshCatalog')
  }
}

/** 页面切换操作区域时释放模型菜单和关闭遮罩。 */
function dismiss() {
  open.value = false
}

/** 关闭模型面板并通知包含它的面板。 */
function dismissFromBackdrop() {
  dismiss()

  emit('dismissBackdrop')
}

/** Close the model menu before Escape reaches the surrounding panel.
 * @param event Keyboard event from the model menu.
 */
function dismissOnEscape(event: KeyboardEvent) {
  if (open.value) {
    event.stopPropagation()

    dismiss()
  }
}

/** 打开智能体设置并释放当前弹层。 */
function managePrompts() {
  dismiss()

  emit('managePrompts')
}

/** Close the picker before opening the model connection settings. */
function configureModels() {
  dismiss()

  emit('configureModels')
}

/** 保存当前会话的智能体选择后收起弹层。
 * @param id 选中的分类标识，空串跟随默认。
 */
function selectPrompt(id: string) {
  if (!props.promptDisabled) {
    emit('selectPrompt', id)

    dismiss()
  }
}

defineExpose({ dismiss })

/** 读取模型来源名称，区分不同接入提供的同名模型。
 * @param provider 模型所属接入。
 */
function providerLabel(provider: CliProvider) {
  return cliConnectionLabel(provider, props.connections)
}

/** 使用已有品牌图标标记模型来源。
 * @param provider 模型所属接入。
 */
function providerIcon(provider: CliProvider) {
  return cliConnectionIcon(provider, props.connections)
}

/** 跨接入直接选中模型后收起下拉，等待电脑确认。
 * @param provider 模型所属接入。
 * @param id 模型真实标识，省略时启动所选接入。
 */
function selectCatalogModel(provider: CliProvider, id?: string) {
  if (props.disabled) {
    return
  }

  open.value = false

  emit('catalogModel', provider, id)
}

/** 直接选择模型，并保留同一面板中的强度控制。
 * @param id 真实模型标识。
 */
function selectModel(id: string) {
  if (props.disabled) {
    return
  }

  emit('model', id)

  if (props.selectionOnly && !props.selectionEffort && !props.promptChoices) {
    dismiss()
  }
}

/** 恢复用户指定的默认模型、强度与普通速度。 */
function reset() {
  if (!props.disabled && defaultAvailable.value) {
    emit('reset')
  }
}

/** 应用滑块档位，只提交当前模型真实支持的强度。
 * @param index 从低到高的离散强度下标。
 */
function selectEffort(index: number) {
  if (props.disabled || !Number.isFinite(index)) {
    return
  }
  const value =
    efforts.value[
      Math.max(0, Math.min(efforts.value.length - 1, Math.round(index)))
    ]

  if (value && value !== props.effort) {
    emit('effort', value)
  }
}

/** 读取并限制跨端滑块的连续位置，忽略无效或禁用期间的事件。
 * @param event 平台 slider 返回的位置值。
 */
function readSliderPosition(event: Event): number | null {
  const value = (event as CustomEvent<{ value: number }>).detail?.value

  if (props.disabled || typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }

  return Math.max(0, Math.min(sliderMax, value))
}

/** 连续跟随手指，只在本组件预览强度，不触发偏好存储。
 * @param event 拖动中的连续位置事件。
 */
function onSliderChanging(event: Event) {
  const value = readSliderPosition(event)

  if (value !== null) {
    dragging.value = true

    dragPosition.value = value
  }
}

/** 松手后提交最近档位，并让跨端滑块从真实落点吸附过去。
 * @param event 松手或点击轨道时的最终位置事件。
 */
async function onSliderChange(event: Event) {
  const value = readSliderPosition(event)

  if (value === null) {
    return
  }

  dragging.value = false

  dragPosition.value = value

  selectEffort((value / sliderMax) * (efforts.value.length - 1))

  // 即使仍在同一档位，也先同步真实落点，保证原生 slider 收到吸附值。
  await nextTick()

  if (!dragging.value && dragPosition.value === value) {
    dragPosition.value = null
  }
}

/** H5 键盘可以逐档或直接跳至最低、最高强度。
 * @param event 滑块上的键盘事件。
 */
function onKeydown(event: KeyboardEvent) {
  const offsets: Record<string, number> = {
    ArrowLeft: -1,
    ArrowDown: -1,
    ArrowRight: 1,
    ArrowUp: 1,
  }

  if (event.key in offsets || event.key === 'Home' || event.key === 'End') {
    event.preventDefault()

    selectEffort(
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? efforts.value.length - 1
          : effortIndex.value + offsets[event.key],
    )
  }
}
</script>

<template>
  <view
    :id="position.anchorId"
    class="model-settings"
    :data-model-picker-open="open ? '' : undefined"
  >
    <button
      hover-class="none"
      class="model-settings-trigger workspace-surface-control"
      :class="{ 'is-open': open }"
      role="button"
      :tabindex="menuDisabled ? -1 : 0"
      :disabled="menuDisabled"
      :data-tooltip="busy ? '下一轮使用所选模型' : ''"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :aria-label="
        (label || '模型设置') +
        ' · ' +
        selectedName +
        (efforts.length ? ' · ' + effortLabel(effort) : '') +
        (selectionOnly && selectedPromptLabel
          ? ' · ' + selectedPromptLabel
          : '') +
        (fast && selected ? ' · Fast' : '')
      "
      @click="toggle"
      @keydown.enter.prevent="toggle"
      @keydown.space.prevent="toggle"
    >
      <view
        v-if="fast && selected"
        class="fast-icon fast-icon-active"
        aria-hidden="true"
      />

      <text class="trigger-model-name ellipsis">{{ selectedLabel }}</text>

      <text v-if="selected && efforts.length" class="trigger-effort">{{
        effortLabel(effort)
      }}</text>

      <text
        v-if="selectionOnly && selectedPromptLabel"
        class="trigger-agent ellipsis"
        >{{ selectedPromptLabel }}</text
      >

      <AppIcon name="chevron" :size="12" class="trigger-chevron" />
    </button>

    <!-- #ifdef H5 -->
    <Teleport :to="overlayTarget" :disabled="!overlayTarget">
      <!-- #endif -->
      <view
        v-if="open"
        :id="backdropId"
        class="model-settings-dismiss"
        :class="{ 'model-settings-modal-dismiss': centered }"
        @click="dismissFromBackdrop"
      />

      <MotionPresence
        :id="panelId"
        :data-model-picker-open="open ? '' : undefined"
        :visible="open"
        class="model-settings-panel workspace-surface"
        :class="{ 'model-settings-modal': centered }"
        :style="
          centered
            ? undefined
            : { ...position.style.value, overflowY: 'hidden' }
        "
        role="dialog"
        :aria-modal="centered || undefined"
        :aria-label="label || (promptChoices ? '模型与智能体' : '模型设置')"
        @keydown.esc="dismissOnEscape"
      >
        <view class="workspace-surface-layer" aria-hidden="true" />
        <view class="model-choice-pane" aria-label="模型">
          <view v-if="selectionOnly" class="prompt-choice-heading">
            <text>模型</text>

            <view class="model-modal-actions">
              <button
                v-if="showModelManagement"
                hover-class="none"
                class="prompt-manage text-button"
                aria-label="配置模型"
                :disabled="disabled"
                @click="configureModels"
              >
                配置
              </button>
              <button
                v-if="centered"
                class="icon-button"
                hover-class="none"
                aria-label="关闭模型选择"
                @click="open = false"
              >
                <AppIcon name="close" :size="16" />
              </button>
            </view>
          </view>

          <view
            v-if="models.length && (!selectionOnly || efforts.length)"
            class="model-settings-controls"
          >
            <view v-if="!selectionOnly" class="model-settings-heading">
              <button
                v-if="isCodexProvider(provider) || selected?.fastServiceTier"
                hover-class="none"
                class="model-tool model-control-button workspace-surface-control"
                :disabled="disabled || !selected?.fastServiceTier"
                :aria-pressed="fast"
                :aria-label="fast ? '关闭 Fast 模式' : '开启 Fast 模式'"
                :data-tooltip="
                  selected?.fastServiceTier
                    ? 'Fast 模式：加快响应，增加额度消耗'
                    : '此模型或代理暂不支持 Fast'
                "
                @click="emit('fast', !fast)"
              >
                <view
                  class="fast-icon"
                  :class="{ 'fast-icon-active': fast }"
                  aria-hidden="true"
                />
              </button>

              <view
                class="current-model model-control-button workspace-surface-control"
              >
                <view class="current-model-name">
                  <text class="ellipsis">{{ selectedLabel }}</text>
                </view>

                <text v-if="efforts.length" class="current-effort">{{
                  effortLabel(previewEffort)
                }}</text>

                <text v-else class="current-model-label">模型</text>
              </view>

              <button
                hover-class="none"
                class="model-tool model-control-button workspace-surface-control"
                :disabled="disabled || !defaultAvailable"
                :aria-label="
                  modelDefault || !isCodexProvider(provider)
                    ? '恢复默认：' + defaultDescription
                    : '恢复默认：GPT-6.1 Sol、高强度、关闭 Fast'
                "
                @click="reset"
              >
                <AppIcon name="refresh" :size="17" />
              </button>
            </view>

            <view v-else-if="efforts.length > 1" class="model-settings-heading">
              <text class="model-note">思考强度</text>
              <text class="current-effort">{{
                effortLabel(previewEffort)
              }}</text>
            </view>

            <view
              v-if="efforts.length > 1"
              class="effort-slider"
              :class="{ 'is-dragging': dragging }"
              role="slider"
              :tabindex="disabled ? -1 : 0"
              aria-label="思考强度"
              :aria-disabled="disabled"
              :aria-valuemin="0"
              :aria-valuemax="efforts.length - 1"
              :aria-valuenow="
                Math.round((sliderPosition / sliderMax) * (efforts.length - 1))
              "
              :aria-valuetext="effortLabel(previewEffort)"
              @keydown="onKeydown"
            >
              <view
                class="effort-track workspace-surface-control"
                aria-hidden="true"
              >
                <view
                  class="effort-progress"
                  :style="{
                    width: (sliderPosition / sliderMax) * 100 + '%',
                  }"
                />

                <view class="effort-stops">
                  <view
                    v-for="value in efforts"
                    :key="value"
                    class="effort-stop"
                  />
                </view>
              </view>

              <slider
                class="strength-slider"
                :min="0"
                :max="sliderMax"
                :step="1"
                :value="sliderPosition"
                :disabled="disabled"
                :show-value="false"
                :block-size="22"
                :block-color="theme.value('--model-thumb')"
                :active-color="theme.value('--transparent')"
                :background-color="theme.value('--transparent')"
                aria-label="思考强度"
                :aria-valuetext="effortLabel(previewEffort)"
                @changing="onSliderChanging"
                @change="onSliderChange"
              />
            </view>

            <text v-else-if="efforts.length === 1" class="model-note"
              >思考强度由模型固定</text
            >

            <text
              v-if="!selectionOnly && !defaultAvailable"
              class="model-note"
              >{{
                !isCodexProvider(provider)
                  ? '当前代理未提供默认模型'
                  : '当前账号未提供默认模型或高强度'
              }}</text
            >
          </view>

          <view class="model-list">
            <button
              v-if="hasEmptyOption"
              hover-class="none"
              class="model-option default-option model-control-button workspace-surface-control"
              :class="{ 'workspace-selection-surface': !model }"
              :disabled="disabled"
              :aria-pressed="!model"
              @click="selectModel('')"
            >
              <text>{{ followDefaultLabel }}</text>
              <AppIcon v-if="!model" name="check" :size="15" />
            </button>
            <button
              v-if="models.length && !selectionOnly"
              hover-class="none"
              class="model-option default-option model-control-button workspace-surface-control"
              :class="{ 'workspace-selection-surface': isDefault }"
              :disabled="!defaultAvailable || disabled"
              :aria-pressed="isDefault"
              @click="reset"
            >
              <view class="default-copy">
                <text>默认</text>

                <text class="model-note">{{ defaultDescription }}</text>
              </view>

              <AppIcon v-if="isDefault" name="check" :size="15" />
            </button>

            <view
              v-for="group in modelGroups"
              :key="group.label"
              class="model-group"
              :role="group.label ? 'group' : undefined"
              :aria-label="group.label || undefined"
            >
              <text v-if="group.label" class="model-group-label">{{
                group.label
              }}</text>
              <button
                v-for="item in group.options"
                :key="item.id"
                hover-class="none"
                class="model-option model-control-button"
                :class="
                  model === item.id &&
                  'workspace-surface-control workspace-selection-surface'
                "
                role="button"
                :disabled="disabled"
                :tabindex="disabled ? -1 : 0"
                :aria-label="item.displayName || item.name"
                :aria-pressed="model === item.id"
                @click="selectModel(item.id)"
                @keydown.enter.prevent="selectModel(item.id)"
                @keydown.space.prevent="selectModel(item.id)"
              >
                <AppIcon v-if="item.icon" :name="item.icon" :size="16" />

                <text class="model-option-name">{{
                  item.displayName || item.name
                }}</text>

                <text v-if="item.sourceLabel" class="model-source">{{
                  item.sourceLabel
                }}</text>

                <view class="model-option-check">
                  <AppIcon v-if="model === item.id" name="check" :size="15" />
                </view>
              </button>
              <template v-for="entry in group.catalogs" :key="entry.provider">
                <button
                  v-if="entry.dormant"
                  hover-class="none"
                  class="model-option model-control-button"
                  :disabled="disabled"
                  @click="selectCatalogModel(entry.provider)"
                >
                  <AppIcon :name="providerIcon(entry.provider)" :size="16" />

                  <text class="model-option-name">{{
                    entry.provider === 'codex'
                      ? 'Codex 1'
                      : isCodexProvider(entry.provider)
                        ? cliAccountLabel(entry.provider)
                        : providerLabel(entry.provider)
                  }}</text>

                  <text class="model-source">启动并加载模型</text>
                </button>

                <button
                  v-for="item in entry.models"
                  :key="item.id"
                  hover-class="none"
                  class="model-option model-control-button"
                  :disabled="disabled"
                  :aria-label="
                    item.name + ' · ' + providerLabel(entry.provider)
                  "
                  @click="selectCatalogModel(entry.provider, item.id)"
                >
                  <AppIcon :name="providerIcon(entry.provider)" :size="16" />

                  <text class="model-option-name">{{ item.name }}</text>

                  <text class="model-source">{{
                    providerLabel(entry.provider)
                  }}</text>

                  <view class="model-option-check" />
                </button>

                <text v-if="entry.error" class="model-catalog-error">{{
                  providerLabel(entry.provider) + '：' + entry.error
                }}</text>
              </template>
            </view>

            <text v-if="catalogLoading" class="model-note" role="status"
              >正在获取模型…</text
            >

            <text
              v-for="entry in unavailableCatalogs"
              :key="entry.provider"
              class="model-catalog-error"
              >{{ providerLabel(entry.provider) + '：' + entry.error }}</text
            >

            <view v-if="catalogError" class="model-catalog-error">
              <text>{{ catalogError }}</text>
              <button
                v-if="!catalogLoading"
                class="prompt-manage text-button"
                hover-class="none"
                @click="emit('refreshCatalog')"
              >
                重试
              </button>
            </view>
            <view
              v-else-if="
                !selected &&
                !catalogLoading &&
                (!hasEmptyOption || model || !models.length)
              "
              class="model-selection-empty model-note"
              role="status"
            >
              <text>{{
                models.length
                  ? '请重新选择一个可用模型。'
                  : '暂无可用模型，请先登录或配置接入。'
              }}</text>
              <button
                v-if="showModelManagement"
                class="prompt-manage text-button"
                hover-class="none"
                :disabled="disabled"
                @click="configureModels"
              >
                模型与接入
              </button>
            </view>
          </view>
        </view>

        <view v-if="promptChoices" class="prompt-choice-pane">
          <view class="prompt-choice-heading">
            <text>智能体</text>

            <button
              v-if="showPromptManagement"
              hover-class="none"
              class="prompt-manage text-button"
              aria-label="管理智能体"
              @click="managePrompts"
            >
              管理
            </button>
          </view>

          <view class="prompt-choice-list" aria-label="智能体">
            <button
              hover-class="none"
              class="prompt-choice model-control-button"
              :class="
                followsDefaultPrompt &&
                'workspace-surface-control workspace-selection-surface'
              "
              :disabled="promptDisabled"
              :aria-pressed="followsDefaultPrompt"
              @click="selectPrompt('')"
            >
              <view class="prompt-choice-copy">
                <text>跟随默认</text>

                <text v-if="defaultPrompt" class="model-note ellipsis">{{
                  defaultPrompt
                }}</text>
              </view>

              <AppIcon v-if="followsDefaultPrompt" name="check" :size="14" />
            </button>

            <button
              v-for="choice in promptChoices"
              :key="choice.id"
              hover-class="none"
              class="prompt-choice model-control-button"
              :class="
                promptCategory === choice.id &&
                'workspace-surface-control workspace-selection-surface'
              "
              :disabled="promptDisabled"
              :aria-pressed="promptCategory === choice.id"
              @click="selectPrompt(choice.id)"
            >
              <text class="prompt-choice-name">{{ choice.name }}</text>

              <AppIcon
                v-if="promptCategory === choice.id"
                name="check"
                :size="14"
              />
            </button>
          </view>
        </view>
      </MotionPresence>
      <!-- #ifdef H5 -->
    </Teleport>
    <!-- #endif -->
  </view>
</template>

<style scoped lang="scss">
.model-settings {
  position: relative;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 230px;
}
.model-settings-trigger {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--radius-pill);
  outline: none;
  box-shadow: none;
  max-width: 100%;
  background: var(--transparent);
  color: var(--neutral-dd);
  font-size: 12px;
  white-space: nowrap;
}
.model-settings-trigger:not(.is-open):hover,
.model-settings-trigger:not(.is-open):active {
  background-color: var(--liquid-glass-fill, var(--transparent));
}
.model-settings-trigger.is-open {
  background-color: var(--neutral-50);
}
.trigger-model-name {
  flex: 1;
  min-width: 0;
}
.trigger-effort {
  flex-shrink: 0;
  color: var(--control-accent);
}
.trigger-agent {
  max-width: 78px;
  min-width: 0;
  color: var(--neutral-aa);
}
.trigger-chevron {
  transform: rotate(90deg);
}
.model-settings-dismiss {
  position: fixed;
  inset: 0;
  z-index: 49;
}
.model-settings-modal-dismiss {
  z-index: 320;
  background: var(--overlay-0009);
}
.model-modal-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.model-settings-panel {
  display: flex;
  flex-direction: row;
  padding: 10px 0;
  border-radius: var(--radius-12);
  background: var(--attachment-background);
  overflow: hidden;
}
.model-settings-modal {
  position: fixed;
  z-index: 321;
  inset: 50% auto auto 50%;
  transform: translate(-50%, -50%);
  box-sizing: border-box;
  width: min(440px, calc(100% - 32px));
  height: 320px;
  max-height: calc(var(--viewport-height, 100vh) - 48px);
}

@supports (height: 100dvh) {
  .model-settings-modal {
    max-height: calc(var(--viewport-height, 100dvh) - 48px);
  }
}

.model-settings-modal.shown {
  animation: model-settings-modal-enter 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
  transition: none;
}

@keyframes model-settings-modal-enter {
  from {
    opacity: 0;
    transform: translate(-50%, calc(-50% + 8px)) scale(0.98);
  }

  to {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .model-settings-modal.shown {
    animation: none;
  }
}

.model-settings-modal .prompt-choice-heading {
  flex-shrink: 0;
}

.model-settings-modal :is(.model-list, .prompt-choice-list) {
  flex: 1;
}

:is(.model-list, .prompt-choice-list) {
  scrollbar-gutter: stable;
}

.model-choice-pane,
.prompt-choice-pane,
.prompt-choice-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.model-choice-pane {
  flex: 1;
}
.prompt-choice-pane {
  flex: 0 0 35%;
  min-width: 100px;
  border-left: 1px solid var(--neutral-38);
}
.prompt-choice-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-height: 32px;
  padding: 0 8px;
  color: var(--neutral-bb);
  font-size: 12px;
}
.prompt-manage {
  flex-shrink: 0;
  color: var(--control-accent);
  font-size: 12px;
}
.prompt-choice-list {
  min-height: 0;
  padding: 0 6px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.prompt-choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 100%;
  min-height: 32px;
  padding: 6px;
  border-radius: var(--radius-5);
  color: var(--neutral-dd);
  font-size: 12px;
  text-align: left;
}
.prompt-manage:hover,
.prompt-choice:not(:disabled):not([aria-pressed='true']):hover {
  background: transparent;
}
.prompt-manage:hover,
.prompt-choice:not(:disabled):hover,
.prompt-choice:not(:disabled):hover .model-note {
  color: var(--text-link);
}
.prompt-choice-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.model-settings-controls {
  flex-shrink: 0;
  padding: 0 10px;
}
.model-list {
  min-height: 0;
  padding: 4px 10px 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.model-settings-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}
.model-tool {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: var(--radius-7);
}
.model-tool .fast-icon {
  width: 18px;
  height: 18px;
}
.current-model {
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  min-height: 36px;
  padding: 7px 10px;
  border-radius: var(--radius-7);
  background: var(--hover-08);
  text-align: center;
}
.current-effort {
  flex-shrink: 0;
  color: var(--control-accent);
  font-size: 13px;
  line-height: 1.15;
  font-weight: 600;
}
.current-model-name {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  max-width: 100%;
  color: var(--neutral-cc);
  font-size: 13px;
}
.current-model-label {
  color: var(--neutral-aa);
  font-size: 11px;
}
.effort-slider {
  position: relative;
  height: 26px;
  margin: 0;
}
.effort-track {
  position: absolute;
  inset: 5px 0;
  overflow: hidden;
  border: 1px solid var(--neutral-66);
  border-radius: var(--radius-pill);
  background: var(--neutral-50);
}
.effort-progress {
  height: 100%;
  background: color-mix(
    in srgb,
    var(--control-accent) 60%,
    var(--effect-white)
  );
  transition: width 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.effort-stops {
  position: absolute;
  inset: 0 11px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.effort-stop {
  width: 4px;
  height: 4px;
  flex-shrink: 0;
  border-radius: var(--radius-circle);
  background: var(--neutral-aa);
}
.strength-slider {
  position: relative;
  margin: 0 11px;
  height: 26px;
}
.strength-slider :deep(.uni-slider-wrapper) {
  min-height: 26px;
}
.strength-slider :deep(.uni-slider-thumb) {
  transition: left 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.effort-slider.is-dragging .effort-progress,
.effort-slider.is-dragging :deep(.uni-slider-thumb) {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .effort-progress,
  .strength-slider :deep(.uni-slider-thumb) {
    transition: none;
  }
}
.model-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 8px;
  min-height: 32px;
  border-radius: var(--radius-11);
  font-size: 14px;
  color: var(--neutral-ee);
  text-align: left;
}
.model-group-label {
  display: block;
  padding: 4px 8px;
  color: var(--neutral-aa);
  font-size: 11px;
  line-height: 16px;
}
.model-group + .model-group {
  margin-top: 8px;
}
.model-option:focus-visible {
  outline-offset: -2px;
}
.model-option-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-source {
  flex-shrink: 0;
  max-width: min(90px, 38%);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--neutral-aa);
  font-size: 11px;
  text-align: right;
}
.model-option-check {
  display: flex;
  align-items: center;
  flex: 0 0 15px;
}
.model-catalog-error {
  display: block;
  padding: 8px;
  color: var(--text-warning);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.default-option {
  margin-bottom: 3px;
}
.default-option:not(.workspace-selection-surface) {
  background: var(--neutral-50);
}
.model-settings-panel :is(.model-option, .prompt-choice)[aria-pressed='true'] {
  color: var(--neutral-ee);
}
@media (hover: hover) {
  .model-settings-panel
    :is(.model-option:not(.default-option), .prompt-choice):not(
      :disabled,
      [aria-pressed='true']
    ):hover {
    background-color: var(--workspace-option-hover, var(--theme-option-hover));
  }
}
.default-copy {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 8px;
}
.default-copy > text:first-child {
  flex-shrink: 0;
}
.default-copy .model-note {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-note {
  color: var(--neutral-bb);
  font-size: 12px;
}
.model-selection-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
@media (max-width: 699px) {
  .prompt-choice-pane {
    flex-basis: 38%;
    min-width: 106px;
  }
  .prompt-choice-heading,
  .prompt-choice {
    min-height: 40px;
  }
  .prompt-manage {
    min-height: 36px;
    padding: 0 4px;
  }
  .model-settings-controls {
    padding: 0 8px;
  }
  .model-list {
    padding-right: 8px;
    padding-left: 8px;
  }
  .model-settings-heading {
    gap: 4px;
  }
  .current-model {
    padding-right: 4px;
    padding-left: 4px;
  }
  .model-tool {
    width: 32px;
  }
}
@media (max-width: 370px) {
  .model-settings-trigger {
    padding: 0 4px;
    gap: 3px;
    font-size: 11px;
  }
}
</style>
