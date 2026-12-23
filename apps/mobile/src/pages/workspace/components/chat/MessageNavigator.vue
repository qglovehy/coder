<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RemoteTurn } from '@/types/protocol'
import AppIcon from '@/components/AppIcon.vue'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'

const props = defineProps<{
  turns: RemoteTurn[]
  threadId: string
  activeMessageId: string
  loading?: boolean
}>()
const emit = defineEmits<{ select: [turnId: string, itemId: string] }>()
const expanded = ref(false)
const previewId = ref('')
const entries = computed(() =>
  props.turns.flatMap((turn) => {
    return turn.items
      .filter((item) => item.type === 'userMessage')
      .map((prompt) => ({
        id: JSON.stringify([turn.id, prompt.id]),
        turnId: turn.id,
        itemId: prompt.id,
        text:
          prompt.text ||
          prompt.attachments?.map((file) => file.name).join('、') ||
          '附件',
      }))
  }),
)
const preview = computed(() =>
  entries.value.find((entry) => entry.id === previewId.value),
)
const previewIndex = computed(() =>
  entries.value.findIndex((entry) => entry.id === previewId.value),
)

useOutsideDismiss(expanded, '.message-navigator')

/** 收起会话历史弹层并清除当前预览。 */
function close() {
  expanded.value = false

  previewId.value = ''
}

watch(() => props.threadId, close)

/** 跳转到消息对应的任务，并收起手机消息目录。
 * @param entryId 包含任务与消息标识的目录条目标识。
 */
function select(entryId: string) {
  if (props.loading) {
    return
  }
  const entry = entries.value.find((item) => item.id === entryId)

  if (entry) {
    emit('select', entry.turnId, entry.itemId)
  }

  close()
}
</script>

<template>
  <view
    v-if="expanded && entries.length"
    class="outline-dismiss"
    @click.stop="close"
    @touchmove.stop.prevent
  />

  <view
    v-if="entries.length"
    class="message-navigator"
    :class="{ expanded }"
    @mouseleave="previewId = ''"
  >
    <button
      hover-class="none"
      class="outline-toggle"
      aria-label="消息目录"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <AppIcon name="menu" :size="16" />
    </button>

    <view class="outline-entries" role="navigation" aria-label="对话消息导航">
      <view
        v-for="(entry, index) in entries"
        :key="entry.id"
        class="outline-entry"
      >
        <button
          hover-class="none"
          class="outline-tick"
          :class="{ 'is-current': entry.id === activeMessageId }"
          :aria-current="entry.id === activeMessageId ? 'location' : undefined"
          role="button"
          tabindex="0"
          :disabled="loading"
          :aria-label="
            '跳转到消息 ' + (index + 1) + '：' + entry.text.slice(0, 50)
          "
          @click="select(entry.id)"
          @keydown.enter.prevent="select(entry.id)"
          @keydown.space.prevent="select(entry.id)"
          @mouseenter="previewId = entry.id"
          @focus="previewId = entry.id"
          @blur="previewId = ''"
        >
          <view class="tick-line" />

          <text class="mobile-preview">{{ entry.text.slice(0, 80) }}</text>
        </button>
      </view>
    </view>

    <view class="outline-preview" :class="{ visible: Boolean(preview) }">
      <text class="preview-title">{{ preview?.text.slice(0, 80) }}</text>

      <text class="preview-body">{{ preview?.text.slice(0, 240) }}</text>

      <text class="preview-hint"
        >第 {{ previewIndex + 1 }} 条消息 · 点击定位</text
      >
    </view>
  </view>
</template>

<style scoped lang="scss">
.message-navigator {
  position: absolute;
  z-index: 8;
  left: 7px;
  top: 24px;
  bottom: 24px;
  display: flex;
  flex-direction: column;
  width: 18px;
}
.outline-toggle,
.outline-dismiss,
.mobile-preview {
  display: none;
}
.outline-entries {
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: clip;
  min-height: 0;
  padding: 12px 0;
  scrollbar-width: none !important;
  overscroll-behavior: contain;
  -webkit-mask-image: linear-gradient(
    to bottom,
    var(--transparent),
    var(--neutral-ff) 12px,
    var(--neutral-ff) calc(100% - 12px),
    var(--transparent)
  );
  mask-image: linear-gradient(
    to bottom,
    var(--transparent),
    var(--neutral-ff) 12px,
    var(--neutral-ff) calc(100% - 12px),
    var(--transparent)
  );
}
.outline-entries::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
}
.outline-entry {
  flex-shrink: 0;
}
.outline-tick {
  display: flex;
  align-items: center;
  min-height: 13px;
  width: 18px;
  justify-content: center;
}
.tick-line {
  width: 8px;
  height: 1.5px;
  border-radius: var(--radius-2);
  background: var(--navigator-inactive);
  transition:
    width 180ms ease,
    background 180ms ease;
}
.outline-entry:hover .tick-line,
.outline-entry:focus-within .tick-line {
  width: 12px;
}
.outline-tick.is-current .tick-line {
  background: var(--navigator-active);
}
.outline-preview {
  position: absolute;
  left: 30px;
  top: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 300px;
  max-width: calc(100vw - 64px);
  max-height: calc(var(--viewport-height, 100vh) - 120px);
  overflow: hidden;
  box-sizing: border-box;
  padding: 14px 16px;
  border: 1px solid var(--neutral-49);
  border-radius: var(--radius-13);
  color: var(--neutral-dd);
  background: var(--neutral-34);
  box-shadow: none;
  pointer-events: none;
  visibility: hidden;
  opacity: 0;
  transform: translateX(-4px);
  transition:
    opacity 160ms ease,
    transform 160ms ease,
    visibility 160ms;
}
.outline-preview.visible {
  visibility: visible;
  opacity: 1;
  transform: translateX(0);
}
.preview-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
}
.preview-body {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.7;
}
.preview-hint {
  font-size: 12px;
  color: var(--neutral-aa);
}
@media (max-width: 699px) {
  .outline-dismiss {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 7;
  }
  .message-navigator {
    left: auto;
    right: 12px;
    top: 8px;
    bottom: auto;
    width: auto;
    align-items: flex-end;
  }
  .outline-toggle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border: 1px solid var(--neutral-33);
    border-radius: var(--radius-8);
    color: var(--neutral-aa);
    background: var(--surface-panel);
  }
  .outline-entries {
    display: none;
    -webkit-mask-image: none;
    mask-image: none;
  }
  .expanded .outline-entries {
    display: flex;
    width: min(300px, calc(100vw - 32px));
    max-height: min(40vh, calc(var(--viewport-height, 100vh) - 136px));
    box-sizing: border-box;
    margin-top: 6px;
    padding: 12px 6px;
    background: var(--surface-raised);
    border: 1px solid var(--neutral-3a);
    border-radius: var(--radius-12);
    box-shadow: none;
  }
  .outline-tick {
    min-height: 42px;
    width: 100%;
    padding: 8px;
    gap: 10px;
    justify-content: flex-start;
  }
  .tick-line {
    flex-shrink: 0;
  }
  .mobile-preview {
    display: block;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: 13px;
  }
  .outline-preview {
    display: none;
  }
}
</style>
