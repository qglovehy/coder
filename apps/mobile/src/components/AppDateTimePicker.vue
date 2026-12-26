<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'
import AppInput from './AppInput.vue'
import MotionPresence from './MotionPresence.vue'
import type { WorkspaceEffect } from '@/store/preferences'

type Part = 'date' | 'time'
const props = withDefaults(
  defineProps<{
    modelValue: string
    label?: string
    mode?: Part | 'datetime'
    disabled?: boolean
    compact?: boolean
    effect?: WorkspaceEffect
  }>(),
  { label: '日期时间', mode: 'datetime', disabled: false, effect: 'default' },
)
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const root = ref<{ $el: HTMLElement } | HTMLElement>()
const panel = ref<{ $el: HTMLElement } | HTMLElement>()
const overlayTarget = ref<HTMLElement>()
const openPart = ref<Part>()
const visible = ref(false)
const year = ref(0)
const month = ref(0)
const hour = ref('')
const minute = ref('')
const date = computed(() =>
  props.mode === 'date' ? props.modelValue : props.modelValue.slice(0, 10),
)
const time = computed(() =>
  props.mode === 'time' ? props.modelValue : props.modelValue.slice(11, 16),
)
const parts = computed(() => {
  const fields = [
    {
      id: 'date',
      value: date.value,
      placeholder: '选择日期',
      suffix: '日期',
      icon: 'calendar',
    },
    {
      id: 'time',
      value: time.value,
      placeholder: '选择时间',
      suffix: '时间',
      icon: 'clock',
    },
  ] as const

  return props.mode === 'datetime'
    ? fields
    : fields.filter(({ id }) => id === props.mode)
})
const today = ref('')
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const twoDigits = (value: number) => String(value).padStart(2, '0')

/** 读取本地日历日期，避免时区转换改变日期。 */
function localDate() {
  const now = new Date()

  return [
    now.getFullYear(),
    twoDigits(now.getMonth() + 1),
    twoDigits(now.getDate()),
  ].join('-')
}

const days = computed(() => {
  if (openPart.value !== 'date') {
    return []
  }
  const day = new Date(0)

  day.setUTCFullYear(year.value, month.value - 1, 1)

  day.setUTCDate(1 - ((day.getUTCDay() + 6) % 7))

  return Array.from({ length: 42 }, () => {
    const cellYear = day.getUTCFullYear()
    const cellMonth = day.getUTCMonth() + 1
    const number = day.getUTCDate()
    const value = [
      String(cellYear).padStart(4, '0'),
      twoDigits(cellMonth),
      twoDigits(number),
    ].join('-')

    day.setUTCDate(number + 1)

    return {
      value,
      number,
      outside: cellMonth !== month.value,
      disabled: cellYear < 1 || cellYear > 9999,
    }
  })
})
const monthIndex = computed(() => year.value * 12 + month.value - 1)
const firstMonth = 12
const lastMonth = 9999 * 12 + 11
const validTime = computed(
  () =>
    new RegExp('^\\d{1,2}$').test(hour.value) &&
    new RegExp('^\\d{1,2}$').test(minute.value) &&
    Number(hour.value) <= 23 &&
    Number(minute.value) <= 59,
)

/** 在支持 DOM 的平台取得组件的根元素。
 * @param target Vue 组件或元素的引用。
 */
function element(target?: { $el: HTMLElement } | HTMLElement) {
  return target && ('$el' in target ? target.$el : target)
}

// #ifdef H5
onMounted(() => {
  overlayTarget.value =
    element(root.value)?.closest<HTMLElement>('.workspace') ?? document.body
})
// #endif

/** 从当前表单值初始化选择面板。
 * @param part 日期或时间字段。
 */
async function open(part: Part) {
  if (props.disabled) {
    return
  }

  today.value = localDate()
  const [currentYear, currentMonth] = (date.value || today.value)
    .split('-')
    .map(Number)
  const [fallbackYear, fallbackMonth] = today.value.split('-').map(Number)

  year.value =
    currentYear >= 1 && currentYear <= 9999 ? currentYear : fallbackYear

  month.value =
    currentMonth >= 1 && currentMonth <= 12 ? currentMonth : fallbackMonth

  const [currentHour, currentMinute] = (time.value || '09:00').split(':')

  hour.value = currentHour

  minute.value = currentMinute ?? ''

  openPart.value = part

  visible.value = true

  // #ifdef H5
  await nextTick()

  element(panel.value)?.focus()
  // #endif
}

/** 关闭选择面板并把焦点还给触发按钮。 */
function close() {
  if (!visible.value) {
    return
  }
  const part = openPart.value

  visible.value = false

  // #ifdef H5
  if (part && !props.disabled) {
    element(root.value)
      ?.querySelector<HTMLElement>('.datetime-' + part)
      ?.focus()
  }
  // #endif
}

watch(() => [props.mode, props.disabled], close)

/** 切换日历月份或年份。
 * @param offset 有符号的月份偏移。
 */
function moveMonth(offset: number) {
  const next = Math.min(
    lastMonth,
    Math.max(firstMonth, monthIndex.value + offset),
  )

  year.value = Math.floor(next / 12)

  month.value = (next % 12) + 1
}

/** 保存所选字段，日期和时间组合时保留另一部分。
 * @param value 所选的日期或时间。
 */
function select(value: string) {
  const part = openPart.value

  if (!visible.value || !part || props.disabled) {
    return
  }

  emit(
    'update:modelValue',
    props.mode === part
      ? value
      : part === 'date'
        ? value + 'T' + (time.value || '09:00')
        : (date.value || today.value) + 'T' + value,
  )

  close()
}

/** 校验并提交小时和分钟。 */
function applyTime() {
  if (validTime.value) {
    select(
      twoDigits(Number(hour.value)) + ':' + twoDigits(Number(minute.value)),
    )
  }
}

/** 保持弹窗的键盘焦点，并为 uni-button 提供键盘操作。
 * @param event 弹窗中的键盘事件。
 */
function onPanelKeydown(event: KeyboardEvent) {
  // #ifdef H5
  const target = event.target as HTMLElement

  if (
    (event.key === 'Enter' || event.key === ' ') &&
    target.tagName === 'UNI-BUTTON'
  ) {
    event.preventDefault()

    if (!target.hasAttribute('disabled')) {
      target.click()
    }
  } else if (event.key === 'Tab') {
    const controls = Array.from(
      element(panel.value)?.querySelectorAll<HTMLElement>(
        '[tabindex="0"]:not([disabled]), input:not([disabled])',
      ) ?? [],
    )
    const first = controls[0]
    const last = controls[controls.length - 1]
    const boundary = event.shiftKey ? first : last

    if (target === boundary || target === element(panel.value)) {
      event.preventDefault()

      const next = event.shiftKey ? last : first

      next?.focus()
    }
  }
  // #endif
}
</script>

<template>
  <view ref="root" class="app-datetime-picker" :class="{ disabled, compact }">
    <button
      v-for="part in parts"
      :key="part.id"
      class="datetime-part workspace-surface-control"
      :class="'datetime-' + part.id"
      hover-class="none"
      role="button"
      :tabindex="disabled ? -1 : 0"
      :disabled="disabled"
      :aria-label="mode === 'datetime' ? label + '：' + part.suffix : label"
      aria-haspopup="dialog"
      :aria-expanded="visible && openPart === part.id"
      @click="open(part.id)"
      @keydown.enter.prevent="open(part.id)"
      @keydown.space.prevent="open(part.id)"
    >
      <AppIcon :name="part.icon" :size="17" />
      <text class="datetime-value" :class="{ placeholder: !part.value }">{{
        part.value || part.placeholder
      }}</text>
    </button>

    <!-- #ifdef H5 -->
    <Teleport :to="overlayTarget" :disabled="!overlayTarget">
      <!-- #endif -->
      <MotionPresence
        :visible="visible"
        class="datetime-overlay"
        :class="{
          'omni-effects': effect !== 'default',
          'omni-effects-glass': effect === 'glass' || effect === 'crystal',
          'omni-effects-crystal': effect === 'crystal',
        }"
        @click.stop="close"
      >
        <view
          ref="panel"
          class="datetime-panel workspace-surface workspace-card"
          :data-datetime-picker-open="visible ? '' : undefined"
          role="dialog"
          aria-modal="true"
          :aria-label="openPart === 'date' ? '选择日期' : '选择时间'"
          tabindex="-1"
          @click.stop
          @keydown="onPanelKeydown"
          @keydown.esc.stop.prevent="close"
        >
          <view class="workspace-surface-layer" aria-hidden="true" />
          <view class="datetime-heading">
            <text>{{ openPart === 'date' ? '选择日期' : '选择时间' }}</text>
            <button
              class="datetime-icon"
              role="button"
              tabindex="0"
              aria-label="关闭选择器"
              hover-class="none"
              @click="close"
            >
              <AppIcon name="close" :size="16" />
            </button>
          </view>
          <template v-if="openPart === 'date'">
            <view class="datetime-month">
              <button
                class="datetime-icon"
                role="button"
                tabindex="0"
                aria-label="上一年"
                :disabled="year <= 1"
                hover-class="none"
                @click="moveMonth(-12)"
              >
                «
              </button>
              <button
                class="datetime-icon"
                role="button"
                tabindex="0"
                aria-label="上个月"
                :disabled="monthIndex <= firstMonth"
                hover-class="none"
                @click="moveMonth(-1)"
              >
                ‹
              </button>
              <text aria-live="polite">{{ year }}年{{ month }}月</text>
              <button
                class="datetime-icon"
                role="button"
                tabindex="0"
                aria-label="下个月"
                :disabled="monthIndex >= lastMonth"
                hover-class="none"
                @click="moveMonth(1)"
              >
                ›
              </button>
              <button
                class="datetime-icon"
                role="button"
                tabindex="0"
                aria-label="下一年"
                :disabled="year >= 9999"
                hover-class="none"
                @click="moveMonth(12)"
              >
                »
              </button>
            </view>
            <view class="datetime-calendar">
              <text
                v-for="day in weekdays"
                :key="day"
                class="datetime-weekday"
                aria-hidden="true"
                >{{ day }}</text
              >
              <button
                v-for="day in days"
                :key="day.value"
                class="datetime-day"
                :class="{
                  'datetime-outside': day.outside,
                  'datetime-today': day.value === today,
                  'workspace-surface-control workspace-selection-surface':
                    day.value === date,
                }"
                role="button"
                :tabindex="day.disabled ? -1 : 0"
                :aria-label="day.value"
                :aria-pressed="day.value === date"
                :aria-current="day.value === today ? 'date' : undefined"
                :disabled="day.disabled"
                hover-class="none"
                @click="select(day.value)"
              >
                {{ day.number }}
              </button>
            </view>
          </template>
          <view v-else class="datetime-clock">
            <AppInput
              v-model="hour"
              label="小时"
              placeholder="00–23"
              numeric
              :maxlength="2"
              @confirm="applyTime"
            />
            <text aria-hidden="true">:</text>
            <AppInput
              v-model="minute"
              label="分钟"
              placeholder="00–59"
              numeric
              :maxlength="2"
              @confirm="applyTime"
            />
          </view>
          <view class="datetime-actions">
            <button
              v-if="mode !== 'datetime' && modelValue"
              class="datetime-action workspace-surface-control"
              role="button"
              aria-label="清空"
              tabindex="0"
              hover-class="none"
              @click="select('')"
            >
              清空
            </button>
            <button
              v-if="openPart === 'date'"
              class="datetime-action datetime-primary workspace-surface-control workspace-selection-surface"
              role="button"
              tabindex="0"
              hover-class="none"
              @click="select(today)"
            >
              今天
            </button>
            <button
              v-else
              class="datetime-action datetime-primary workspace-surface-control workspace-selection-surface"
              role="button"
              :tabindex="validTime ? 0 : -1"
              aria-label="确定"
              :disabled="!validTime"
              hover-class="none"
              @click="applyTime"
            >
              确定
            </button>
          </view>
        </view>
      </MotionPresence>
      <!-- #ifdef H5 -->
    </Teleport>
    <!-- #endif -->
  </view>
</template>

<style scoped>
.app-datetime-picker {
  display: flex;
  gap: 8px;
  min-width: 0;
}
.datetime-date {
  flex: 1.4;
}
.datetime-time {
  flex: 1;
}
.app-datetime-picker .datetime-part {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  min-width: 0;
  margin: 0;
  padding: 0 12px;
  box-sizing: border-box;
  border: 1px solid var(--neutral-33);
  border-radius: var(--radius-8);
  background-color: var(--surface-input);
  color: var(--neutral-ee);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
.app-datetime-picker .datetime-part:focus-visible {
  border-color: var(--focus-ring);
}
.app-datetime-picker.compact .datetime-part {
  min-height: 34px;
  padding-inline: 8px;
  font-size: 13px;
}
.datetime-value {
  flex: 1;
  min-width: 0;
  line-height: 20px;
  white-space: nowrap;
}
.placeholder {
  color: var(--neutral-77);
}
.disabled {
  opacity: 0.5;
}
.datetime-overlay {
  position: fixed;
  z-index: 180;
  inset: 0;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  place-items: center;
  padding: 12px;
  background: var(--overlay-0006);
}
.datetime-panel {
  display: grid;
  gap: 10px;
  width: min(340px, 100%);
  max-height: 100%;
  min-height: 0;
  overflow: auto;
  overscroll-behavior-y: contain;
  box-sizing: border-box;
  position: relative;
  padding: 14px;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-16);
  background: var(--surface-dialog);
  color: var(--neutral-ee);
  font-variant-numeric: tabular-nums;
}
.datetime-panel:focus {
  outline: none;
}
.datetime-heading,
.datetime-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.datetime-heading {
  justify-content: space-between;
  font-size: 15px;
  font-weight: 650;
}
.datetime-month,
.datetime-clock {
  display: grid;
  align-items: center;
  gap: 4px;
  text-align: center;
}
.datetime-month {
  grid-template-columns: 30px 30px minmax(0, 1fr) 30px 30px;
  font-size: 14px;
}
.datetime-clock {
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  gap: 10px;
}
.datetime-calendar {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 3px;
  text-align: center;
}
.datetime-weekday {
  padding: 5px 0;
  color: var(--neutral-aa);
  font-size: 12px;
}
.datetime-panel :is(.datetime-icon, .datetime-day, .datetime-action) {
  display: grid;
  place-items: center;
  min-height: 32px;
  margin: 0;
  padding: 0;
  font-size: 13px;
  line-height: 1.4;
  border-radius: var(--radius-8);
  color: inherit;
}
.datetime-panel .datetime-icon {
  min-width: 30px;
  font-size: 20px;
}
.datetime-panel .datetime-action {
  padding: 0 12px;
}
.datetime-actions {
  justify-content: flex-end;
}
.datetime-panel
  :is(.datetime-icon, .datetime-day, .datetime-action):not(
    :disabled,
    .workspace-selection-surface
  ):is(:hover, :focus-visible) {
  background-color: var(--workspace-option-hover, var(--hover-08));
}
.datetime-panel .datetime-day.datetime-outside {
  color: var(--neutral-88);
}
.datetime-panel .datetime-day.datetime-today {
  color: var(--control-accent);
}
.datetime-panel .datetime-day[aria-pressed='true'],
.datetime-panel .datetime-primary {
  color: var(--control-accent);
  background-color: var(
    --liquid-glass-fill,
    var(--workspace-option-selected, var(--theme-option-selected))
  );
  font-weight: 600;
}
:global(.omni-effects) .datetime-panel .workspace-selection-surface {
  color: var(--neutral-ff);
}
.datetime-panel :is(button, uni-button)[disabled] {
  opacity: 0.45;
}
</style>
