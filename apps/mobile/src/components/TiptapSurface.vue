<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import type {
  RichTextCommand,
  RichTextFormatEvent,
  RichTextOptions,
  RichTextState,
} from './richTextEditor'
// #ifdef H5
import { mountTiptap } from './tiptapEditor'
// #endif

// #ifdef H5
const surfaces = new WeakMap<HTMLElement, ReturnType<typeof mountTiptap>>()
// #endif

export default defineComponent({
  props: {
    options: { type: Object as PropType<RichTextOptions>, required: true },
    command: { type: Object as PropType<RichTextCommand>, default: undefined },
  },
  emits: [
    'change',
    'state',
    'paste-images',
    'link',
    'preview-image',
    'ready',
    'format',
    'save',
  ],
  // #ifdef H5
  watch: {
    /** Apply display changes without remounting the editor.
     * @param value Current display options.
     */
    options(value: RichTextOptions) {
      surfaces.get(this.$el)?.update(value)
    },
    /** Forward a toolbar command to the browser editor.
     * @param value Most recent toolbar action.
     */
    command(value?: RichTextCommand) {
      if (value) {
        surfaces.get(this.$el)?.execute(value)
      }
    },
  },
  /** Mount the editor on the browser view. */
  mounted() {
    const host = this.$el as HTMLElement
    const editor = mountTiptap(host, this.options, {
      change: this.receiveChange,
      state: this.receiveState,
      pasteImages: this.receiveFiles,
      link: this.receiveLink,
      previewImage: this.receivePreview,
      format: this.receiveFormat,
      save: this.receiveSave,
    })

    surfaces.set(host, editor)

    this.receiveReady()
  },
  /** Release the browser editor and its listeners. */
  beforeUnmount() {
    surfaces.get(this.$el)?.destroy()
  },
  // #endif
  methods: {
    /** Relay the current document to the reusable editor.
     * @param markdown Serialized body without application metadata.
     */
    receiveChange(markdown: string) {
      this.$emit('change', markdown)
    },
    /** Update toolbar state from the current selection.
     * @param state Selection and history state.
     */
    receiveState(state: RichTextState) {
      this.$emit('state', state)
    },
    /** Deliver pasted images to the caller's upload handler.
     * @param files Clipboard files in the browser.
     */
    receiveFiles(files: File[]) {
      this.$emit('paste-images', files)
    },
    /** Forward an activated link from the read-only document.
     * @param url Link target.
     */
    receiveLink(url: string) {
      this.$emit('link', url)
    },
    /** Forward a picture opened from the read-only document.
     * @param src Display URL for the picture.
     */
    receivePreview(src: string) {
      this.$emit('preview-image', src)
    },
    /** Enable the toolbar after the view has mounted. */
    receiveReady() {
      this.$emit('ready')
    },
    /** Forward the format source or application result from the view.
     * @param result Current document source or a validation message.
     */
    receiveFormat(result: RichTextFormatEvent) {
      this.$emit('format', result)
    },
    /** Route the intercepted shortcut to the editing form. */
    receiveSave() {
      this.$emit('save')
    },
  },
})
</script>

<template>
  <!-- #ifdef H5 -->
  <div class="tiptap-surface" />
  <!-- #endif -->
  <!-- #ifdef APP-PLUS -->
  <!-- @vue-ignore -->
  <view
    class="tiptap-surface"
    :editor-options="options"
    :change:editor-options="surface.update"
    :editor-command="command"
    :change:editor-command="surface.execute"
  />
  <!-- #endif -->
</template>

<!-- #ifdef APP-PLUS -->
<script module="surface" lang="renderjs">
import { mountTiptap } from './tiptapEditor'

export default {
  beforeUnmount() {
    this.editorSurface?.destroy()
  },
  methods: {
    /** Create or update the editor in the App WebView.
     * @param options Current display and document options.
     * @param previous Previous options from the logic layer.
     * @param owner Component proxy for forwarding editor events.
     * @param instance DOM-backed view host.
     */
    update(options, previous, owner, instance) {
      if (this.editorSurface) {
        this.editorSurface.update(options)
        return
      }
      this.editorSurface = mountTiptap(instance?.$el || owner?.$el || this.$el, options, {
        change: (markdown) => owner.callMethod('receiveChange', markdown),
        state: (state) => owner.callMethod('receiveState', state),
        pasteImages: () => {},
        link: (url) => owner.callMethod('receiveLink', url),
        previewImage: (src) => owner.callMethod('receivePreview', src),
        format: (result) => owner.callMethod('receiveFormat', result),
        save: () => owner.callMethod('receiveSave'),
      })
      owner.callMethod('receiveReady')
    },
    /** Apply the toolbar action queued in the logic layer.
     * @param command Requested editor action.
     */
    execute(command) {
      if (command) {
        this.editorSurface?.execute(command)
      }
    },
  },
}
</script>
<!-- #endif -->

<style scoped lang="scss">
.tiptap-surface {
  display: flex;
  flex: 1;
  min-width: 0;
}
.tiptap-surface :deep(.tiptap) {
  box-sizing: border-box;
  width: 100%;
  min-height: var(--rich-text-body-min-height, 5em);
  padding-inline: var(--rich-text-padding-inline, 0px);
  font-weight: 400;
  line-height: 1.65;
  overflow-wrap: anywhere;
  outline: none;
  caret-color: currentColor;
  white-space: pre-wrap;
}
.tiptap-surface :deep(.tiptap[contenteditable='false']) {
  -webkit-user-select: text;
  user-select: text;
}
.tiptap-surface
  :deep(
    .tiptap[contenteditable='true']:has(
        > p:only-child > br.ProseMirror-trailingBreak
      ):not(:focus)::before
  ) {
  content: attr(data-placeholder);
  position: absolute;
  color: var(--neutral-aa);
  pointer-events: none;
}
.tiptap-surface :deep(.tiptap > :first-child) {
  margin-top: 0;
}
.tiptap-surface :deep(.tiptap > :last-child) {
  margin-bottom: 0;
}
.tiptap-surface :deep(.tiptap strong) {
  font-weight: 700;
}
.tiptap-surface :deep(.tiptap h2) {
  margin-block: 1em 0.35em;
  font-size: 1.4em;
  line-height: 1.35;
}
.tiptap-surface :deep(.tiptap h3) {
  margin-block: 0.85em 0.25em;
  font-size: 1.15em;
  line-height: 1.4;
}
.tiptap-surface :deep(.tiptap p) {
  margin-block: 0.45em;
}
.tiptap-surface :deep(.tiptap p.rich-text-image-row) {
  display: inline-block;
  max-width: 100%;
  margin-block: 0;
  vertical-align: top;
}
.tiptap-surface :deep(.tiptap li > p) {
  margin-block: 0.15em;
}
.tiptap-surface :deep(.tiptap mark[data-background-color]) {
  color: inherit;
}
.tiptap-surface :deep(.tiptap :is(ol, ul)) {
  padding-inline-start: 1.6em;
}
.tiptap-surface :deep(.tiptap ul[data-type='taskList']) {
  padding-inline-start: 0;
  list-style: none;
}
.tiptap-surface :deep(.tiptap li[data-checked]) {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.tiptap-surface :deep(.tiptap li[data-checked] > div) {
  flex: 1;
  min-width: 0;
}
.tiptap-surface :deep(.tiptap blockquote) {
  margin-inline: 0;
  padding-inline-start: 1em;
  border-inline-start: 2px solid var(--neutral-55);
}
.tiptap-surface :deep(.tiptap :is(pre, code)) {
  background: var(--surface-dialog);
  border-radius: var(--radius-6);
}
.tiptap-surface :deep(.tiptap pre) {
  padding: 12px;
  overflow-x: auto;
  white-space: pre;
}
.tiptap-surface :deep(.tiptap a) {
  color: var(--text-link);
  text-decoration: underline;
}
.tiptap-surface :deep(.rich-text-image) {
  position: relative;
  display: inline-block;
  max-width: 100%;
  margin-block: 4px;
  vertical-align: middle;
}
.tiptap-surface :deep(.rich-text-image img) {
  display: block;
  width: 100%;
  max-width: 100%;
  height: auto;
  border-radius: var(--radius-6);
}
.tiptap-surface :deep(.rich-text-image:not([data-sized])) {
  max-width: min(100%, 360px);
}
.tiptap-surface :deep(.rich-text-image-row > .rich-text-image) {
  margin-inline-end: 8px;
  max-width: calc(100% - 8px);
  vertical-align: top;
}
.tiptap-surface :deep(.rich-text-image-row > .rich-text-image:not([data-sized])) {
  max-width: min(360px, calc(100% - 8px));
}
.tiptap-surface :deep(.tiptap[contenteditable='true'] .rich-text-image) {
  cursor: grab;
}
.tiptap-surface :deep(.rich-text-image[data-moving]) {
  cursor: grabbing;
  opacity: 0.6;
}
.tiptap-surface :deep(.rich-text-image.ProseMirror-selectednode) {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.tiptap-surface
  :deep(.rich-text-image :is(.rich-text-image-move, .rich-text-image-resize)) {
  position: absolute;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  min-height: 0;
  padding: 0;
  border: 1px solid var(--focus-ring);
  border-radius: var(--radius-6);
  color: var(--neutral-dd);
  background: var(--surface-dialog);
  opacity: 0;
  pointer-events: none;
  touch-action: none;
}
.tiptap-surface :deep(.rich-text-image-move) {
  inset: 3px auto auto 3px;
  cursor: grab;
}
.tiptap-surface :deep(.rich-text-image-move::before) {
  width: 3px;
  height: 3px;
  border-radius: var(--radius-circle);
  background: currentColor;
  box-shadow:
    -4px -4px,
    -4px 0,
    -4px 4px,
    4px -4px,
    4px 0,
    4px 4px;
  content: '';
}
.tiptap-surface :deep(.rich-text-image-resize) {
  inset: auto 3px 3px auto;
  cursor: nwse-resize;
}
.tiptap-surface :deep(.rich-text-image-resize::before) {
  width: 8px;
  height: 8px;
  border-right: 2px solid currentColor;
  border-bottom: 2px solid currentColor;
  content: '';
}
.tiptap-surface
  :deep(
    .tiptap[contenteditable='true']
      .rich-text-image:is(.ProseMirror-selectednode, :focus-within)
      :is(.rich-text-image-move, .rich-text-image-resize)
  ) {
  opacity: 1;
  pointer-events: auto;
}
.tiptap-surface
  :deep(
    .tiptap[contenteditable='false']
      :is(.rich-text-image-move, .rich-text-image-resize)
  ) {
  display: none;
}
.tiptap-surface :deep(.tiptap[contenteditable='false'] :is(img, a)) {
  cursor: pointer;
}
.tiptap-surface :deep(.tableWrapper) {
  overflow-x: auto;
}
.tiptap-surface :deep(table) {
  min-width: min(100%, 220px);
  border-collapse: collapse;
}
.tiptap-surface :deep(:is(td, th)) {
  min-width: 80px;
  padding: 5px 8px;
  border: 1px solid var(--neutral-55);
  text-align: start;
  vertical-align: top;
}
.tiptap-surface :deep(th) {
  background: var(--surface-dialog);
}
.tiptap-surface :deep(:is(td, th) p) {
  margin: 0;
}
</style>
