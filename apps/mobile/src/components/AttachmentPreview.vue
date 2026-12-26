<script setup lang="ts">
import {
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'
import MotionPresence from './MotionPresence.vue'
import AppIcon from './AppIcon.vue'
import { useImageZoom } from '../composables/useImageZoom'
// #ifdef APP-PLUS
import { useAppImagePreview } from '../composables/useAppImagePreview'
// #endif
// #ifdef H5
import ImageCopyMenu from './ImageCopyMenu.vue'
// #endif

const props = defineProps<{
  source: string
  name: string
  flowchart?: boolean
  fullscreen?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const instance = getCurrentInstance()
const imageStyle = ref<Record<string, string>>({})
const stage = ref<HTMLElement | { $el?: HTMLElement }>()
const zoom = useImageZoom()
let appPreview: ReturnType<typeof useAppImagePreview> | undefined

// #ifdef APP-PLUS
appPreview = useAppImagePreview(props, () => emit('close'))
// #endif
// #ifdef H5
const overlayTarget = ref<HTMLElement>()
const copyMenu = ref<InstanceType<typeof ImageCopyMenu>>()
// #endif
let dimensions = { width: 0, height: 0 }
let revision = 0

/** Fit the image element to its visible content so surrounding space remains clickable. */
async function fitImage() {
  const ticket = ++revision

  if (!props.source || !dimensions.width || !dimensions.height) {
    return
  }

  await nextTick()

  if (ticket !== revision) {
    return
  }

  // #ifdef H5
  if (props.flowchart) {
    const element = stage.value
    const bounds =
      element instanceof HTMLElement
        ? element.getBoundingClientRect()
        : element?.$el?.getBoundingClientRect()

    if (bounds) {
      applyFit(bounds)
    }

    return
  }
  // #endif
  const query = uni.createSelectorQuery().in(instance?.proxy)

  query.select('.attachment-image-stage').boundingClientRect()

  query.exec((results) => {
    const bounds = results[0] as
      { width: number; height: number; left?: number; top?: number } | undefined

    if (ticket !== revision || !bounds?.width || !bounds.height) {
      return
    }

    applyFit(bounds)
  })
}

/** 根据可用空间计算图片的初始尺寸。
 * @param bounds 预览舞台在视口中的位置和尺寸。
 */
function applyFit(bounds: {
  width: number
  height: number
  left?: number
  top?: number
}) {
  if (!bounds.width || !bounds.height) {
    return
  }
  const scale = Math.min(
    bounds.width / dimensions.width,
    bounds.height / dimensions.height,
    props.flowchart ? 1 : Infinity,
  )
  const size = {
    width: dimensions.width * scale,
    height: dimensions.height * scale,
  }

  imageStyle.value = { width: size.width + 'px', height: size.height + 'px' }

  zoom.fit(bounds, size)
}

/** Read the native image dimensions after loading.
 * @param event Cross-platform image load event.
 */
async function onImageLoad(event: Event) {
  const detail = (event as CustomEvent<{ width: number; height: number }>)
    .detail
  const image = event.target as HTMLImageElement | null

  dimensions = detail || {
    width: image?.naturalWidth || 0,
    height: image?.naturalHeight || 0,
  }

  await fitImage()
}

watch(
  () => props.source,
  () => {
    revision++

    dimensions = { width: 0, height: 0 }

    imageStyle.value = {}

    zoom.reset()
  },
)

// #ifdef H5
watch(
  () => [props.flowchart, stage.value] as const,
  ([flowchart, element]) => {
    if (flowchart && element) {
      const host = element instanceof HTMLElement ? element : element.$el

      host?.parentElement
        ?.querySelector<HTMLElement>('[aria-label="关闭流程图预览"]')
        ?.focus({ preventScroll: true })
    }
  },
  { flush: 'post' },
)
// #endif

/** 只允许普通留白点击关闭，避免缩放和拖动后的合成点击关闭预览。 */
function closePreview() {
  if (zoom.canClose()) {
    emit('close')
  }
}

/** Show the image clipboard action without closing the preview.
 * @param event Browser context-menu event.
 */
function copyContext(event: MouseEvent) {
  // #ifdef H5
  copyMenu.value?.open(event, props.source)
  // #endif
}

/** 利用 App 的长按事件提供图片复制菜单。
 * @param event 图片收到的长按事件。
 */
function copyOnLongPress(event: Event) {
  if (appPreview && !props.flowchart) {
    event.stopPropagation()

    appPreview.showCopyMenu()
  }
}

onMounted(() => {
  // #ifdef H5
  if (typeof document !== 'undefined') {
    overlayTarget.value =
      instance?.vnode.el?.parentElement?.closest('.workspace') ?? document.body
  }

  // #endif
  uni.onWindowResize(fitImage)
})

onBeforeUnmount(() => {
  revision++

  uni.offWindowResize(fitImage)
})
</script>

<template>
  <!-- #ifdef H5 -->
  <Teleport :to="overlayTarget" :disabled="!overlayTarget || flowchart">
    <!-- #endif -->
    <MotionPresence
      :visible="!appPreview?.delegated && Boolean(source)"
      class="dialog-backdrop attachment-preview"
      :class="{
        'attachment-preview-flowchart': flowchart,
        'attachment-preview-fullscreen': fullscreen,
      }"
      @click="closePreview"
    >
      <view class="attachment-preview-body">
        <view class="attachment-preview-header" @click.stop>
          <text class="ellipsis">{{ name }}</text>

          <view class="attachment-preview-actions">
            <template v-if="flowchart">
              <button
                hover-class="none"
                class="icon-button"
                aria-label="缩小流程图"
                data-tooltip="缩小"
                :disabled="zoom.scale.value <= 1"
                @click="zoom.setScale(zoom.scale.value / 1.25)"
              >
                <text class="attachment-preview-minus" aria-hidden="true" />
              </button>

              <button
                hover-class="none"
                class="attachment-preview-scale"
                aria-label="重置流程图缩放"
                data-tooltip="恢复初始大小"
                @click="zoom.setScale(1)"
              >
                {{ Math.round(zoom.scale.value * 100) }}%
              </button>

              <button
                hover-class="none"
                class="icon-button"
                aria-label="放大流程图"
                data-tooltip="放大"
                :disabled="
                  !imageStyle.width || zoom.scale.value >= zoom.maxScale
                "
                @click="zoom.setScale(zoom.scale.value * 1.25)"
              >
                <AppIcon name="plus" :size="18" />
              </button>
            </template>

            <button
              hover-class="none"
              class="icon-button"
              :aria-label="flowchart ? '关闭流程图预览' : '关闭图片预览'"
              @click="emit('close')"
            >
              <AppIcon name="close" :size="20" />
            </button>
          </view>
        </view>

        <view
          ref="stage"
          class="attachment-image-stage"
          :class="{
            'attachment-image-stage--zoomed': zoom.scale.value > 1,
            'attachment-image-stage--dragging': zoom.dragging.value,
          }"
          @wheel.prevent="zoom.wheel"
          @mousedown="zoom.startMouse"
          @touchstart="zoom.startTouch"
          @touchmove.stop.prevent="zoom.moveTouch"
          @touchend="zoom.endTouch"
          @touchcancel="zoom.endTouch"
        >
          <image
            :key="source"
            class="attachment-full-image"
            :src="source"
            :style="{ ...imageStyle, ...zoom.style.value }"
            mode="aspectFit"
            @load="onImageLoad"
            @click.stop
            @dragstart.prevent
            @contextmenu="copyContext"
            @longpress="copyOnLongPress"
          />
        </view>
      </view>
    </MotionPresence>
    <!-- #ifdef H5 -->
    <ImageCopyMenu v-if="source" :key="source" ref="copyMenu" />
  </Teleport>
  <!-- #endif -->
</template>

<style scoped lang="scss">
.attachment-preview {
  z-index: 130;
}
.attachment-preview.attachment-preview-fullscreen {
  padding: var(--safe-inset-top, 0px) max(12px, var(--safe-inset-right, 0px))
    var(--safe-inset-bottom, 0px) max(12px, var(--safe-inset-left, 0px));
}
.attachment-preview.attachment-preview-flowchart {
  padding: max(12px, var(--safe-inset-top, 0px))
    max(12px, var(--safe-inset-right, 0px))
    max(12px, var(--safe-inset-bottom, 0px))
    max(12px, var(--safe-inset-left, 0px));
  background: var(--surface-canvas);
}
:is(.attachment-preview-flowchart, .attachment-preview-fullscreen)
  .attachment-preview-body {
  max-width: none;
  max-height: none;
}
.attachment-preview-body {
  width: 100%;
  max-width: 1100px;
  height: 100%;
  max-height: 90vh;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.attachment-preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  flex-shrink: 0;
}
.attachment-preview-header text {
  min-width: 0;
  font-size: 14px;
}
.attachment-preview-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.attachment-preview-flowchart .attachment-preview-actions button {
  min-width: 36px;
  min-height: 36px;
}
.attachment-preview-flowchart .attachment-preview-actions button:disabled {
  opacity: 0.38;
}
.attachment-preview-scale {
  padding: 0 6px;
  border-radius: var(--radius-6);
  color: var(--neutral-dd);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.attachment-preview-minus {
  width: 11px;
  height: 1px;
  background: currentColor;
}
.attachment-image-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  height: 0;
  min-height: 0;
  overflow: hidden;
  touch-action: none;
  user-select: none;
}
.attachment-image-stage--zoomed {
  cursor: grab;
}
.attachment-image-stage--dragging {
  cursor: grabbing;
}
.attachment-full-image {
  height: 100%;
  width: 100%;
  max-width: 100%;
  max-height: 100%;
  min-height: 0;
  flex-shrink: 0;
  transform-origin: center;
}
</style>
