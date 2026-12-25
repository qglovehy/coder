import { Editor, type ChainedCommands } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Paragraph } from '@tiptap/extension-paragraph'
import { TableKit } from '@tiptap/extension-table'
import { Markdown } from '@tiptap/markdown'
import type { Node } from '@tiptap/pm/model'
import {
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
} from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import StarterKit from '@tiptap/starter-kit'
import DOMPurify from 'dompurify'
import { managedImage } from './tiptapImage'
import { BackgroundColor, TextColor, hexColor } from './tiptapColor'
import {
  buildRichTextPreview,
  commitRichTextFormat,
  planRichTextFormat,
  renderRichTextPlan,
  richTextFormatSource,
} from './tiptapFormat'
import { NoteMarkdownCompatibility } from './tiptapMarkdown'
import { registerRichTextSave } from './richTextSaveShortcut'
import type {
  RichTextAction,
  RichTextCommand,
  RichTextFormatEvent,
  RichTextOptions,
  RichTextState,
} from './richTextEditor'

const ImageParagraph = Paragraph.extend({
  /** 保持独占一行的内联图片位于段落内，使图片两侧都有合法的光标位置。
   * @param token 当前 Markdown 段落。
   * @param helpers Markdown 节点解析工具。
   */
  parseMarkdown(token, helpers) {
    const tokens = token.tokens ?? []

    if (tokens.length === 1 && tokens[0].type === 'image') {
      return helpers.createNode(
        'paragraph',
        undefined,
        helpers.parseInline(tokens),
      )
    }

    return this.parent?.(token, helpers) ?? []
  },
  /** 图片段落可以并排显示，同时保留各自的正文段落和光标位置。 */
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          /** 标记只含图片和空格的段落。
           * @param state 当前文档状态。
           */
          decorations(state) {
            const { doc } = state
            const rows: Decoration[] = []

            doc.descendants((node, position) => {
              if (node.type.name !== 'paragraph') {
                return
              }
              const children = node.content.content

              if (
                children.some((child) => child.type.name === 'image') &&
                children.every(
                  (child) =>
                    child.type.name === 'image' ||
                    (child.isText && !child.text?.trim()),
                )
              ) {
                rows.push(
                  Decoration.node(position, position + node.nodeSize, {
                    class: 'rich-text-image-row',
                  }),
                )
              }

              return false
            })

            return DecorationSet.create(doc, rows)
          },
        },
      }),
    ]
  },
})

const markNames = [
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'link',
] as const
const blockNames = [
  'paragraph',
  'bulletList',
  'orderedList',
  'blockquote',
  'codeBlock',
] as const

const commands = {
  paragraph: (chain) => chain.setParagraph(),
  heading2: (chain) => chain.toggleHeading({ level: 2 }),
  heading3: (chain) => chain.toggleHeading({ level: 3 }),
  bold: (chain) => chain.toggleBold(),
  italic: (chain) => chain.toggleItalic(),
  underline: (chain) => chain.toggleUnderline(),
  strike: (chain) => chain.toggleStrike(),
  bulletList: (chain) => chain.toggleBulletList(),
  orderedList: (chain) => chain.toggleOrderedList(),
  blockquote: (chain) => chain.toggleBlockquote(),
  code: (chain) => chain.toggleCode(),
  codeBlock: (chain) => chain.toggleCodeBlock(),
  horizontalRule: (chain) => chain.setHorizontalRule(),
  unlink: (chain) => chain.extendMarkRange('link').unsetLink(),
  deleteSelection: (chain) => chain.deleteSelection(),
  table: (chain) =>
    chain.insertTable({ rows: 2, cols: 2, withHeaderRow: true }),
  addRow: (chain) => chain.addRowAfter(),
  addColumn: (chain) => chain.addColumnAfter(),
  deleteRow: (chain) => chain.deleteRow(),
  deleteColumn: (chain) => chain.deleteColumn(),
  deleteTable: (chain) => chain.deleteTable(),
  undo: (chain) => chain.undo(),
  redo: (chain) => chain.redo(),
} satisfies Record<
  Exclude<RichTextAction, 'image' | 'link' | 'textColor' | 'backgroundColor'>,
  (chain: ChainedCommands) => ChainedCommands
>

interface EditorEvents {
  change: (markdown: string) => void
  state: (state: RichTextState) => void
  pasteImages: (files: File[]) => void
  link: (url: string) => void
  previewImage: (src: string) => void
  format?: (event: RichTextFormatEvent) => void
  save?: () => void
}

/** Mount Tiptap in a browser or App WebView and expose the same editing commands.
 * @param element Host element in the view layer.
 * @param initial Initial document and editing options.
 * @param events Outputs from the editor view.
 */
export function mountTiptap(
  element: HTMLElement,
  initial: RichTextOptions,
  events: EditorEvents,
) {
  let options = initial
  const imageViews = new Set<() => void>()
  let lastState = ''
  let formattingDoc: Node | undefined
  let formatImageSources: RichTextOptions['images'] | undefined
  let formatPlan:
    Exclude<ReturnType<typeof planRichTextFormat>, string> | undefined
  let formatCandidate: Node | undefined

  /** 丢弃尚未应用的格式化结果。 */
  function resetFormat() {
    formattingDoc = undefined

    formatImageSources = undefined

    formatPlan = undefined

    formatCandidate = undefined
  }

  const ManagedImage = managedImage(
    (source) => options.images[source],
    imageViews,
  )

  /** Notify the toolbar only when selection or command availability changes.
   * @param event Editor lifecycle or transaction event.
   */
  function reportState(event: { editor: Editor }) {
    const { editor } = event
    const active: RichTextAction[] = [...markNames, ...blockNames].filter(
      (name) => editor.isActive(name),
    )

    for (const level of [2, 3] as const) {
      if (editor.isActive('heading', { level })) {
        active.push(`heading${level}`)
      }
    }
    const { selection } = editor.state
    const state: RichTextState = {
      active,
      link: editor.getAttributes('link').href || '',
      table: editor.isActive('table'),
      image:
        selection.toJSON().type === 'node' &&
        editor.state.doc.nodeAt(selection.from)?.type.name === 'image',
      undo: editor.can().undo(),
      redo: editor.can().redo(),
      hasText: !!editor.state.doc.textContent.trim(),
      textColor: hexColor(editor.getAttributes('textColor').color),
      backgroundColor: hexColor(editor.getAttributes('backgroundColor').color),
    }
    const signature = JSON.stringify(state)

    if (signature !== lastState) {
      lastState = signature

      events.state(state)
    }
  }

  const editor: Editor = new Editor({
    element,
    content: options.initialMarkdown,
    contentType: 'markdown',
    editable: !options.readonly && !options.disabled,
    extensions: [
      StarterKit.configure({
        paragraph: false,
        trailingNode: false,
        link: { openOnClick: false },
      }),
      ImageParagraph,
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { renderWrapper: true } }),
      ManagedImage,
      TextColor,
      BackgroundColor,
      NoteMarkdownCompatibility,
      Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
    ],
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': options.label,
        'data-placeholder': options.placeholder,
      },
      transformPastedHTML: (html) =>
        DOMPurify.sanitize(html, { FORBID_TAGS: ['img', 'style'] }),
      handleKeyDown: (view, event) => {
        const { selection } = view.state

        if (
          event.isComposing ||
          !(selection instanceof NodeSelection) ||
          selection.node.type.name !== 'image'
        ) {
          return false
        }

        if (
          ['Enter', 'ArrowLeft', 'ArrowRight', 'Escape'].includes(event.key)
        ) {
          const position =
            event.key === 'ArrowLeft' ? selection.from : selection.to
          const chain = editor.chain().setTextSelection(position)

          if (event.key === 'Enter') {
            if (event.shiftKey) {
              return chain.setHardBreak().run()
            }

            return chain.splitBlock().run()
          }

          return chain.run()
        }

        return false
      },
      handleClick: (view, position, event) => {
        const { doc, selection, tr } = view.state

        if (
          !view.editable ||
          !(event.target instanceof Element) ||
          event.target.closest('.rich-text-image')
        ) {
          return false
        }

        if (
          event.target === view.dom &&
          view.dom.lastElementChild &&
          event.clientY >=
            view.dom.lastElementChild.getBoundingClientRect().bottom
        ) {
          view.dispatch(tr.setSelection(Selection.atEnd(doc)))

          view.focus()

          return true
        }

        if (
          selection instanceof NodeSelection &&
          selection.node.type.name === 'image'
        ) {
          const next = doc.resolve(position)

          view.dispatch(tr.setSelection(TextSelection.between(next, next)))

          view.focus()

          return true
        }

        return false
      },
      handlePaste: (view, event) => {
        if (!view.editable || !options.imagePaste || !event.clipboardData) {
          return false
        }
        const clipboard = event.clipboardData
        const files = Array.from(clipboard.files).filter((file) =>
          new RegExp('^image\\/(png|jpeg|gif|webp)$').test(file.type),
        )

        if (!files.length) {
          for (const item of clipboard.items) {
            if (
              item.kind === 'file' &&
              new RegExp('^image\\/(png|jpeg|gif|webp)$').test(item.type)
            ) {
              const file = item.getAsFile()

              if (file) {
                files.push(file)
              }
            }
          }
        }

        if (!files.length) {
          return false
        }

        // 快速移动光标后粘贴时，浏览器的 selectionchange 可能还未送达。
        const cursor = view.dom.ownerDocument.getSelection()

        if (
          cursor?.isCollapsed &&
          cursor.anchorNode &&
          view.dom.contains(cursor.anchorNode)
        ) {
          const position = view.posAtDOM(cursor.anchorNode, cursor.anchorOffset)

          if (
            position !== view.state.selection.from ||
            !view.state.selection.empty
          ) {
            const selection = TextSelection.near(
              view.state.doc.resolve(position),
            )

            view.dispatch(view.state.tr.setSelection(selection))
          }
        }

        events.pasteImages(files)

        return true
      },
      handleDOMEvents: {
        click: (_view, event) => {
          if (!(event.target instanceof Element)) {
            return false
          }
          const image = event.target.closest('img')
          const link = event.target.closest('a[href]')?.getAttribute('href')

          if (options.readonly && image?.getAttribute('src')) {
            events.previewImage(image.src)

            return true
          }

          if (link) {
            event.preventDefault()

            if (options.readonly) {
              events.link(link)

              return true
            }
          }

          return false
        },
      },
    },
    onCreate: reportState,
    onTransaction: reportState,
    onUpdate: ({ editor }) =>
      events.change(editor.isEmpty ? '' : editor.getMarkdown()),
  })
  const releaseSave = registerRichTextSave({
    element: element.closest<HTMLElement>('.app-rich-text-editor') ?? element,
    enabled: () => options.saveShortcut === true,
    save: () => {
      if (!options.saveDisabled && !options.disabled) {
        events.save?.()
      }
    },
  })

  return {
    /** Update display options for the current editor.
     * @param next New editor options.
     */
    update(next: RichTextOptions) {
      options = next

      const editable = !options.readonly && !options.disabled

      if (editor.isEditable !== editable) {
        editor.setEditable(editable, false)
      }

      editor.view.dom.setAttribute('aria-label', options.label)

      editor.view.dom.setAttribute('aria-readonly', String(!editable))

      editor.view.dom.setAttribute('data-placeholder', options.placeholder)

      imageViews.forEach((refresh) => refresh())
    },
    /** Apply a toolbar command to the current document selection.
     * @param command Requested formatting action and optional payload.
     */
    execute(command: RichTextCommand) {
      const { action, value } = command

      if (action === 'discardFormat') {
        resetFormat()

        return
      }

      if (action === 'formatSource') {
        resetFormat()

        const imageEditing = options.formatImages === true && value === 'images'

        if (
          editor.isEditable &&
          (editor.state.doc.textContent.trim() ||
            (imageEditing && !editor.isEmpty))
        ) {
          try {
            formatImageSources = imageEditing
              ? { ...options.images }
              : undefined
            const source = richTextFormatSource(editor, formatImageSources)

            formattingDoc = editor.state.doc

            events.format?.(
              imageEditing ? { source, imageEditing } : { source },
            )
          } catch {
            resetFormat()

            events.format?.({ error: '无法读取正文，请重试' })
          }
        } else {
          events.format?.({ error: '请先输入可编辑的正文' })
        }

        return
      }

      if (action === 'applyFormat') {
        let error = ''

        try {
          const plan = planRichTextFormat(
            editor,
            formattingDoc,
            typeof value === 'string' ? value : '',
            options.maxlength,
            formatImageSources,
          )

          if (typeof plan === 'string') {
            error = plan
          } else if (plan.changedImages) {
            formatPlan = plan

            events.format?.({ jobs: plan.jobs })

            return
          } else {
            commitRichTextFormat(editor, renderRichTextPlan(editor, plan))
          }
        } catch (cause) {
          error =
            cause instanceof Error ? cause.message : 'AI 排版结果无效，请重试'
        }

        resetFormat()

        events.format?.({ error })

        return
      }

      if (action === 'previewFormat') {
        const plan = formatPlan

        if (!plan || !editor.isEditable || formattingDoc !== editor.state.doc) {
          resetFormat()

          events.format?.({ error: '正文已更改，请重新进行 AI 格式化' })

          return
        }

        void buildRichTextPreview(
          editor,
          plan,
          value && typeof value === 'object' && !Array.isArray(value)
            ? value
            : {},
        )
          .then(({ doc, preview }) => {
            if (formatPlan === plan && !editor.isDestroyed) {
              formatCandidate = doc

              events.format?.({ preview })
            }
          })
          .catch((cause: unknown) => {
            if (formatPlan === plan && !editor.isDestroyed) {
              resetFormat()

              events.format?.({
                error:
                  cause instanceof Error
                    ? cause.message
                    : '图片处理失败，请重试',
              })
            }
          })

        return
      }

      if (action === 'confirmFormat') {
        if (
          !formatCandidate ||
          !editor.isEditable ||
          formattingDoc !== editor.state.doc
        ) {
          resetFormat()

          events.format?.({ error: '正文已更改，请重新进行 AI 格式化' })

          return
        }

        commitRichTextFormat(editor, formatCandidate, false)

        resetFormat()

        events.format?.({ error: '' })

        return
      }

      if (!editor.isEditable) {
        return
      }
      const chain = editor.chain().focus(undefined, { scrollIntoView: false })

      if (action === 'textColor' || action === 'backgroundColor') {
        const color = hexColor(value)

        if (color) {
          chain.setMark(action, { color }).run()
        } else if (value === '') {
          chain.unsetMark(action).run()
        }
      } else if (action === 'link' && typeof value === 'string') {
        if (editor.state.selection.empty && !editor.isActive('link')) {
          chain
            .insertContent({
              type: 'text',
              text: value,
              marks: [{ type: 'link', attrs: { href: value } }],
            })
            .run()
        } else {
          chain.extendMarkRange('link').setLink({ href: value }).run()
        }
      } else if (action === 'image' && Array.isArray(value)) {
        chain
          .insertContent(
            value.map((src) => ({
              type: 'image',
              attrs: { src, alt: '截图' },
            })),
          )
          .run()
      } else if (action !== 'image' && action !== 'link') {
        commands[action](chain).run()
      }
    },
    /** Release the page shortcut along with the editor. */
    destroy() {
      resetFormat()

      releaseSave()

      editor.destroy()
    },
  }
}
