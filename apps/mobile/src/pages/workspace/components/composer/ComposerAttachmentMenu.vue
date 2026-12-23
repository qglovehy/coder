<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import MotionPresence from '@/components/MotionPresence.vue'
import { usePopoverPosition } from '@/composables/usePopoverPosition'

const props = defineProps<{
  disabled?: boolean
  busy?: boolean
  imageDisabled?: boolean
  projectAvailable?: boolean
  projectPicking?: boolean
}>()
const emit = defineEmits<{
  pick: [kind: 'image' | 'file']
  project: []
}>()
const open = ref(false)
const position = usePopoverPosition(open, 170)
const projectBlocked = computed(
  () => !props.projectAvailable || props.busy || props.projectPicking,
)
const fileBlocked = computed(
  () => props.disabled || props.busy || props.projectPicking,
)

/** Close the attachment menu without changing the current draft. */
function dismiss() {
  open.value = false
}

/** Close the menu before opening the system attachment picker.
 * @param kind Requested attachment type.
 */
function pick(kind: 'image' | 'file') {
  if (fileBlocked.value || (kind === 'image' && props.imageDisabled)) {
    return
  }

  dismiss()

  emit('pick', kind)
}

/** Open the project picker from the attachment menu. */
function pickProject() {
  if (projectBlocked.value) {
    return
  }

  dismiss()

  emit('project')
}

watch(
  () => props.projectPicking,
  (picking) => {
    if (picking) {
      dismiss()
    }
  },
)

defineExpose({ dismiss })
</script>

<template>
  <view class="composer-attachment-menu">
    <button
      :id="position.anchorId"
      role="button"
      hover-class="none"
      class="icon-button attachment-trigger"
      :aria-label="
        projectPicking
          ? '正在选择目录'
          : projectAvailable
            ? '添加图片、文件或项目'
            : '添加图片或文件'
      "
      :aria-expanded="open"
      :aria-busy="projectPicking"
      :disabled="busy || projectPicking || (disabled && !projectAvailable)"
      @click="open = !open"
    >
      <view
        v-if="projectPicking"
        class="loading-orbit"
        style="width: 20px; height: 20px"
        aria-hidden="true"
      />
      <AppIcon v-else name="plus" :size="20" />
    </button>
    <view v-if="open" class="attachment-dismiss" @click="dismiss" />
    <MotionPresence
      :visible="open"
      class="attachment-menu"
      :style="position.style.value"
    >
      <button
        v-if="projectAvailable"
        role="button"
        hover-class="none"
        :disabled="projectBlocked"
        @click="pickProject"
      >
        <AppIcon name="folder" :size="18" /><text>选择项目目录</text>
      </button>
      <button
        role="button"
        hover-class="none"
        :disabled="fileBlocked || imageDisabled"
        @click="pick('image')"
      >
        <AppIcon name="picture" :size="18" /><text>添加图片</text>
      </button>
      <button
        role="button"
        hover-class="none"
        :disabled="fileBlocked"
        @click="pick('file')"
      >
        <AppIcon name="attachment" :size="18" /><text>添加文件</text>
      </button>
    </MotionPresence>
  </view>
</template>

<style scoped lang="scss">
.composer-attachment-menu {
  position: relative;
  flex: none;
}
.attachment-dismiss {
  position: fixed;
  inset: 0;
  z-index: 38;
}
.attachment-menu {
  position: absolute;
  bottom: calc(100% + 14px);
  left: 0;
  z-index: 39;
  display: flex;
  flex-direction: column;
  width: 160px;
  padding: 5px;
  border: 1px solid var(--attachment-border);
  border-radius: var(--radius-12);
  background: var(--attachment-background);
}
.attachment-menu button {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 8px 10px;
  border-radius: var(--radius-8);
  font-size: 13px;
  text-align: left;
}
</style>
