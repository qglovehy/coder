<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import AppIcon from './AppIcon.vue'

const props = withDefaults(
  defineProps<{
    title: string
    status?: string
    expanded?: boolean
    compact?: boolean
    icon?: string
  }>(),
  { expanded: undefined, status: undefined, icon: undefined },
)
const emit = defineEmits<{ 'update:expanded': [value: boolean] }>()
const localExpanded = ref(false)
const expanded = computed(() => props.expanded ?? localExpanded.value)
const rendered = ref(expanded.value)
let releaseTimer: ReturnType<typeof setTimeout> | undefined

/** 切换面板并同步可选的受控展开状态。 */
function toggle() {
  localExpanded.value = !expanded.value

  emit('update:expanded', localExpanded.value)
}

watch(expanded, (value) => {
  clearTimeout(releaseTimer)

  if (value) {
    rendered.value = true
  } else {
    // 关闭动画结束后释放大段工具输出，未展开过的面板不挂载输出。
    releaseTimer = setTimeout(() => {
      rendered.value = false
    }, 260)
  }
})

onBeforeUnmount(() => {
  clearTimeout(releaseTimer)
})
</script>

<template>
  <view class="collapse-panel" :class="{ compact }">
    <button
      hover-class="none"
      class="panel-heading"
      :aria-expanded="expanded"
      @click="toggle"
    >
      <AppIcon
        :name="icon || 'chevron'"
        :size="12"
        class="panel-chevron"
        :class="{ expanded: expanded && !icon }"
      />

      <text class="panel-title">{{ title }}</text>

      <text v-if="status" class="panel-status">{{ status }}</text>

      <AppIcon
        v-if="icon"
        name="chevron"
        :size="12"
        class="panel-chevron"
        :class="{ expanded }"
      />
    </button>

    <view
      class="panel-collapse"
      :class="{ expanded }"
      :inert="!expanded || undefined"
      :aria-hidden="!expanded"
    >
      <view class="panel-content">
        <slot v-if="expanded || rendered" />
      </view>
    </view>
  </view>
</template>

<style scoped lang="scss">
.collapse-panel {
  border: 1px solid var(--surface-composer);
  border-radius: var(--radius-10);
  color: var(--neutral-aa);
}
.panel-heading {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  padding: 11px 13px;
  text-align: left;
  font-size: 13px;
}
.panel-status {
  font-size: 12px;
  color: var(--neutral-77);
  white-space: nowrap;
}
.compact {
  border: none;
  border-radius: var(--radius-none);
}
.compact .panel-heading {
  min-height: 24px;
  padding: 4px 0;
  gap: 6px;
  color: var(--neutral-77);
  font-size: 14px;
}
.compact .panel-heading,
.compact .panel-heading:hover,
.compact .panel-heading:active,
.compact .panel-heading:focus {
  background: var(--transparent);
}
.compact .panel-heading:hover,
.compact .panel-heading:focus-visible {
  color: var(--neutral-b5);
}
.compact .panel-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.compact .panel-status {
  flex-shrink: 0;
}
.panel-chevron {
  transition: transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.panel-chevron.expanded {
  transform: rotate(90deg);
}
.panel-collapse {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
    opacity 180ms ease;
}
.panel-collapse.expanded {
  grid-template-rows: 1fr;
  opacity: 1;
}
.panel-content {
  min-height: 0;
  overflow: hidden;
}
.panel-content :deep(pre) {
  margin: 0;
  padding: 0 14px 14px;
}
</style>
