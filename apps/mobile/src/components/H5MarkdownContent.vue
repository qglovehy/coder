<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue'
import {
  renderMarkdown,
  sanitizeRichHtml,
  withCodeCopyActions,
} from '@/services/markdown'
import { message } from '@/services/message'
import { flowchartImage } from '@/services/mermaidDiagram'
import type { ThemeName } from '@/services/theme'
import type { RichTextImage } from './richTextEditor'
import AttachmentPreview from './AttachmentPreview.vue'

const props = withDefaults(
  defineProps<{
    source: string
    format?: 'markdown' | 'html'
    compact?: boolean
    streaming?: boolean
    remoteImages?: boolean
    images?: Readonly<Record<string, RichTextImage>>
    previewImages?: boolean
    documentEmphasis?: boolean
    documentLists?: boolean
    replyLayout?: boolean
    failedImageUrls?: ReadonlySet<string>
    theme?: ThemeName
  }>(),
  {
    format: 'markdown',
    theme: 'dark',
    images: undefined,
    failedImageUrls: () => new Set<string>(),
  },
)
const emit = defineEmits<{ link: [url: string]; 'image-error': [url: string] }>()
const renderedHtml = computed(() =>
  withCodeCopyActions(
    props.format === 'html'
      ? sanitizeRichHtml(props.source)
      : renderMarkdown(props.source, undefined, {
          streaming: props.streaming,
          remoteImages: props.remoteImages,
          images: props.images,
          previewImages: props.previewImages,
          documentEmphasis: props.documentEmphasis,
          failedImageUrls: props.failedImageUrls,
        }),
  ),
)

// 列表项的末尾换行来自 Markdown 渲染器，复制时应只取条目内容。
const html = computed(() =>
  props.compact ? renderedHtml.value.trimEnd() : renderedHtml.value,
)

/** Report only failed network images generated from Markdown.
 * @param event The captured image loading event.
 */
function onImageError(event: Event) {
  const image = event.target

  if (image instanceof HTMLImageElement && image.classList.contains('markdown-remote-image')) {
    const source = image.getAttribute('src')

    if (source) {
      emit('image-error', source)
    }
  }
}
const timers = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>()
const content = ref<HTMLElement>()
const preview = shallowRef<{ source: string; trigger: HTMLButtonElement }>()
const previewImage = ref('')
const fullImage = ref<{ source: string; name: string }>()
const previewDialog = ref<HTMLDialogElement>()
let drag:
  | {
      viewport: HTMLElement
      id: number
      x: number
      y: number
      left: number
      top: number
    }
  | undefined
let disposed = false

watch(previewDialog, (dialog) => dialog?.showModal(), { flush: 'post' })

watch([preview, () => props.theme], ([chart, theme], _previous, onCleanup) => {
  if (!chart) {
    previewImage.value = ''

    return
  }
  let active = true

  onCleanup(() => {
    active = false
  })

  void flowchartImage(chart.source, theme).then((src) => {
    if (active && src) {
      previewImage.value = src
    }
  })
})

watch(
  [content, html, () => props.theme],
  ([root, renderedHtml, themeName], _previous, onCleanup) => {
    if (
      !root ||
      !renderedHtml.includes('data-message-flowchart') ||
      props.format === 'html'
    ) {
      return
    }
    let active = true

    onCleanup(() => {
      active = false
    })

    for (const code of root.querySelectorAll(
      'pre[data-message-flowchart] > code',
    )) {
      void flowchartImage(code.textContent || '', themeName).then((src) => {
        const block = code.closest('.markdown-code-block')

        if (!src || !active || !block || !root.contains(block)) {
          return
        }
        const previousImage = block.querySelector<HTMLImageElement>(
          '.markdown-flowchart > img',
        )

        if (previousImage?.getAttribute('src') === src) {
          return
        }
        const image = document.createElement('img')

        image.alt = '流程图'

        image.draggable = false

        image.onload = () => {
          if (!active || !root.contains(block)) {
            return
          }

          if (image.naturalWidth <= 560) {
            image.className = 'markdown-flowchart-fit'
          }

          if (previousImage) {
            previousImage.replaceWith(image)

            return
          }
          const viewport = document.createElement('div')
          const expand = document.createElement('button')
          const icon = document.createElement('span')

          viewport.className = 'markdown-flowchart'

          viewport.tabIndex = 0

          viewport.setAttribute(
            'aria-label',
            '流程图，可按住拖动或使用方向键滚动',
          )

          expand.type = 'button'

          expand.className = 'markdown-flowchart-expand'

          expand.setAttribute('aria-label', '全屏预览流程图')

          expand.setAttribute('aria-haspopup', 'dialog')

          expand.setAttribute('data-tooltip', '全屏预览')

          icon.className = 'markdown-flowchart-expand-icon'

          icon.setAttribute('aria-hidden', 'true')

          expand.append(icon)

          viewport.append(image)

          block.insertBefore(viewport, code.parentElement)

          block.insertBefore(expand, viewport)

          block.classList.add('markdown-flowchart-ready')
        }

        image.src = src
      })
    }
  },
  { flush: 'post' },
)

/** 退出全屏预览后恢复键盘操作位置。 */
async function closePreview() {
  const trigger = preview.value?.trigger

  preview.value = undefined

  await nextTick()

  trigger?.focus({ preventScroll: true })
}

/** 在图上按住主要鼠标键，记录图内和会话滚动的起点。
 * @param event 会话正文的指针按下事件。
 */
function startDrag(event: PointerEvent) {
  const viewport = (event.target as Element | null)?.closest<HTMLElement>(
    '.markdown-flowchart',
  )

  if (
    drag?.viewport.isConnected ||
    event.button !== 0 ||
    event.pointerType !== 'mouse' ||
    !viewport
  ) {
    return
  }
  const vertical = viewport.closest<HTMLElement>('.chat-viewport') ?? viewport

  drag = {
    viewport,
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    left: viewport.scrollLeft,
    top: vertical.scrollTop,
  }

  viewport.setPointerCapture(event.pointerId)

  viewport.classList.add('markdown-flowchart-dragging')

  viewport.focus({ preventScroll: true })

  event.preventDefault()
}

/** 水平拖动查看图的宽幅内容，垂直拖动滚动所在会话。
 * @param event 会话正文的指针移动事件。
 */
function moveDrag(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.id || !drag.viewport.isConnected) {
    return
  }
  const vertical = drag.viewport.closest<HTMLElement>('.chat-viewport')

  drag.viewport.scrollLeft = drag.left + drag.x - event.clientX

  if (vertical) {
    vertical.scrollTop = drag.top + drag.y - event.clientY
  }
}

/** 指针释放、取消或失去捕获时恢复抓手状态。
 * @param event 对应当前手势的指针结束事件。
 */
function endDrag(event: PointerEvent) {
  if (drag?.id === event.pointerId) {
    drag.viewport.classList.remove('markdown-flowchart-dragging')

    drag = undefined
  }
}

/** 恢复复制按钮状态，避免旧反馈覆盖后一次操作。
 * @param button 被操作的代码块复制按钮。
 */
function resetCopy(button: HTMLButtonElement) {
  clearTimeout(timers.get(button))

  timers.delete(button)

  delete button.dataset.copied

  button.setAttribute('aria-label', '复制代码')

  button.setAttribute('data-tooltip', '复制代码')
}

/** 在用户点击时复制正文快照，保留缩进和换行，不包含语言标签或复制按钮。
 * @param button 当前代码块的按钮。
 * @param code 点击时的原始代码文字。
 */
async function copyCode(button: HTMLButtonElement, code: string) {
  if (button.disabled) {
    return
  }

  resetCopy(button)

  button.disabled = true

  button.setAttribute('aria-busy', 'true')

  try {
    await new Promise<void>((resolve, reject) => {
      uni.setClipboardData({
        data: code,
        showToast: false,
        success: () => resolve(),
        fail: () => reject(new Error('代码复制失败，请重试')),
      })
    })

    if (disposed) {
      return
    }

    message.success('已复制')

    if (button.isConnected) {
      button.dataset.copied = 'true'

      button.setAttribute('aria-label', '已复制')

      button.setAttribute('data-tooltip', '已复制')

      timers.set(
        button,
        setTimeout(() => resetCopy(button), 2000),
      )
    }
  } catch {
    if (!disposed) {
      message.error('代码复制失败，请重试')
    }
  } finally {
    button.disabled = false

    button.removeAttribute('aria-busy')
  }
}

/** 通过事件委托处理代码复制和现有链接跳转，流式更新不重复绑定事件。
 * @param event 富文本内部的原生点击事件。
 */
function onClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  const root = event.currentTarget as HTMLElement
  const button = target?.closest<HTMLButtonElement>('button.markdown-code-copy')

  if (button && root.contains(button)) {
    event.preventDefault()

    event.stopPropagation()
    const code = button.parentElement?.querySelector('pre code, pre')

    if (code) {
      void copyCode(button, code.textContent || '')
    }

    return
  }
  const expand = target?.closest<HTMLButtonElement>(
    '.markdown-flowchart-expand',
  )

  if (expand && root.contains(expand)) {
    const block = expand.closest('.markdown-code-block')
    const source = block?.querySelector('pre code')?.textContent
    const image = block?.querySelector<HTMLImageElement>(
      '.markdown-flowchart img',
    )

    if (source && image) {
      previewImage.value = image.src

      preview.value = { source, trigger: expand }
    }

    return
  }
  const link = target?.closest<HTMLAnchorElement>('a')

  if (link && root.contains(link)) {
    event.preventDefault()

    event.stopPropagation()

    emit(
      'link',
      link.getAttribute('data-link-target') || link.getAttribute('href') || '',
    )

    return
  }

  openImage(event)
}

/** Open an inline preview image by mouse or keyboard.
 * @param event Event from the image or its reading surface.
 */
function openImage(event: Event) {
  const target = event.target

  if (
    props.previewImages &&
    target instanceof HTMLImageElement &&
    target.getAttribute('role') === 'button' &&
    target.naturalWidth
  ) {
    event.preventDefault()

    fullImage.value = {
      source: target.currentSrc || target.src,
      name: target.alt || '正文图片',
    }
  }
}

onBeforeUnmount(() => {
  disposed = true

  for (const timer of timers.values()) {
    clearTimeout(timer)
  }

  timers.clear()
})
</script>

<template>
  <div
    ref="content"
    class="markdown-html"
    :class="{
      'markdown-reply': replyLayout,
      'markdown-document-lists': documentLists && !replyLayout,
    }"
    @click="onClick"
    @keydown.enter="openImage"
    @keydown.space="openImage"
    @error.capture="onImageError"
    @pointerdown="startDrag"
    @pointermove="moveDrag"
    @pointerup="endDrag"
    @pointercancel="endDrag"
    @lostpointercapture="endDrag"
    v-html="html"
  ></div>

  <AttachmentPreview
    v-if="fullImage"
    :source="fullImage.source"
    :name="fullImage.name"
    @close="fullImage = undefined"
  />

  <Teleport v-if="preview" to="body">
    <dialog
      ref="previewDialog"
      class="markdown-flowchart-dialog"
      aria-label="流程图预览"
      @cancel.prevent="closePreview"
    >
      <AttachmentPreview
        :source="previewImage"
        name="流程图预览"
        flowchart
        @close="closePreview"
      />
    </dialog>
  </Teleport>
</template>

<style scoped lang="scss">
@use '../styles/document-lists';

.markdown-flowchart-dialog {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  padding: 0;
  border: 0;
  color: var(--neutral-dd);
  background: var(--surface-canvas);
}
.markdown-html :deep(.message-math-block) {
  max-width: 100%;
  margin: 10px 0 14px;
  padding: 4px 0;
  overflow-x: auto;
  overscroll-behavior-inline: contain;
}
.markdown-html :deep(.message-math-inline svg) {
  vertical-align: middle;
}
.markdown-html :deep(.message-render-pending) {
  color: var(--neutral-aa);
  font-size: 13px;
}
.markdown-html :deep(div.message-render-pending) {
  min-height: 44px;
  display: flex;
  align-items: center;
}
.markdown-html {
  min-width: 0;
  font-family: sans-serif;
  font-weight: 400;
  font-synthesis: weight;
  -webkit-user-select: text;
  user-select: text;

  :deep(strong) {
    font-weight: 700;
  }

  :deep(p) {
    margin: 0 0 14px;
  }

  :deep(hr) {
    border: 0;
    border-top: 1px solid var(--neutral-27);
  }

  :deep(a) {
    color: var(--text-link);
    text-decoration: underline;
  }

  :deep(:is(.markdown-remote-image, .markdown-document-image)) {
    max-width: 100%;
    height: auto;
  }

  :deep(p.rich-text-image-row) {
    display: inline-block;
    max-width: 100%;
    margin-block: 4px;
    vertical-align: top;
  }

  :deep(.rich-text-image-row > img) {
    display: inline-block;
    margin-inline-end: 8px;
    max-width: calc(100% - 8px);
    vertical-align: top;
  }

  :deep(.rich-text-image-row > img:not([width])) {
    max-width: min(360px, calc(100% - 8px));
    max-height: 240px;
  }

  :deep(img[role='button']) {
    cursor: zoom-in;
  }

  :deep(pre) {
    padding: 16px 52px 16px 16px;
    overflow-x: auto;
    background: var(--markdown-code-background, var(--surface-dialog));
    border: var(--markdown-code-border-width, 1px) solid var(--neutral-33);
    border-radius: var(--radius-10);
    font-size: 13px;
    font-weight: 400;
    line-height: 1.65;
    white-space: pre;
  }

  :deep(code) {
    padding: 2px 5px;
    background: var(--neutral-27);
    border-radius: var(--radius-4);
    font-family: ui-monospace, Consolas, monospace;
    font-size: 0.9em;
    font-weight: 400;
  }

  :deep(pre code) {
    padding: 0;
    background: var(--transparent);
    border-radius: var(--radius-none);
    font-size: inherit;
  }

  &.markdown-document-lists {
    @include document-lists.styles;

    :deep(table) {
      width: fit-content;
      margin-block: 12px 18px;
      border: 1px solid var(--neutral-33);
      border-radius: var(--radius-10);
      background: color-mix(in srgb, var(--surface-raised) 32%, transparent);
    }

    :deep(th),
    :deep(td) {
      padding: 9px 12px;
    }

    :deep(tbody tr:nth-child(even)) {
      background: color-mix(in srgb, var(--surface-raised) 48%, transparent);
    }

    :deep(tbody tr:last-child td) {
      border-bottom: 0;
    }

    :deep(blockquote) {
      margin-inline: 0;
      padding: 8px 12px;
      border-radius: var(--radius-6);
      background: color-mix(in srgb, var(--surface-raised) 50%, transparent);
    }

    :deep(blockquote > :last-child) {
      margin-block-end: 0;
    }
  }

  &:not(.markdown-reply, .markdown-document-lists) :deep(ol) {
    padding-left: 22px;
  }

  &:not(.markdown-reply, .markdown-document-lists) :deep(ul) {
    margin: 0 0 14px;
    padding: 0;
    list-style: none;
  }

  &:not(.markdown-reply, .markdown-document-lists) :deep(ul > li) {
    margin-bottom: 8px;
    padding: 8px 12px;
    overflow-wrap: anywhere;
    border-inline-start: 3px solid var(--neutral-66);
    border-radius: var(--radius-8);
    background: var(--surface-raised);
  }

  &:not(.markdown-reply, .markdown-document-lists) :deep(li ul > li) {
    position: relative;
    margin: 0.4em 0 0;
    padding: 0;
    padding-inline-start: 1em;
    border: 0;
    border-radius: var(--radius-none);
    background: transparent;
    line-height: 1.6;
  }

  &:not(.markdown-reply, .markdown-document-lists) :deep(li ul > li::before) {
    content: '';
    position: absolute;
    inset-inline-start: 0;
    top: calc(0.8em - 1px);
    width: 0.5em;
    height: 2px;
    background: var(--neutral-aa);
  }

  &:not(.markdown-reply, .markdown-document-lists) :deep(li ul > li > p:not(:last-child)) {
    margin-bottom: 0.4em;
  }

  :deep(ul > li > :last-child) {
    margin-bottom: 0;
  }

  :deep(table) {
    display: block;
    max-width: 100%;
    margin-block: 8px;
    overflow-x: auto;
    border-collapse: collapse;
    font-size: 13px;
    line-height: 1.5;
  }

  :deep(td),
  :deep(th) {
    min-width: 84px;
    padding: 8px;
    text-align: left;
  }

  :deep(td) {
    border-bottom: 1px solid var(--neutral-27);
  }

  :deep(th) {
    background: var(--surface-dialog);
    font-weight: 650;
    border-block: 1px solid var(--neutral-33);
  }

  :deep(blockquote) {
    margin-left: 0;
    padding-left: 16px;
    color: var(--neutral-aa);
    border-left: 2px solid var(--neutral-55);
  }

  &.markdown-reply {
    :deep(ul),
    :deep(ol) {
      margin: 0 0 10px;
      padding-inline-start: 1.45em;
    }

    :deep(ul) {
      list-style: disc outside;
    }

    :deep(ul ul) {
      list-style-type: circle;
    }

    :deep(li) {
      overflow-wrap: anywhere;
    }

    :deep(li + li),
    :deep(li > ul),
    :deep(li > ol) {
      margin-top: 4px;
    }

    :deep(li::marker) {
      color: var(--neutral-aa);
    }

    :deep(blockquote) {
      margin: 8px 0 12px;
      padding: 0;
      padding-inline-start: 12px;
      color: inherit;
    }

    :deep(blockquote > p),
    :deep(li > p) {
      margin-bottom: 4px;
    }

    :deep(blockquote > :last-child),
    :deep(li > :last-child) {
      margin-bottom: 0;
    }
  }

  :deep(.markdown-code-block) {
    position: relative;
    margin: 1em 0;
  }

  :deep(.markdown-code-block pre) {
    margin: 0;
  }

  :deep(.markdown-flowchart-ready pre) {
    display: none;
  }

  :deep(.markdown-flowchart) {
    padding: 40px 14px 14px;
    overflow-x: auto;
    overscroll-behavior-inline: contain;
    border: 1px solid var(--neutral-33);
    border-radius: var(--radius-10);
    color-scheme: var(--theme-color-scheme);
    background: var(--surface-dialog);
    cursor: grab;
    user-select: none;
  }

  :deep(.markdown-flowchart-dragging) {
    cursor: grabbing;
  }

  :deep(.markdown-flowchart img) {
    display: block;
    width: auto;
    height: auto;
    max-width: 480px;
    max-height: 240px;
    margin-inline: auto;
    object-fit: contain;
  }

  :deep(.markdown-flowchart img.markdown-flowchart-fit) {
    max-width: min(100%, 480px);
  }

  :deep(.markdown-code-copy),
  :deep(.markdown-flowchart-expand) {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    margin: 0;
    padding: 0;
    background: var(--surface-dialog);
    border: 0;
    border-radius: var(--radius-6);
    opacity: 0;
    pointer-events: none;
    cursor: pointer;
    user-select: none;
    transition: opacity 120ms ease;
  }

  :deep(.markdown-flowchart-expand) {
    right: 42px;
    opacity: 1;
    pointer-events: auto;
  }

  :deep(.markdown-code-block:hover .markdown-code-copy),
  :deep(.markdown-code-block:focus-within .markdown-code-copy) {
    opacity: 1;
    pointer-events: auto;
  }

  :deep(.markdown-code-copy:focus-visible),
  :deep(.markdown-flowchart-expand:focus-visible) {
    outline: 2px solid var(--text-link);
    outline-offset: 2px;
  }

  :deep(.markdown-code-copy:hover),
  :deep(.markdown-flowchart-expand:hover) {
    background: var(--neutral-27);
  }

  :deep(.markdown-flowchart-expand-icon) {
    width: 16px;
    height: 16px;
    background: var(--neutral-aa);
    mask: url('/static/icons/expand.svg') center / contain no-repeat;
  }

  :deep(.markdown-code-copy-icon) {
    width: 16px;
    height: 16px;
    background: var(--neutral-aa);
    mask: url('/static/icons/copy.svg') center / contain no-repeat;
  }

  :deep(.markdown-code-copy[data-copied='true'] .markdown-code-copy-icon) {
    mask-image: url('/static/icons/check.svg');
  }
}

@media (hover: none), (pointer: coarse) {
  .markdown-html :deep(.markdown-code-copy),
  .markdown-html :deep(.markdown-flowchart-expand) {
    width: 36px;
    height: 36px;
    opacity: 1;
    pointer-events: auto;
  }
  .markdown-html :deep(.markdown-flowchart-expand) {
    right: 50px;
  }
  .markdown-html :deep(.markdown-flowchart) {
    padding-top: 48px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .markdown-html :deep(.markdown-code-copy) {
    transition: none;
  }
}
</style>
