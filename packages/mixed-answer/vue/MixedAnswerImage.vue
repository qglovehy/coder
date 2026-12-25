<script setup lang="ts">
import { useMixedHost } from './host'
import { ref, watch } from 'vue'

const { AttachmentPreview, imageContextMenu } = useMixedHost()

const props = defineProps<{
  assetId?: string
  url?: string
  alt: string
  caption?: string
  load?: (id: string) => Promise<string>
  fit?: boolean
  thumbnail?: boolean
}>()
const emit = defineEmits<{
  preview: [image: { name: string; source: string }]
}>()
const source = ref('')
const failed = ref(false)
const preview = ref(false)
const revision = ref(0)

watch(
  () => [props.assetId, props.url, props.load, revision.value] as const,
  async ([id, url, load], _previous, cleanup) => {
    let active = true

    cleanup(() => {
      active = false
    })

    source.value = url || ''

    failed.value = !url && (!id || !load)

    preview.value = false

    if (!url && id && load) {
      try {
        const image = await load(id)

        if (active) {
          source.value = image

          failed.value = !image
        }
      } catch {
        if (active) {
          failed.value = true
        }
      }
    }
  },
  { immediate: true },
)

/** Retry loading this image after a network or decode failure. */
function retry() {
  revision.value++
}

/** Open the image via the surrounding gallery or its inline preview. */
function openPreview() {
  if (props.fit) {
    emit('preview', { name: props.alt, source: source.value })
  } else {
    preview.value = true
  }
}
</script>

<template>
  <view class="mixed-image" :class="{ 'mixed-image-fit': fit }">
    <image
      v-if="source && !failed"
      :key="revision"
      class="mixed-photo"
      :class="{ 'mixed-thumbnail workspace-surface-control': thumbnail }"
      :mode="fit || thumbnail ? 'aspectFit' : 'widthFix'"
      :src="source"
      role="button"
      tabindex="0"
      :aria-label="'查看原图：' + alt"
      @click="openPreview"
      @keydown.enter.prevent="openPreview"
      @keydown.space.prevent="openPreview"
      @contextmenu="imageContextMenu?.($event, source)"
      @error="failed = true"
    />
    <view
      v-else
      class="mixed-image-state"
      :class="{ 'mixed-thumbnail workspace-surface-control': thumbnail }"
      role="status"
    >
      <text>{{ failed ? '图片不可用 · ' + alt : '正在加载图片…' }}</text>
      <button
        v-if="failed && (url || (assetId && load))"
        class="text-button workspace-surface-control"
        hover-class="none"
        @click="retry"
      >
        重试
      </button>
    </view>
    <text v-if="caption" :class="{ 'mixed-thumbnail-caption': thumbnail }">
      {{ caption }}
    </text>
    <AttachmentPreview
      v-if="preview && !failed"
      :name="alt"
      :source="source"
      @close="preview = false"
    />
  </view>
</template>

<style scoped>
.mixed-image {
  display: grid;
  gap: 6px;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.mixed-photo {
  display: block;
  cursor: zoom-in;
  width: 100%;
  max-width: 600px;
}
.mixed-image-state {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  min-height: 72px;
  color: var(--neutral-aa);
}
.mixed-image-fit,
.mixed-image-fit .mixed-photo {
  height: 100%;
}
.mixed-image-fit .mixed-photo {
  max-width: none;
}
.mixed-thumbnail {
  box-sizing: border-box;
  aspect-ratio: 4 / 3;
  height: auto;
  max-width: none;
  border-radius: var(--radius-8, 8px);
  background-color: var(--surface-raised, transparent);
}
.mixed-photo.mixed-thumbnail {
  overflow: hidden;
  object-fit: contain;
}
.mixed-photo.mixed-thumbnail:focus-visible {
  outline: 2px solid var(--control-accent, currentColor);
  outline-offset: -2px;
}
.mixed-image-state.mixed-thumbnail {
  padding: 8px;
  text-align: center;
}
.mixed-thumbnail-caption {
  white-space: pre-wrap;
}
</style>
