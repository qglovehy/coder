<script setup lang="ts">
import { computed, ref } from 'vue'
import type { RemoteWebPage } from '@/types/protocol'
import { useOutsideDismiss } from '@/composables/useOutsideDismiss'
import AppIcon from './AppIcon.vue'
import AppScrollView from './AppScrollView.vue'
import MotionPresence from './MotionPresence.vue'
import { message } from '@/services/message'
import MarkdownContent from './MarkdownContent.vue'
import { openWebBrowser, openMessageResource } from '@/services/resourceLinks'
// #ifdef H5
import ImageCopyMenu from './ImageCopyMenu.vue'
// #endif

const props = defineProps<{
  visible: boolean
  loading: boolean
  error: string
  url: string
  page: RemoteWebPage | null
  file?: boolean
  hideAddress?: boolean
  image?: { source: string; name: string }
  canReveal?: boolean
  revealing?: boolean
  canOpenOriginal?: boolean
  openingOriginal?: boolean
  pdfPreview?: string
}>()
const emit = defineEmits<{
  close: []
  retry: []
  reveal: []
  imageError: []
  openOriginal: []
}>()
let originalAction = '打开附件副本'

// #ifdef H5
originalAction = '下载附件副本'
const copyMenu = ref<InstanceType<typeof ImageCopyMenu>>()
// #endif
const webAddress = new RegExp('^https?://', 'i')

// 鼠标点击由遮罩处理，避免把传送到 body 的图片菜单当作弹窗外点击。
useOutsideDismiss(
  computed({
    get: () => props.visible,
    set: (visible) => {
      if (!visible) {
        emit('close')
      }
    },
  }),
  '.webpage-reader',
  false,
)

/** 复制原始网址或电脑上的文件路径。 */
function copyUrl() {
  uni.setClipboardData({
    data: props.page ? props.page.url : props.url,
    success: () => message.success(props.file ? '路径已复制' : '链接已复制'),
    fail: () => message.error('复制失败，请重试'),
  })
}

/** Copy the original file image from the preview's context menu.
 * @param event Browser context-menu event.
 */
function copyContext(event: MouseEvent) {
  // #ifdef H5
  if (props.image) {
    copyMenu.value?.open(event, props.image.source)
  }
  // #endif
}
</script>

<template>
  <MotionPresence
    :visible="visible"
    class="dialog-backdrop webpage-backdrop"
    @click="emit('close')"
  >
    <view
      class="webpage-reader dialog-surface workspace-surface"
      role="dialog"
      aria-modal="true"
      :aria-label="file ? '文件预览' : '内容阅读'"
      @click.stop
    >
      <view class="workspace-surface-layer" aria-hidden="true" />
      <view class="webpage-header">
        <text class="webpage-title ellipsis">{{
          page?.title || image?.name || (hideAddress && url) || (file ? '文件预览' : '内容阅读')
        }}</text>

        <button
          class="icon-button"
          hover-class="none"
          :aria-label="file ? '关闭文件预览' : '关闭内容阅读'"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="20" />
        </button>
      </view>

      <view
        v-if="!hideAddress || canReveal || (canOpenOriginal && (pdfPreview || error))"
        class="webpage-toolbar"
      >
        <view
          v-if="!hideAddress"
          class="webpage-url ellipsis"
          :data-tooltip="file ? page?.url || url : undefined"
          >{{ page ? page.url : url }}</view
        >

        <button
          v-if="canOpenOriginal && (pdfPreview || error)"
          class="workspace-surface-control"
          hover-class="none"
          :disabled="openingOriginal"
          @click="emit('openOriginal')"
        >
          {{ openingOriginal ? '正在读取附件…' : originalAction }}
        </button>

        <button
          v-if="!hideAddress"
          class="workspace-surface-control"
          hover-class="none"
          @click="copyUrl"
        >
          {{ file ? '复制路径' : '复制链接' }}
        </button>

        <button
          v-if="canReveal"
          class="workspace-surface-control"
          hover-class="none"
          :disabled="revealing"
          :data-tooltip="hideAddress ? '在知识库目录中选中附件副本' : '在电脑上打开所在目录'"
          @click="emit('reveal')"
        >
          {{ revealing ? '正在打开…' : hideAddress ? '定位附件副本' : '打开目录' }}
        </button>

        <button
          v-if="!file && webAddress.test(url)"
          class="workspace-surface-control"
          hover-class="none"
          @click="openWebBrowser(page ? page.url : url)"
        >
          浏览器打开
        </button>
      </view>

      <!-- #ifdef H5 -->
      <iframe
        v-if="pdfPreview"
        class="webpage-pdf"
        :src="pdfPreview"
        :title="url"
      />
      <img
        v-else-if="image"
        :key="image.source"
        class="webpage-image"
        :src="image.source"
        :alt="image.name"
        draggable="false"
        @error="emit('imageError')"
        @contextmenu="copyContext"
      />
      <!-- #endif -->
      <!-- #ifndef H5 -->
      <image
        v-if="!pdfPreview && image"
        :key="image.source"
        class="webpage-image"
        :src="image.source"
        :aria-label="image.name"
        mode="aspectFit"
        @error="emit('imageError')"
      />
      <!-- #endif -->

      <AppScrollView v-else-if="!pdfPreview" scroll-y class="webpage-content">
        <text v-if="loading" class="webpage-status" role="status">{{
          file ? '正在打开文件…' : '正在获取网页内容…'
        }}</text>

        <view v-else-if="error" class="webpage-failure">
          <text role="alert" selectable>{{ error }}</text>

          <button
            class="workspace-surface-control"
            hover-class="none"
            :disabled="revealing"
            @click="emit('retry')"
          >
            {{ file ? '重试' : '重新获取' }}
          </button>
        </view>

        <view v-else-if="canOpenOriginal" class="webpage-failure">
          <button
            class="workspace-surface-control"
            hover-class="none"
            :disabled="openingOriginal"
            @click="emit('openOriginal')"
          >
            {{ openingOriginal ? '正在读取附件…' : originalAction }}
          </button>
        </view>

        <view v-else-if="page" class="webpage-article">
          <MarkdownContent
            v-if="page.format === 'markdown' || page.format === 'html'"
            :source="page.text"
            :format="page.format"
            :hide-webpage-action="file"
            @link="openMessageResource($event, page.projectId || '', page.url)"
          />

          <view v-else class="webpage-text" :class="{ 'file-text': file }">{{
            page.text || (file ? '空文件' : '')
          }}</view>

          <text v-if="page.truncated" class="webpage-status">{{
            file
              ? '仅显示前 60000 字符，可在电脑上查看完整文件。'
              : '正文较长，仅显示前 60000 字符，可复制链接查看完整内容。'
          }}</text>
        </view>
      </AppScrollView>
    </view>
  </MotionPresence>
  <!-- #ifdef H5 -->
  <ImageCopyMenu v-if="visible && image" :key="image.source" ref="copyMenu" />
  <!-- #endif -->
</template>

<style scoped lang="scss">
.webpage-backdrop {
  z-index: 140;
}
.webpage-backdrop .webpage-reader.dialog-surface {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(900px, 100%);
  height: min(900px, 88%);
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--neutral-38);
  border-radius: var(--radius-16);
  background: var(--webpage-reader-background, var(--surface-panel));
  color: var(--neutral-e8);
}
.webpage-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
}
.webpage-title {
  min-width: 0;
  font-size: 16px;
  font-weight: 600;
}
.webpage-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 16px 12px;
  border-bottom: 1px solid var(--neutral-33);
}
.webpage-url {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--neutral-aa);
}
.webpage-url,
.webpage-text {
  -webkit-user-select: text;
  user-select: text;
}
.webpage-toolbar button,
.webpage-failure button {
  flex-shrink: 0;
  padding: 6px 10px;
  border-radius: var(--radius-8);
  background: var(--surface-raised);
  font-size: 13px;
  color: var(--neutral-e8);
}
.webpage-content {
  flex: 1;
  height: 0;
  min-height: 0;
}
.webpage-image {
  flex: 1;
  width: 100%;
  min-height: 0;
  height: 0;
  object-fit: contain;
}
.webpage-pdf {
  flex: 1;
  width: 100%;
  min-height: 0;
  border: 0;
}
.file-text {
  font-family: ui-monospace, Consolas, monospace;
}
.webpage-article,
.webpage-failure {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  font-size: 15px;
  line-height: 1.8;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.webpage-failure {
  align-items: flex-start;
}
.webpage-status {
  display: block;
  padding: 20px;
  font-size: 13px;
  color: var(--neutral-aa);
}
.webpage-article .webpage-status {
  padding: 0;
}
</style>
