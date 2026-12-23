<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import AppInput from '@/components/AppInput.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppSegmentedControl from '@/components/AppSegmentedControl.vue'
import AppSwitch from '@/components/AppSwitch.vue'
import ThreePreview from './DesktopPetThreePreview.vue'
import { pickAttachments } from '@/services/attachmentPicker'
import { showDialog } from '@/services/dialog'
import {
  deleteDesktopPetSkin,
  downloadDesktopPetSample,
  selectDesktopPetSkin,
  uploadDesktopPetSkin,
} from '@/services/desktopPetSkin'
import { transport } from '@/services/transport'
import {
  defaultDesktopPet,
  desktopPetColorPattern,
  desktopPetColorPresets,
  desktopPetCharging,
  desktopPetEnergyColor,
  desktopPetOpacityStep,
  desktopPetScales,
  desktopPetUnknownEnergyColor,
  minDesktopPetOpacity,
  maxDesktopPetNameLength,
  validDesktopPetName,
  validDesktopPetOpacity,
  type DesktopPetSettings,
  type DesktopPetStatus,
  type DesktopPetLayer,
  type DesktopPetScale,
} from '@coder/protocol/desktopPet'
import type { RemoteBattery } from '@/types/protocol'

const props = defineProps<{
  connected: boolean
  battery?: RemoteBattery | null
}>()
const battery = computed(() =>
  props.connected ? (props.battery ?? null) : null,
)
const energyColor = computed(() => desktopPetEnergyColor(battery.value))
const charging = computed(() => desktopPetCharging(battery.value))
const state = ref<DesktopPetStatus>()
const busy = ref(false)
const error = ref('')
const sampleSaved = ref('')
const draft = ref(defaultDesktopPet.glowColor)
const draftName = ref(defaultDesktopPet.name)
const colorField = ref<'color' | 'glowColor'>('glowColor')
const opacityPreview = ref<number>()
const scalePreview = ref<DesktopPetScale>()
const transferProgress = ref<number>()
const formatVisible = ref(false)
const color = computed(() => draft.value.trim().toUpperCase())
const valid = computed(() => desktopPetColorPattern.test(color.value))
const nameValid = computed(() => validDesktopPetName(draftName.value))
const selectedColor = computed(() => state.value?.[colorField.value])
const disabled = computed(
  () => !props.connected || busy.value || !state.value?.available,
)
const activeSkin = computed(() =>
  state.value?.skins?.find(({ id }) => id === state.value?.activeSkinId),
)
const skinOptions = computed(() => [
  { value: '', label: '小码（默认）' },
  ...(state.value?.skins ?? []).map(({ id, name }) => ({
    value: id,
    label: name,
  })),
])
const sizes = desktopPetScales.map((value) => ({ value, label: value + '%' }))
const layers: readonly { value: DesktopPetLayer; label: string }[] = [
  { value: 'top', label: '最上层' },
  { value: 'normal', label: '普通' },
]
const colorTypes = [
  { value: 'glowColor', label: '光效' },
  { value: 'color', label: '眼睛' },
] as const
const toggles = [
  { key: 'enabled', label: '桌面显示' },
  { key: 'glowEnabled', label: '光效' },
  { key: 'motionEnabled', label: '任务动画' },
  { key: 'blinkEnabled', label: '眨眼' },
] as const
let revision = 0

/** Run a request while the same desktop settings session remains open.
 * @param action Request and any guarded state updates.
 * @param failure Error shown when the request cannot provide a message.
 */
async function run(
  action: (active: () => boolean) => Promise<void>,
  failure: string,
) {
  if (!props.connected || busy.value) {
    return
  }
  const request = ++revision
  const active = () => request === revision && props.connected

  busy.value = true

  error.value = ''

  sampleSaved.value = ''

  try {
    await action(active)
  } catch (cause) {
    if (active()) {
      error.value = cause instanceof Error ? cause.message : failure
    }
  } finally {
    if (active()) {
      busy.value = false

      transferProgress.value = undefined
    }
  }
}

/** Synchronize one status read or preference update with the connected desktop.
 * @param change A partial preference update, or undefined to refresh.
 */
function sync(change?: Partial<DesktopPetSettings>) {
  return run(async (active) => {
    const result = change
      ? await transport.request<DesktopPetStatus>(
          'device.configureDesktopPet',
          change,
        )
      : await transport.request<DesktopPetStatus>('device.desktopPetStatus')

    if (active()) {
      state.value = result

      if (!change || change.name !== undefined) {
        draftName.value = result.name
      }

      if (!change || change[colorField.value] !== undefined) {
        draft.value = result[colorField.value]
      }
    }
  }, '无法获取桌面宠物状态')
}

/** Apply a valid changed accent without losing other desktop settings. */
function saveColor() {
  if (valid.value && color.value !== selectedColor.value) {
    void sync({ [colorField.value]: color.value })
  }
}

/** Persist the trimmed name after checking the character limit. */
function saveName() {
  const name = draftName.value.trim()

  if (!disabled.value && nameValid.value && name !== state.value?.name) {
    void sync({ name })
  }
}

/** Preview opacity while dragging and save once on release.
 * @param event Slider change event from the workbench.
 * @param commit Whether the pointer or keyboard interaction has completed.
 */
function slideOpacity(event: Event, commit = false) {
  const value = Number((event as CustomEvent<{ value: number }>).detail?.value)

  if (!validDesktopPetOpacity(value) || disabled.value) {
    return
  }

  opacityPreview.value = value

  if (commit) {
    void sync({ opacity: value }).finally(() => {
      opacityPreview.value = undefined
    })
  }
}

/** Resize the preview immediately while the desktop commits the selected size.
 * @param scale Selected desktop pet size.
 */
async function setScale(scale: DesktopPetScale) {
  if (disabled.value) {
    return
  }

  scalePreview.value = scale

  try {
    await sync({ scale })
  } finally {
    scalePreview.value = undefined
  }
}

/** Store the desktop's authoritative catalog after a skin operation.
 * @param change Import, switch or delete the selected skin.
 */
function updateSkin(
  change: (active: () => boolean) => Promise<DesktopPetStatus | undefined>,
) {
  return run(async (active) => {
    const result = await change(active)

    if (result && active()) {
      state.value = result
    }
  }, '桌宠形象更新失败')
}

/** Choose and install a ZIP, retaining the previously uploaded characters. */
function uploadSkin() {
  return updateSkin(async (active) => {
    const [picked] = await pickAttachments('file', {
      accept: '.zip',
      multiple: false,
    })

    try {
      if (picked && active()) {
        transferProgress.value = 0

        return await uploadDesktopPetSkin(picked, active, (percent) => {
          if (active()) {
            transferProgress.value = percent
          }
        })
      }
    } finally {
      picked?.dispose()
    }
  })
}

/** Select an installed skin or the built-in character.
 * @param id Saved skin id, or an empty string for Xiaoma.
 */
function selectSkin(id: string) {
  if (id !== state.value?.activeSkinId) {
    void updateSkin(() => selectDesktopPetSkin(id))
  }
}

/** Confirm deletion of the selected uploaded character. */
async function removeSkin() {
  const skin = activeSkin.value
  const request = revision

  if (!skin || disabled.value) {
    return
  }
  const { confirm } = await showDialog({
    title: '删除桌宠形象',
    content: '删除「' + skin.name + '」后，将切回默认小码。',
    confirmText: '删除',
  })

  if (confirm && request === revision && activeSkin.value?.id === skin.id) {
    await updateSkin(() => deleteDesktopPetSkin(skin.id))
  }
}

/** Save a copy of the bundled sample on the connected computer. */
function downloadSample() {
  return run(async (active) => {
    const { name } = await downloadDesktopPetSample()

    if (active()) {
      sampleSaved.value = '已保存到电脑桌面 · ' + name
    }
  }, '样例下载失败')
}

watch(
  () => props.connected,
  (connected) => {
    revision++

    busy.value = false

    state.value = undefined

    opacityPreview.value = undefined

    scalePreview.value = undefined

    transferProgress.value = undefined

    error.value = ''

    sampleSaved.value = ''

    if (connected) {
      void sync()
    }
  },
  { immediate: true },
)

watch(colorField, (field) => {
  draft.value = state.value?.[field] ?? defaultDesktopPet[field]
})

const stopMenuSync = transport.subscribe((event) => {
  if (event.action === 'device.desktopPetChanged' && state.value) {
    const { enabled, visible, layer } = event.payload as DesktopPetStatus

    state.value = { ...state.value, enabled, visible, layer }
  }
})

onScopeDispose(() => {
  stopMenuSync()

  revision++
})
</script>

<template>
  <view class="pet-settings">
    <view class="pet-grid">
      <view class="pet-heading">
        <text class="pet-title">桌面宠物</text>

        <text v-if="state?.available" class="pet-name">{{ state.name }}</text>
      </view>

      <template v-if="state?.available">
        <view class="pet-toggles" role="group" aria-label="桌面宠物开关">
          <view
            v-for="toggle in toggles"
            v-show="
              !state.customSkin ||
              (toggle.key !== 'blinkEnabled' && toggle.key !== 'glowEnabled')
            "
            :key="toggle.key"
            class="pet-toggle"
          >
            <text>{{ toggle.label }}</text>

            <AppSwitch
              :label="toggle.label"
              :model-value="state[toggle.key]"
              :disabled="disabled"
              @update:model-value="sync({ [toggle.key]: $event })"
            />
          </view>
        </view>

        <view class="pet-controls">
          <view class="pet-row">
            <text>形象</text>

            <view class="pet-actions pet-skin-actions">
              <AppSelect
                v-if="state.skins"
                class="pet-skin-select"
                label="切换桌宠形象"
                :model-value="state.activeSkinId"
                :options="skinOptions"
                :disabled="disabled"
                @update:model-value="selectSkin"
              />

              <button
                v-if="activeSkin"
                class="pet-action pet-delete"
                :disabled="disabled"
                @click="removeSkin"
              >
                删除
              </button>

              <button
                v-else-if="state.customSkin && !state.skins"
                class="pet-action"
                :disabled="disabled"
                @click="selectSkin('')"
              >
                恢复默认
              </button>
            </view>
          </view>

          <view class="pet-actions">
            <button class="pet-action" :disabled="disabled" @click="uploadSkin">
              上传 ZIP
            </button>

            <button
              v-if="state.skins && state.sampleAvailable !== false"
              class="pet-action"
              :disabled="disabled"
              @click="downloadSample"
            >
              下载样例
            </button>

            <button
              class="pet-action"
              :aria-expanded="formatVisible"
              @click="formatVisible = !formatVisible"
            >
              套件格式
            </button>
          </view>

          <text v-if="sampleSaved" class="pet-note" role="status">
            {{ sampleSaved }}
          </text>

          <text v-if="formatVisible" class="pet-note">
            12 MB 以内。ZIP 至少包含 idle.png 或 idle/01.png、idle/02.png 等帧。
            其他动作使用
            working、waiting、happy、sad、tired、resting、swimming、angry 或
            offline。 manifest.json 可设置 fps，默认 8。
          </text>

          <view class="pet-row">
            <text>名字</text>

            <view class="pet-actions">
              <AppInput
                v-model="draftName"
                class="pet-name-input"
                label="桌面宠物名字"
                :placeholder="`最多 ${maxDesktopPetNameLength} 个字`"
                :disabled="disabled"
                @confirm="saveName"
              />

              <button
                class="pet-action"
                :disabled="
                  disabled || !nameValid || draftName.trim() === state.name
                "
                @click="saveName"
              >
                保存
              </button>
            </view>
          </view>

          <view class="pet-row">
            <text>大小</text>

            <AppSegmentedControl
              label="宠物大小"
              :model-value="scalePreview ?? state.scale"
              :options="sizes"
              :disabled="disabled"
              @update:model-value="setScale"
            />
          </view>

          <view class="pet-row">
            <text>窗口层级</text>

            <AppSegmentedControl
              label="窗口层级"
              :model-value="state.layer"
              :options="layers"
              :disabled="disabled"
              @update:model-value="sync({ layer: $event })"
            />
          </view>

          <view class="pet-row">
            <text>透明度</text>

            <view class="pet-opacity">
              <slider
                class="pet-slider"
                :min="minDesktopPetOpacity"
                :max="100"
                :step="desktopPetOpacityStep"
                :value="state.opacity"
                :disabled="disabled"
                :block-size="16"
                aria-label="宠物透明度"
                @changing="slideOpacity($event)"
                @change="slideOpacity($event, true)"
              />

              <text>{{ opacityPreview ?? state.opacity }}%</text>
            </view>
          </view>

          <view v-if="!state.customSkin" class="pet-color">
            <view class="pet-row">
              <text>颜色</text>

              <AppSegmentedControl
                v-model="colorField"
                label="颜色应用范围"
                :options="colorTypes"
                :disabled="disabled"
              />
            </view>

            <view class="pet-swatches" role="group" aria-label="宠物颜色预设">
              <button
                v-for="preset in desktopPetColorPresets"
                :key="preset.value"
                class="pet-swatch"
                hover-class="none"
                :aria-label="preset.label"
                :aria-pressed="selectedColor === preset.value"
                :data-tooltip="preset.label"
                :disabled="disabled"
                @click="sync({ [colorField]: preset.value })"
              >
                <view :style="{ background: preset.value }" />
              </button>
            </view>

            <view class="pet-color-input">
              <view
                class="pet-preview"
                :style="{ background: valid ? color : selectedColor }"
              />

              <AppInput
                v-model="draft"
                class="pet-hex"
                label="自定义颜色 HEX"
                :placeholder="defaultDesktopPet.color"
                :disabled="disabled"
                @confirm="saveColor"
              />

              <button
                class="pet-action"
                :disabled="disabled || !valid || color === selectedColor"
                @click="saveColor"
              >
                应用
              </button>
            </view>
          </view>
        </view>

        <view class="pet-stage">
          <text class="pet-stage-label">
            {{ state.customSkin ? '默认形象 3D 预览' : '3D 预览' }}
          </text>

          <ThreePreview
            :settings="state"
            :scale="scalePreview ?? state.scale"
            :opacity="opacityPreview ?? state.opacity"
            :energy-color="
              state.customSkin ? desktopPetUnknownEnergyColor : energyColor
            "
            :charging="!state.customSkin && charging"
          />
        </view>

        <text v-if="!nameValid" class="pet-error pet-wide" role="alert">
          名字须为 1–12 个字
        </text>
      </template>

      <text
        v-if="error || (state?.available && !state.customSkin && !valid)"
        class="pet-error pet-wide"
        role="alert"
      >
        {{ error || `请输入六位 HEX 颜色，例如 ${defaultDesktopPet.color}` }}
      </text>

      <text
        v-else-if="
          busy ||
          !connected ||
          !state?.available ||
          (state.enabled && !state.visible)
        "
        class="pet-note pet-wide"
        role="status"
      >
        {{
          !connected
            ? '连接电脑后设置'
            : busy
              ? transferProgress === undefined
                ? '正在同步…'
                : transferProgress === 100
                  ? '正在校验形象…'
                  : `正在上传 ${transferProgress}%`
              : !state?.available
                ? '当前电脑不支持桌面宠物'
                : '等待电脑桌面显示'
        }}
      </text>

      <button
        v-if="connected && (error || (state?.enabled && !state.visible))"
        class="pet-action pet-refresh"
        :disabled="busy"
        @click="sync()"
      >
        刷新状态
      </button>
    </view>
  </view>
</template>

<style scoped>
.pet-settings {
  container-type: inline-size;
  --segmented-option-hover: var(--transparent);
  --segmented-option-height: 28px;
  --segmented-option-padding: 3px 6px;
  --app-input-radius: var(--radius-8);
  font-size: 13px;
}
.pet-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr);
  gap: 14px clamp(12px, 3cqi, 20px);
  align-items: start;
}
.pet-wide,
.pet-toggles,
.pet-heading {
  grid-column: 1 / -1;
}
@container (max-width: 500px) {
  .pet-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .pet-stage {
    grid-row: 3;
  }
}
.pet-heading,
.pet-row,
.pet-actions,
.pet-color-input,
.pet-swatches {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pet-actions {
  flex-wrap: wrap;
}
.pet-skin-actions {
  max-width: 100%;
  min-width: 0;
  justify-content: flex-end;
}
.pet-skin-select {
  max-width: min(220px, 100%);
}
.pet-delete {
  color: var(--text-error);
}
.pet-title {
  font-size: 16px;
  font-weight: 650;
}
.pet-name,
.pet-note {
  color: var(--neutral-88);
}
.pet-row {
  flex-wrap: wrap;
  justify-content: space-between;
  min-height: 32px;
}
.pet-color {
  display: grid;
  justify-items: start;
  gap: 8px;
}
.pet-color > .pet-row {
  width: 100%;
}
.pet-controls {
  display: grid;
  gap: 8px;
  min-width: 0;
}
.pet-toggles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.pet-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
  padding-inline: 8px;
  border-radius: var(--radius-8);
  background: var(--hover-08);
}
@container (max-width: 450px) {
  .pet-toggles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.pet-stage {
  display: grid;
  min-width: 0;
  padding: 12px;
  border-radius: var(--radius-8);
  background: var(--hover-08);
}
.pet-stage-label {
  color: var(--neutral-88);
}
.pet-opacity {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 110px;
  max-width: 216px;
}
.pet-opacity > text {
  min-width: 38px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.pet-slider {
  flex: 1;
  min-width: 0;
  margin: 0;
}
.pet-swatch {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: var(--radius-8);
  background: var(--hover-08);
}
.pet-swatch[aria-pressed='true'] {
  outline: 2px solid var(--theme-option-selected);
  outline-offset: 1px;
}
.pet-swatch > view,
.pet-preview {
  width: 18px;
  height: 18px;
  border-radius: var(--radius-pill);
}
.pet-hex {
  width: 105px;
}
.pet-name-input {
  width: clamp(110px, 24cqi, 180px);
}
.pet-action {
  padding: 5px 10px;
  border-radius: var(--radius-7);
  background: var(--hover-08);
  white-space: nowrap;
}
.pet-action:disabled {
  opacity: 0.5;
}
.pet-refresh {
  justify-self: start;
}
.pet-error {
  color: var(--text-error);
}
</style>
