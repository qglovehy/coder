import type { Editor } from '@tiptap/core'
import { Image } from '@tiptap/extension-image'
import { Fragment, Slice } from '@tiptap/pm/model'
import { NodeSelection } from '@tiptap/pm/state'
import { dropPoint } from '@tiptap/pm/transform'
import type { RichTextImage } from './richTextEditor'

const widthTitle = new RegExp('(?:^| )\\[width=(\\d{1,4})\\]$')
const minimumWidth = 32
const maximumWidth = 4096

/** 规范保存到 Markdown 的图片宽度。
 * @param value 图片节点的宽度属性。
 */
function imageWidth(value: unknown) {
  const width = Number(value)

  return Number.isInteger(width) &&
    width >= minimumWidth &&
    width <= maximumWidth
    ? width
    : null
}

/** 移动图片并保持节点属性，整次拖动可撤销。
 * @param editor 当前编辑器。
 * @param from 图片在文档中的位置。
 * @param point 松开指针的位置。
 */
function moveImage(editor: Editor, from: number, point: PointerEvent) {
  const { state, view } = editor
  const node = state.doc.nodeAt(from)
  const hit = view.posAtCoords({ left: point.clientX, top: point.clientY })

  if (!node || node.type.name !== 'image' || !hit) {
    return
  }
  const target = dropPoint(
    state.doc,
    hit.pos,
    new Slice(Fragment.from(node), 0, 0),
  )

  if (target === null || (target >= from && target <= from + node.nodeSize)) {
    return
  }
  const transaction = state.tr.delete(from, from + node.nodeSize)
  const destination = transaction.mapping.map(target)

  transaction.insert(destination, node)

  if (!transaction.doc.nodeAt(destination)?.eq(node)) {
    return
  }

  view.dispatch(
    transaction.setSelection(
      NodeSelection.create(transaction.doc, destination),
    ),
  )

  view.focus()
}

/** 创建支持图片附件解析、移动和缩放的内联图片扩展。
 * @param resolveImage 将存储的引用转换为显示地址。
 * @param imageViews 解析结果更新时需要刷新的图片。
 */
export function managedImage(
  resolveImage: (source: string) => RichTextImage | undefined,
  imageViews: Set<() => void>,
) {
  return Image.extend({
    parseMarkdown: (token, helpers) => {
      const title = token.title ?? ''
      const size = widthTitle.exec(title)

      return helpers.createNode('image', {
        src: token.href,
        alt: token.text,
        title: size ? title.slice(0, size.index) : title,
        width: imageWidth(size?.[1]),
      })
    },
    renderMarkdown: (node) => {
      const { src = '', alt = '', title, width } = node.attrs ?? {}
      const size = imageWidth(width)
      const metadata = [title, size && '[width=' + size + ']']
        .filter(Boolean)
        .join(' ')
        .replace(new RegExp('["\\\\]', 'g'), '\\$&')

      return (
        '![' +
        (alt ?? '') +
        '](' +
        (src ?? '') +
        (metadata ? ' "' + metadata + '"' : '') +
        ')'
      )
    },
    /** 渲染图片，并让缩放和触控拖动手柄独立于正文选区。 */
    addNodeView() {
      return ({ node, editor, getPos }) => {
        const dom = document.createElement('span')
        const image = document.createElement('img')
        const grip = document.createElement('span')
        const resize = document.createElement('button')
        let current = node
        let gesture:
          | {
              pointer: number
              handle: HTMLElement
              startX: number
              startY: number
              width: number
              nextWidth: number
              moved: boolean
            }
          | undefined

        dom.className = 'rich-text-image'

        dom.contentEditable = 'false'

        image.draggable = false

        grip.className = 'rich-text-image-move'

        grip.setAttribute('aria-hidden', 'true')

        resize.className = 'rich-text-image-resize'

        resize.type = 'button'

        resize.setAttribute('aria-label', '调整图片尺寸')

        dom.append(image, grip, resize)

        /** 同步图片地址、尺寸和只读状态。 */
        function refresh() {
          const source = current.attrs.src as string | null
          const resolved = source ? resolveImage(source) : undefined
          const src =
            resolved?.src ||
            (source && new RegExp('^https?:\\/\\/', 'i').test(source)
              ? source
              : '')

          image.alt = resolved?.label || current.attrs.alt || '图片'

          if (src && image.getAttribute('src') !== src) {
            image.src = src
          } else if (!src) {
            image.removeAttribute('src')
          }

          dom.draggable = editor.isEditable

          resize.tabIndex = editor.isEditable ? 0 : -1

          refreshWidth()
        }

        /** 让图片容器和图片共用实际显示宽度，保持缩放手柄贴在图片上。 */
        function refreshWidth() {
          const width = imageWidth(current.attrs.width)
          const natural = image.naturalWidth
          const initialWidth = Math.min(
            natural,
            360,
            (240 * natural) / (image.naturalHeight || 1),
          )

          dom.toggleAttribute('data-sized', Boolean(width))

          dom.style.width =
            width || initialWidth ? (width ?? initialWidth) + 'px' : ''
        }

        /** 选中图片并把键盘焦点交回正文。
         * @param event 图片点击事件。
         */
        function selectImage(event: MouseEvent) {
          const position = getPos()

          if (editor.isEditable && position !== undefined) {
            event.preventDefault()

            event.stopPropagation()

            editor.view.dispatch(
              editor.state.tr.setSelection(
                NodeSelection.create(editor.state.doc, position),
              ),
            )

            editor.view.focus()
          }
        }

        /** 限制图片宽度，使拖动结果适合当前段落。
         * @param value 指针或键盘要求的宽度。
         */
        function fitWidth(value: number) {
          const available = dom.parentElement?.clientWidth || maximumWidth
          const limit = Math.max(
            minimumWidth,
            Math.min(maximumWidth, available),
          )

          return Math.min(limit, Math.max(minimumWidth, Math.round(value)))
        }

        /** 将缩放结果写入可撤销的文档事务。
         * @param width 新图片宽度。
         */
        function commitWidth(width: number) {
          const position = getPos()

          if (editor.isEditable && position !== undefined) {
            const tr = editor.state.tr.setNodeMarkup(position, undefined, {
              ...current.attrs,
              width,
            })

            editor.view.dispatch(
              tr.setSelection(NodeSelection.create(tr.doc, position)),
            )
          }
        }

        /** 捕获指针，区分缩放角标和拖动手柄。
         * @param event 开始调整的指针事件。
         */
        function startGesture(event: PointerEvent) {
          if (!editor.isEditable || event.button !== 0 || gesture) {
            return
          }
          const handle = event.currentTarget as HTMLElement
          const width = dom.getBoundingClientRect().width

          event.preventDefault()

          handle.setPointerCapture(event.pointerId)

          gesture = {
            pointer: event.pointerId,
            handle,
            startX: event.clientX,
            startY: event.clientY,
            width,
            nextWidth: width,
            moved: false,
          }
        }

        /** 跟随指针预览尺寸，松开时才保存。
         * @param event 当前指针位置。
         */
        function updateGesture(event: PointerEvent) {
          if (gesture?.pointer !== event.pointerId) {
            return
          }
          const x = event.clientX - gesture.startX
          const y = event.clientY - gesture.startY

          gesture.moved ||= Math.hypot(x, y) >= 4

          if (!gesture.moved) {
            return
          }

          if (gesture.handle === resize) {
            const ratio = image.clientWidth / (image.clientHeight || 1)

            gesture.nextWidth = fitWidth(
              gesture.width + (Math.abs(x) >= Math.abs(y) ? x : y * ratio),
            )

            dom.setAttribute('data-sized', '')

            dom.style.width = gesture.nextWidth + 'px'
          } else {
            dom.setAttribute('data-moving', '')
          }
        }

        /** 提交一次移动或缩放，取消时恢复原尺寸。
         * @param event 松开、取消或失去指针捕获的事件。
         */
        function finishGesture(event: PointerEvent) {
          if (gesture?.pointer !== event.pointerId) {
            return
          }
          const { handle, moved, width, nextWidth } = gesture
          const position = getPos()

          gesture = undefined

          dom.removeAttribute('data-moving')

          refresh()

          if (
            event.type !== 'pointerup' ||
            !moved ||
            !editor.isEditable ||
            position === undefined
          ) {
            return
          }

          if (handle === grip) {
            moveImage(editor, position, event)
          } else if (nextWidth !== width) {
            commitWidth(nextWidth)
          }
        }

        /** 用方向键调整当前图片尺寸。
         * @param event 缩放按钮上的按键。
         */
        function resizeWithKeyboard(event: KeyboardEvent) {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()

            commitWidth(
              fitWidth(
                dom.getBoundingClientRect().width +
                  (event.key === 'ArrowLeft' ? -16 : 16),
              ),
            )
          }
        }

        image.addEventListener('click', selectImage)

        image.addEventListener('load', refreshWidth)

        resize.addEventListener('keydown', resizeWithKeyboard)

        for (const handle of [grip, resize]) {
          handle.addEventListener('pointerdown', startGesture)

          handle.addEventListener('pointermove', updateGesture)

          handle.addEventListener('pointerup', finishGesture)

          handle.addEventListener('pointercancel', finishGesture)

          handle.addEventListener('lostpointercapture', finishGesture)
        }

        imageViews.add(refresh)

        refresh()

        return {
          dom,
          /** 让手柄自行处理事件，图片本身保留编辑器的原生拖放。
           * @param event 节点内的事件。
           */
          stopEvent(event) {
            return event.target === grip || event.target === resize
          },
          /** 节点属性变化后同步视图。
           * @param next 文档中的新节点。
           */
          update(next) {
            if (next.type !== current.type) {
              return false
            }

            current = next

            refresh()

            return true
          },
          /** 图片移除后取消地址刷新订阅。 */
          destroy() {
            imageViews.delete(refresh)
          },
        }
      }
    },
  }).configure({ inline: true })
}
