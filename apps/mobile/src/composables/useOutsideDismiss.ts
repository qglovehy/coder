import { onBeforeUnmount, onMounted, type Ref } from 'vue'

type OutsideDismissEntry = {
  visible: Ref<boolean>
  selector: string
  dismissOnPointer: boolean
}

const entries = new Set<OutsideDismissEntry>()

/** 关闭允许通过外部点击收起的浮层。
 * @param event 用于定位点击目标的指针事件。
 */
function onPointer(event: PointerEvent) {
  if (!(event.target instanceof Element)) {
    return
  }

  for (const entry of entries) {
    if (
      entry.dismissOnPointer &&
      entry.visible.value &&
      !event.target.closest(entry.selector)
    ) {
      entry.visible.value = false
    }
  }
}

/** 按 Esc 时关闭允许通过键盘收起的浮层。
 * @param event 用于识别 Esc 的键盘事件。
 */
function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') {
    return
  }

  for (const entry of entries) {
    if (entry.visible.value) {
      entry.visible.value = false
    }
  }
}

/** 第一个浮层注册时开始监听页面事件。 */
function addGlobalListeners() {
  if (entries.size === 1) {
    document.addEventListener('pointerdown', onPointer, true)

    document.addEventListener('keydown', onKeydown)
  }
}

/** 最后一个浮层注销后移除页面监听。 */
function removeGlobalListeners() {
  if (entries.size === 0) {
    document.removeEventListener('pointerdown', onPointer, true)

    document.removeEventListener('keydown', onKeydown)
  }
}

/** Close a popover on Escape and optionally when a pointer lands outside it.
 * @param visible Reactive visibility state for the popover.
 * @param selector Selector covering the popover and its trigger.
 * @param dismissOnPointer Whether outside pointer events should close it.
 */
export function useOutsideDismiss(
  visible: Ref<boolean>,
  selector: string,
  dismissOnPointer = true,
) {
  // #ifdef H5
  onMounted(() => {
    entries.add({ visible, selector, dismissOnPointer })

    addGlobalListeners()
  })

  onBeforeUnmount(() => {
    for (const entry of entries) {
      if (entry.visible === visible && entry.selector === selector) {
        entries.delete(entry)
        break
      }
    }

    removeGlobalListeners()
  })
  // #endif
}
