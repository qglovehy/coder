<script setup lang="ts">
import {
  computed,
  defineComponent,
  h,
  onMounted,
  onScopeDispose,
  ref,
  watch,
} from 'vue'
import type {
  DesktopPetPose,
  DesktopPetScale,
  DesktopPetSettings,
} from '@coder/protocol/desktopPet'
import type { createPetRenderer } from '@/desktopPet/three/renderer.mjs'
import motions from '../../../../../../../scripts/desktop-pet/motions.json'

const props = defineProps<{
  settings: DesktopPetSettings
  scale: DesktopPetScale
  opacity: number
  energyColor: string
  charging: boolean
}>()
const surface = ref<HTMLCanvasElement>()
const NativeCanvas = defineComponent({
  setup: () => () => h('canvas', { ref: surface }),
})
const unavailable = ref(false)
const previewIcon = '/static/icons/desktop-pet.svg'
const previewSprite = ref(
  import.meta.env.VITE_CODER_RELEASE === '1'
    ? '/static/desktop-pet/xiaoma.png'
    : previewIcon,
)
const pose = ref<DesktopPetPose>('idle')
const previewLabel = computed(() => motions[pose.value].label || '待机')
let renderer: ReturnType<typeof createPetRenderer> | undefined
let disposed = false

onMounted(async () => {
  try {
    const { createPetRenderer } =
      await import('@/desktopPet/three/renderer.mjs')

    if (disposed) {
      return
    }

    if (!(surface.value instanceof HTMLCanvasElement)) {
      unavailable.value = true

      return
    }

    renderer = createPetRenderer(surface.value, (activity) => {
      pose.value = activity
    })

    renderer.configure(props.settings)

    renderer.setScale(props.scale)

    renderer.setEnergy(props.energyColor, props.charging)
  } catch {
    unavailable.value = true
  }
})

watch(
  () => props.settings,
  (settings) => renderer?.configure(settings),
)

watch(
  () => props.scale,
  (scale) => renderer?.setScale(scale),
)

watch(
  () => [props.energyColor, props.charging] as const,
  ([color, charging]) => renderer?.setEnergy(color, charging),
)

onScopeDispose(() => {
  disposed = true

  renderer?.dispose()
})
</script>

<template>
  <view class="three-preview">
    <view class="three-surface" :style="{ opacity: opacity / 100 }">
      <NativeCanvas
        v-show="!unavailable"
        class="three-canvas"
        :aria-label="`${settings.name}的 3D 预览`"
      />

      <image
        v-if="unavailable"
        class="three-fallback"
        :src="previewSprite"
        :style="{ scale: Number(scale) / 150 }"
        mode="aspectFit"
        @error="previewSprite = previewIcon"
      />
    </view>

    <text v-if="unavailable" class="three-note">当前浏览器无法使用实时 3D</text>
    <text v-else class="three-note three-pose">{{ previewLabel }}</text>
  </view>
</template>

<style scoped>
.three-preview {
  display: grid;
  justify-items: center;
  gap: 3px;
}
.three-surface {
  width: 100%;
}
.three-canvas,
.three-fallback {
  display: block;
  width: 100%;
  height: clamp(220px, 32cqi, 285px);
}
.three-canvas {
  touch-action: pan-y;
  cursor: grab;
}
.three-canvas:active {
  cursor: grabbing;
}
.three-note {
  color: var(--neutral-88);
  font-size: 12px;
}
.three-pose {
  min-height: 18px;
}
</style>
