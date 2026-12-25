<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { markdownWebLinks } from '@/services/markdown'
import { useTheme } from '@/composables/useTheme'
import type { RichTextImage } from './richTextEditor'
// #ifndef H5
import { onBeforeUnmount } from 'vue'
import MpHtml from 'mp-html/dist/uni-app/components/mp-html/mp-html.vue'
import {
  renderMarkdown,
  withNativeCodeCopyActions,
  withNativeFlowchartImages,
} from '@/services/markdown'
import { message } from '@/services/message'
// #endif
// #ifdef H5
import H5MarkdownContent from './H5MarkdownContent.vue'
// #endif
// #ifdef APP-PLUS
import AppFlowchartRenderer from './AppFlowchartRenderer.vue'
import AttachmentPreview from './AttachmentPreview.vue'
// #endif

const props = defineProps<{
  source: string
  format?: 'markdown' | 'html'
  streaming?: boolean
  remoteImages?: boolean
  images?: Readonly<Record<string, RichTextImage>>
  previewImages?: boolean
  hideWebpageAction?: boolean
  documentEmphasis?: boolean
  documentLists?: boolean
  replyLayout?: boolean
  compact?: boolean
}>()
const emit = defineEmits<{
  link: [url: string]
  'read-webpage': [url: string]
}>()
const theme = useTheme()
const failedImageUrls = shallowRef<ReadonlySet<string>>(new Set())

/** Retain the original image address as a link if loading fails.
 * @param source The URL from the image element.
 */
function markImageFailed(source: string) {
  if (props.remoteImages && !failedImageUrls.value.has(source)) {
    failedImageUrls.value = new Set([...failedImageUrls.value, source])
  }
}

// #ifndef H5
const plainLists = computed(() => props.replyLayout || props.documentLists)

/** Handle failures from the native Markdown image renderer.
 * @param event The node type and attributes reported by mp-html.
 */
function onNativeImageError(event: {
  source: string
  attrs?: { src?: string; 'data-src'?: string }
}) {
  const source = event.attrs?.src || event.attrs?.['data-src']

  if (event.source === 'img' && source) {
    markImageFailed(source)
  }
}

const nativeRender = computed(() => {
  const flowcharts: string[] = []
  const html =
    props.format === 'html'
      ? props.source
      : renderMarkdown(props.source, theme.value('--neutral-dd'), {
          streaming: props.streaming,
          remoteImages: props.remoteImages,
          images: props.images,
          previewImages: props.previewImages,
          documentEmphasis: props.documentEmphasis,
          failedImageUrls: failedImageUrls.value,
          unorderedItemStyle: plainLists.value ? undefined : listItemStyle,
          flowcharts,
        })

  return { html, flowcharts }
})

/** 外层保留分组，App 富文本用纯色背景画子项短线。
 * @param nested 当前无序列表是否嵌套在另一项中。
 */
function listItemStyle(nested: boolean) {
  if (!nested) {
    return (
      'margin:0 0 8px;padding:8px 12px;border-left:3px solid ' +
      theme.value('--neutral-66') +
      ';border-radius:var(--radius-8);background-color:' +
      theme.value('--surface-raised')
    )
  }
  const color = theme.value('--neutral-aa')

  return (
    'margin:0.4em 0 0;padding-left:1em;line-height:1.6;background:linear-gradient(' +
    color +
    ',' +
    color +
    ') 0 0.75em / 0.5em 0.1em no-repeat'
  )
}
const chartRequest = computed(() =>
  nativeRender.value.flowcharts.length
    ? JSON.stringify({
        sources: nativeRender.value.flowcharts,
        theme: theme.name.value,
      })
    : '',
)
const renderedCharts = shallowRef<{ request: string; images: string[] }>()
// 直接加载 App 图片，避免 mp-html 在正文更新后漏掉新图片。
let nativeLazyImages = computed(() => props.remoteImages)

// #ifdef APP-PLUS
nativeLazyImages = computed(() => false)
// #endif
// #ifdef APP-PLUS
const previewChart = shallowRef<{ index: number; source: string }>()
const previewImage = computed(() => {
  const chart = previewChart.value
  const rendered = renderedCharts.value

  return chart &&
    chart.source === nativeRender.value.flowcharts[chart.index] &&
    rendered?.request === chartRequest.value
    ? rendered.images[chart.index] || ''
    : ''
})
// #endif
const nativeHtml = computed(() => {
  const { html } = nativeRender.value
  const charts = renderedCharts.value

  return withNativeCodeCopyActions(
    charts && charts.request === chartRequest.value
      ? withNativeFlowchartImages(html, charts.images, theme.name.value)
      : html,
    theme.value('--neutral-aa'),
    theme.value('--surface-dialog'),
  )
})
let copying = false
let disposed = false
const tagStyle = computed(() => ({
  strong: 'font-weight:700',
  p: props.compact
    ? 'margin:0'
    : props.replyLayout
      ? 'margin:0 0 10px'
      : 'margin:0 0 14px',
  hr: 'border:0;border-top:1px solid ' + theme.value('--neutral-27'),
  a: 'color:' + theme.value('--text-link') + ';text-decoration:underline',
  img: 'max-width:100%;height:auto',
  pre:
    'padding:44px 16px 16px;border:var(--markdown-code-border-width,1px) solid ' +
    theme.value('--neutral-33') +
    ';border-radius:var(--radius-10);overflow-x:auto;background:var(--markdown-code-background,' +
    theme.value('--surface-dialog') +
    ');font-size:13px;font-weight:400;line-height:1.65;white-space:pre',
  code:
    'font-family:ui-monospace,Consolas,monospace;padding:2px 5px;background:' +
    theme.value('--neutral-27') +
    ';border-radius:var(--radius-4);font-size:0.9em;font-weight:400',
  ul: plainLists.value
    ? 'margin:0 0 10px;padding-left:1.45em;list-style-type:disc'
    : 'margin:0 0 14px;padding:0;list-style-type:none',
  ol: props.replyLayout
    ? 'margin:0 0 10px;padding-left:1.45em'
    : props.documentLists
      ? 'margin:0 0 10px;padding-left:2.15em'
      : 'padding-left:22px',
  li: plainLists.value ? 'margin:0 0 4px' : '',
  table: 'width:100%;border-collapse:collapse;font-size:13px;line-height:1.5',
  td:
    'min-width:84px;padding:8px;text-align:left;border-bottom:1px solid ' +
    theme.value('--neutral-27'),
  th:
    'min-width:84px;padding:8px;text-align:left;font-weight:650;background:' +
    theme.value('--surface-dialog') +
    ';border-block:1px solid ' +
    theme.value('--neutral-33'),
  blockquote: props.replyLayout
    ? 'margin:8px 0 12px;padding-left:12px;border-left:2px solid ' +
      theme.value('--neutral-55')
    : 'border-left:2px solid ' +
      theme.value('--neutral-55') +
      ';margin-left:0;padding-left:16px;color:' +
      theme.value('--neutral-aa'),
}))

/** 接收富文本组件的跨端链接事件。
 * @param attributes 被点击链接的属性，缺少 href 时提示不支持。
 */
function onLink(attributes: {
  href?: string
  'data-link-target'?: string
  'data-code-copy'?: string
  'data-flowchart-preview'?: string
}) {
  // #ifdef APP-PLUS
  if (attributes['data-flowchart-preview'] !== undefined) {
    const index = Number(attributes['data-flowchart-preview'])
    const source = nativeRender.value.flowcharts[index]

    if (source && renderedCharts.value?.request === chartRequest.value) {
      previewChart.value = { index, source }
    }

    return
  }
  // #endif

  if (attributes['data-code-copy'] !== undefined) {
    void copyCode(attributes['data-code-copy'])

    return
  }

  emit('link', attributes['data-link-target'] || attributes.href || '')
}

/** 复制点击时的代码快照，拦截重复操作并在剪贴板完成后反馈。
 * @param payload 复制入口携带的 URI 编码 JSON 字符串。
 */
async function copyCode(payload: string) {
  if (copying || disposed) {
    return
  }

  copying = true

  try {
    const code: unknown = JSON.parse(decodeURIComponent(payload))

    if (typeof code !== 'string') {
      throw new Error('无效的代码内容')
    }

    await new Promise<void>((resolve, reject) => {
      uni.setClipboardData({
        data: code,
        showToast: false,
        success: () => resolve(),
        fail: reject,
      })
    })

    if (!disposed) {
      message.success('已复制')
    }
  } catch {
    if (!disposed) {
      message.error('代码复制失败，请重试')
    }
  } finally {
    copying = false
  }
}

onBeforeUnmount(() => {
  disposed = true
})
// #endif

const links = computed(() =>
  props.format === 'html' || props.hideWebpageAction
    ? []
    : markdownWebLinks(props.source),
)

/** 选择要通过电脑获取正文的网页，取消时保留当前聊天。 */
function readWebPage() {
  if (links.value.length === 1) {
    emit('read-webpage', links.value[0])

    return
  }

  uni.showActionSheet({
    itemList: links.value.map((link) =>
      link.length > 70 ? link.slice(0, 67) + '…' : link,
    ),
    success: ({ tapIndex }) => emit('read-webpage', links.value[tapIndex]),
  })
}
</script>

<template>
  <view
    class="markdown-content"
    :class="{ 'markdown-content-compact': compact }"
  >
    <!-- #ifdef H5 -->
    <H5MarkdownContent
      :compact="compact"
      :source="source"
      :format="format"
      :streaming="streaming"
      :remote-images="remoteImages"
      :images="images"
      :preview-images="previewImages"
      :document-emphasis="documentEmphasis"
      :document-lists="documentLists"
      :reply-layout="replyLayout"
      :failed-image-urls="failedImageUrls"
      :theme="theme.name.value"
      @link="emit('link', $event)"
      @image-error="markImageFailed"
    />
    <!-- #endif -->

    <!-- #ifdef APP-PLUS -->
    <AppFlowchartRenderer
      v-if="chartRequest"
      :request="chartRequest"
      @rendered="renderedCharts = $event"
    />

    <AttachmentPreview
      v-if="previewChart"
      :source="previewImage"
      name="流程图预览"
      flowchart
      @close="previewChart = undefined"
    />
    <!-- #endif -->

    <!-- #ifndef H5 -->
    <!-- mp-html 只在加载正文时解析标签样式，主题色变化时重新加载。 -->
    <MpHtml
      :key="tagStyle.hr"
      :content="nativeHtml"
      :tag-style="tagStyle"
      container-style="font-family:sans-serif;font-weight:400;font-synthesis:weight"
      :copy-link="false"
      :preview-img="!!previewImages"
      :set-title="false"
      scroll-table
      :lazy-load="nativeLazyImages"
      selectable
      @linktap="onLink"
      @error="onNativeImageError"
    />
    <!-- #endif -->

    <button
      v-if="links.length"
      class="webpage-action"
      hover-class="none"
      @click="readWebPage"
    >
      通过电脑读取链接正文
    </button>
  </view>
</template>

<style scoped lang="scss">
.markdown-content {
  min-width: 0;
  max-width: 100%;
}
.markdown-content-compact :deep(.markdown-html > :last-child) {
  margin-block-end: 0;
}
.webpage-action {
  margin-top: 8px;
  padding: 4px 0;
  color: var(--neutral-aa);
  font-size: 12px;
  text-align: left;
}
</style>
