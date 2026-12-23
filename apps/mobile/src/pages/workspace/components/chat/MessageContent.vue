<script setup lang="ts">
import AppScrollView from '@/components/AppScrollView.vue'
import { computed } from 'vue'
import type { RemoteAttachment, RemoteItem } from '@/types/protocol'
import MarkdownContent from '@/components/MarkdownContent.vue'
import MixedAnswerContent from '@/components/MixedAnswerContent.vue'
import {
  conversationStreamingMarkdown,
  mixedAnswerImageIds,
  type MixedAnswer,
} from '@coder/mixed-answer/source'
import { readAttachmentImage } from '@/services/attachments'
import { useWebPage } from '@/composables/useWebPage'
import { openMessageResource } from '@/services/resourceLinks'
import CollapsePanel from '@/components/CollapsePanel.vue'
import MessageAttachments from './MessageAttachments.vue'
import MessageImage from './MessageImage.vue'
import { toolHeading } from '@/services/toolPresentation'
import { toolStatusLabels } from '@/dictionaries/tool'
import AppIcon from '@/components/AppIcon.vue'
import { skillReferences } from '@coder/protocol/skillReferences'
import { localizeUsageLimitError } from '@/services/usageLimitError'

const props = defineProps<{
  item: RemoteItem
  expanded: boolean
  projectId: string
  threadId?: string
  hideImages?: boolean
  liquidGlass?: boolean
  streaming?: boolean
  remoteImages?: boolean
  presentation?: MixedAnswer
  mixedAssets?: RemoteAttachment[]
}>()
const emit = defineEmits<{ 'update:expanded': [value: boolean] }>()
const webPage = useWebPage()
const toolAttachments = computed(
  () =>
    props.item.attachments?.filter(
      (file) => !props.hideImages || file.kind !== 'image',
    ) || [],
)
const title = computed(() => toolHeading(props.item))
const replyMarkdown = computed(() =>
  conversationStreamingMarkdown(
    props.item.text ?? '',
    props.streaming === true,
  ),
)
const visibleAttachments = computed(() => {
  const mixedImages = props.presentation && !props.streaming
    ? mixedAnswerImageIds(props.presentation)
    : undefined

  return props.item.attachments?.filter(({ id }) => !mixedImages?.has(id))
})

/** Read an original image already registered to this assistant message.
 * @param id Opaque message attachment identifier.
 */
const loadMixedImage = computed(() => {
  const assets = props.mixedAssets ?? props.item.attachments
  const projectId = props.projectId

  return (id: string) => {
    const image = assets?.find((file) => file.id === id && file.kind === 'image' && !file.unavailableReason)

    return image ? readAttachmentImage(projectId, image) : Promise.reject(new Error('图片不可用'))
  }
})
const userParts = computed(() => {
  const text = props.item.text
  const parts: { text: string; name?: string; path?: string }[] = []
  let offset = 0

  for (const reference of skillReferences(text)) {
    if (reference.start > offset) {
      parts.push({ text: text.slice(offset, reference.start) })
    }

    parts.push({
      text: '$' + reference.name,
      name: reference.name,
      path: reference.path,
    })

    offset = reference.end
  }

  if (offset < text.length) {
    parts.push({ text: text.slice(offset) })
  }

  return parts
})
</script>

<template>
  <view
    v-if="item.type === 'userMessage'"
    class="user-message"
    :class="{ 'liquid-glass': liquidGlass }"
  >
    <MessageAttachments
      v-if="item.attachments?.length"
      :files="item.attachments"
      :project-id="projectId"
    />

    <view class="user-text">
      <text
        v-for="(part, index) in userParts"
        :key="index"
        selectable
        :class="{ 'skill-reference': part.name }"
        :data-tooltip="part.path"
        :aria-label="part.name ? '技能：' + part.name : undefined"
        >{{ part.text }}</text
      >
    </view>

    <text
      v-if="item.id.startsWith('steer_') && item.status === 'sending'"
      class="submission-status"
      role="status"
      aria-live="polite"
      >正在提交引导…</text
    >
  </view>

  <!-- 回复经过禁用原始 HTML 的 Markdown 解析及 DOMPurify 清理。 -->
  <view v-else-if="item.type === 'agentMessage'" class="agent-reply">
    <MixedAnswerContent
      v-if="presentation && !streaming"
      :answer="presentation"
      :load-image="loadMixedImage"
      @link="openMessageResource($event, projectId)"
      @read-webpage="webPage.open"
    />
    <MarkdownContent
      v-else-if="replyMarkdown.trim()"
      class="agent-message markdown"
      :source="replyMarkdown"
      :streaming="streaming"
      :remote-images="remoteImages"
      document-emphasis
      reply-layout
      @link="openMessageResource($event, projectId)"
      @read-webpage="webPage.open"
    />
    <MessageAttachments
      v-if="visibleAttachments?.length"
      :files="visibleAttachments"
      :project-id="projectId"
    />
  </view>

  <view
    v-else-if="item.type === 'contextCompaction'"
    class="compaction-notice"
    role="status"
  >
    <AppIcon name="context-compact" :size="15" />

    <text>{{
      item.status === 'inProgress' || item.status === 'running'
        ? '正在压缩上下文…'
        : item.status === 'failed'
          ? '上下文压缩失败'
          : '上下文已自动压缩'
    }}</text>
  </view>

  <view
    v-else-if="item.type === 'retry'"
    class="retry-notice"
    role="status"
    aria-live="polite"
  >
    <AppIcon
      :name="
        item.status === 'inProgress'
          ? 'refresh'
          : item.status === 'failed'
            ? 'shield-alert'
            : 'check'
      "
      :size="15"
    />

    <text>{{ item.text }}</text>
  </view>

  <MessageImage
    v-else-if="item.type === 'imageView'"
    :project-id="projectId"
    :thread-id="threadId || ''"
    :item-id="item.id"
  />

  <view v-else class="tool-message">
    <CollapsePanel
      :title="title"
      compact
      :icon="item.type === 'commandExecution' ? 'terminal' : undefined"
      :status="
        item.type === 'commandExecution'
          ? undefined
          : toolStatusLabels[item.status || '']
      "
      :expanded="expanded"
      @update:expanded="emit('update:expanded', $event)"
    >
      <AppScrollView class="tool-output" scroll-y>
        <text selectable>{{ localizeUsageLimitError(item.text) }}</text>
      </AppScrollView>
    </CollapsePanel>

    <MessageAttachments
      v-if="toolAttachments.length"
      :files="toolAttachments"
      :project-id="projectId"
      screenshots
    />
  </view>
</template>

<style scoped lang="scss">
.user-message {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 85%;
  align-self: flex-end;
  padding: 14px 18px;
  border-radius: var(--radius-18);
  line-height: 1.75;
  font-size: 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.user-message:not(.liquid-glass) {
  background: var(--surface-raised);
}
.agent-message {
  font-size: 14px;
  line-height: 1.85;
  color: var(--neutral-dd);
  overflow-wrap: anywhere;
}
.agent-reply {
  min-width: 0;
}
.user-text,
.user-text text {
  -webkit-user-select: text;
  user-select: text;
}
.skill-reference {
  display: inline;
  padding: 2px 7px;
  border: 1px solid var(--neutral-55);
  border-radius: var(--radius-6);
  color: var(--text-link);
  background: var(--surface-dialog);
  font-weight: 600;
}
.submission-status {
  color: var(--neutral-aa);
  font-size: 13px;
}
.tool-message {
  color: var(--neutral-98);
  font-size: 13px;
}
.compaction-notice,
.retry-notice {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--neutral-98);
  font-size: 13px;
  line-height: 1.6;
}
.tool-output {
  font-family: ui-monospace, Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 340px;
  overflow-y: auto;
  line-height: 1.6;
  padding: 8px 0 12px;
}
@media (max-width: 699px) {
  .user-message {
    max-width: 92%;
    padding: 12px 14px;
  }
}
</style>
