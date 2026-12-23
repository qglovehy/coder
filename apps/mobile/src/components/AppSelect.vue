<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import MotionPresence from './MotionPresence.vue'
import AppIcon from './AppIcon.vue'
import { usePopoverPosition } from '../composables/usePopoverPosition'

const props = defineProps<{
  modelValue: string
  options: readonly { value: string; label: string; editable?: boolean }[]
  label: string
  editLabel?: string
  placement?: 'above' | 'below'
  positioning?: 'fixed' | 'absolute'
  inline?: boolean
  floating?: boolean
  alignEnd?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  edit: [value: string]
}>()
const open = ref(false)
const inlineMenu = computed(() => props.inline && !props.floating)
const position = inlineMenu.value
  ? undefined
  : usePopoverPosition(
      open,
      192,
      props.placement || 'below',
      240,
      props.positioning || 'absolute',
    )
const panelStyle = computed(() =>
  !position ||
  props.positioning === 'fixed' ||
  (props.floating && !props.alignEnd)
    ? position?.style.value
    : { ...position.style.value, left: 'auto', right: '0' },
)
const active = ref(0)
const root = ref<HTMLElement | { $el: HTMLElement }>()
const selected = computed(() =>
  props.options.find((item) => item.value === props.modelValue),
)

/** 获取 H5 元素，兼容 uni-view 的组件引用。 */
function rootElement(): HTMLElement | undefined {
  let element: HTMLElement | undefined

  // #ifdef H5
  element = root.value instanceof HTMLElement ? root.value : root.value?.$el
  // #endif

  return element
}

/** 关闭菜单，并在需要时将焦点还给触发按钮。
 * @param restore 是否恢复键盘焦点。
 */
function close(restore = false) {
  open.value = false

  // #ifdef H5
  if (restore) {
    rootElement()?.querySelector<HTMLButtonElement>('.select-trigger')?.focus()
  }
  // #endif
}

/** 切换菜单，并定位当前选择。 */
async function toggle() {
  if (props.disabled || !props.options.length) {
    return
  }

  if (open.value) {
    close()

    return
  }

  active.value = Math.max(
    0,
    props.options.findIndex((item) => item.value === props.modelValue),
  )

  open.value = true

  await nextTick()

  if (!position) {
    focusOption()
  }
}

/** 将焦点移到当前高亮选项，自动滚动至可见位置。 */
function focusOption() {
  // #ifdef H5
  rootElement()
    ?.querySelector<HTMLButtonElement>(`[data-option="${active.value}"]`)
    ?.focus()
  // #endif
}

/** 提交选项并关闭菜单。
 * @param value 所选选项标识。
 */
function select(value: string) {
  emit('update:modelValue', value)

  close(true)
}

/** Close the picker and hand off the selected row for editing.
 * @param value Identifier of the row to edit.
 */
function edit(value: string) {
  close()

  emit('edit', value)
}

/** 处理菜单方向键、确认键和退出键。
 * @param event 选择器的键盘事件。
 */
async function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement

  if (event.key === 'Enter' || event.key === ' ') {
    if (target.hasAttribute('data-edit-option')) {
      return
    }

    event.preventDefault()

    if (open.value && target.hasAttribute('data-option')) {
      select(props.options[active.value].value)
    } else {
      await toggle()
    }
  } else if (event.key === 'Escape' && open.value) {
    event.preventDefault()

    event.stopPropagation()

    close(true)
  } else if (event.key === 'Tab') {
    if (!props.options.some(({ editable }) => editable)) {
      close()
    }
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()

    if (!open.value) {
      await toggle()

      return
    }

    const last = props.options.length - 1

    active.value =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? last
          : (active.value +
              (event.key === 'ArrowDown' ? 1 : -1) +
              props.options.length) %
            props.options.length

    focusOption()
  }
}

/** Keep keyboard access to row actions and dismiss when focus leaves the picker.
 * @param event Focus leaving a picker control.
 */
function onFocusout(event: FocusEvent) {
  // #ifdef H5
  if (
    props.options.some(({ editable }) => editable) &&
    event.relatedTarget &&
    !rootElement()?.contains(event.relatedTarget as Node)
  ) {
    close()
  }
  // #endif
}

/** 点击选择器以外区域时收起菜单。
 * @param event 页面指针事件。
 */
function onOutside(event: PointerEvent) {
  if (!rootElement()?.contains(event.target as Node)) {
    close()
  }
}

// #ifdef H5
/** 表单滚动后跟随按钮，菜单自己的滚动不改变定位。
 * @param event 滚动事件。
 */
function onScroll(event: Event) {
  if (
    event.target instanceof Node &&
    event.target.contains(rootElement() ?? null)
  ) {
    void position?.update()
  }
}

watch(
  () => position?.style.value,
  (style, previous) => {
    if (
      open.value &&
      style &&
      style.visibility !== 'hidden' &&
      previous?.visibility === 'hidden'
    ) {
      focusOption()
    }
  },
  { flush: 'post' },
)

watch(open, (visible, _, onCleanup) => {
  if (!visible) {
    return
  }

  document.addEventListener('pointerdown', onOutside)

  if (props.positioning === 'fixed') {
    document.addEventListener('scroll', onScroll, true)
  }

  onCleanup(() => {
    document.removeEventListener('pointerdown', onOutside)

    document.removeEventListener('scroll', onScroll, true)
  })
})

// #endif

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      close()
    }
  },
)
</script>

<template>
  <view
    ref="root"
    class="app-select"
    :class="{
      'app-select-inline': inline,
      'app-select-inline-menu': inlineMenu,
    }"
    @keydown="onKeydown"
    @focusout="onFocusout"
  >
    <button
      :id="position?.anchorId"
      hover-class="none"
      class="select-trigger workspace-surface-control"
      type="button"
      :disabled="disabled || !options.length"
      role="button"
      :tabindex="disabled || !options.length ? -1 : 0"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-label="label"
      @click="toggle"
    >
      <text class="select-label">{{ selected?.label || '默认模型' }}</text>

      <AppIcon
        name="chevron"
        :size="12"
        class="select-chevron"
        :class="{ open }"
      />
    </button>

    <view v-if="open && !inline" class="select-dismiss" @click="close()" />
    <!-- #ifndef H5 -->
    <view
      v-if="open && inline && floating"
      class="select-dismiss"
      @click="close()"
    />
    <!-- #endif -->

    <MotionPresence
      :visible="open"
      class="select-panel workspace-surface-control"
      :class="{ 'select-panel-fixed': positioning === 'fixed' }"
      :style="panelStyle"
      role="listbox"
      :aria-label="label"
    >
      <text v-if="!inline" class="select-caption">{{ label }}</text>

      <view
        v-for="(option, index) in options"
        :key="option.value"
        class="select-row"
      >
        <button
          hover-class="none"
          class="select-option"
          :class="
            modelValue === option.value &&
            'workspace-surface-control workspace-selection-surface'
          "
          type="button"
          role="option"
          :aria-selected="modelValue === option.value"
          :data-option="index"
          :tabindex="active === index ? 0 : -1"
          @click="select(option.value)"
        >
          <text>{{ option.label }}</text>

          <AppIcon v-if="modelValue === option.value" name="check" :size="15" />
        </button>
        <button
          v-if="option.editable"
          class="select-edit icon-button"
          hover-class="none"
          type="button"
          role="button"
          tabindex="0"
          data-edit-option
          :aria-label="(editLabel || '编辑') + '：' + option.label"
          @click.stop="edit(option.value)"
        >
          <AppIcon name="edit" :size="14" svg />
        </button>
      </view>
    </MotionPresence>
  </view>
</template>

<style scoped lang="scss">
.app-select {
  position: relative;
  min-width: 0;
}
.select-dismiss {
  position: fixed;
  inset: 0;
  z-index: 39;
}
.select-trigger {
  border: 0;
  box-shadow: none;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 32px;
  max-width: 170px;
  padding: 0 var(--workspace-select-padding-inline, 7px);
  border-radius: var(--radius-pill);
  color: var(--neutral-dd);
  font-size: 12px;
}
.select-trigger::after {
  border: 0;
}
.select-label {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.select-chevron {
  transform: rotate(90deg);
  transition: transform 200ms ease;
}
.select-chevron.open {
  transform: rotate(-90deg);
}
.select-panel {
  position: absolute;
  z-index: 40;
  right: 0;
  top: calc(100% + 8px);
  display: flex;
  flex-direction: column;
  width: max-content;
  min-width: 160px;
  max-width: min(280px, calc(100vw - 32px));
  max-height: min(320px, 48vh);
  overflow-y: auto;
  padding: 6px;
  border-radius: var(--radius-12);
  background: var(--surface-raised);
  box-shadow: none;
  transform-origin: bottom right;
}
.select-panel-fixed {
  overscroll-behavior: contain;
}
.select-caption {
  padding: 8px 10px;
  font-size: 11px;
  color: var(--neutral-88);
}
.select-row {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}
.select-row .select-option {
  flex: 1;
  min-width: 0;
}
.select-row .select-edit {
  flex: 0 0 34px;
  width: 34px;
  height: 34px;
}
.select-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 38px;
  flex-shrink: 0;
  padding: 9px 10px;
  border-radius: var(--radius-pill);
  text-align: left;
  color: var(--neutral-dd);
  font-size: 12px;
  transition: var(--workspace-button-transition, none);
}
.select-option[aria-selected='true'] {
  color: var(--neutral-ff);
  font-weight: var(--workspace-option-weight, inherit);
}
@media (hover: hover) {
  .select-option[aria-selected='false']:hover {
    background-color: var(--workspace-option-hover, var(--transparent));
  }
}
.select-option[aria-selected='true'] :deep(.app-icon) {
  filter: var(--workspace-option-icon, var(--icon-filter));
}
.select-option:focus-visible {
  outline-offset: -2px;
}
.app-select-inline .select-trigger {
  justify-content: space-between;
  width: 100%;
  max-width: none;
  min-height: 44px;
  height: auto;
  padding: 8px 13px;
  border: 1px solid var(--neutral-33);
  background: var(--surface-input);
  font-size: 14px;
  text-align: left;
}
.app-select-inline .select-trigger:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.app-select-inline .select-label {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.app-select-inline-menu .select-panel {
  position: static;
  width: 100%;
  min-width: 0;
  max-width: none;
  max-height: min(220px, 42vh);
  margin-top: 6px;
}
.app-select-inline .select-option {
  width: 100%;
  font-size: 13px;
  overflow-wrap: anywhere;
}
@media (max-width: 699px) {
  .select-trigger {
    max-width: 135px;
    min-height: 36px;
    font-size: 11px;
    padding: 0 var(--workspace-select-padding-inline, 4px);
  }
}
</style>
