type SaveEditor = {
  element: HTMLElement
  enabled: () => boolean
  save: () => void
}

const editors = new Set<SaveEditor>()

/** Find the visible modal at the top of the current page.
 * @param document The editor WebView document.
 */
function activeDialog(document: Document) {
  let top: HTMLElement | undefined
  let layer = -Infinity

  for (const dialog of document.querySelectorAll<HTMLElement>(
    '[aria-modal="true"]',
  )) {
    if (
      !dialog.getClientRects().length ||
      dialog.closest('[inert], [aria-hidden="true"]')
    ) {
      continue
    }
    const backdrop = dialog.closest('.dialog-backdrop') ?? dialog
    const zIndex =
      Number(document.defaultView?.getComputedStyle(backdrop).zIndex) || 0

    if (zIndex >= layer) {
      layer = zIndex

      top = dialog
    }
  }

  return top
}

/** Deliver a page-level save shortcut to one visible editing form.
 * @param event Keyboard event from the editor, a form field, or the page.
 */
function onKeydown(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    event.shiftKey ||
    event.key?.toLowerCase() !== 's'
  ) {
    return
  }
  const document = event.currentTarget as Document
  const dialog = activeDialog(document)
  const candidates = [...editors]
    .reverse()
    .filter(
      ({ element, enabled }) =>
        element.ownerDocument === document &&
        enabled() &&
        element.isConnected &&
        element.getClientRects().length &&
        !element.closest('[inert], [aria-hidden="true"]') &&
        (dialog
          ? dialog.contains(element)
          : !element.closest('[aria-modal="true"]')),
    )
  const editor =
    candidates.find(({ element }) =>
      element.parentElement?.contains(document.activeElement),
    ) ?? candidates[0]

  if (!editor) {
    return
  }

  event.preventDefault()

  event.stopImmediatePropagation()

  if (!event.repeat && !event.isComposing) {
    editor.save()
  }
}

/** Register an editor on its own view document and release the listener with the last surface.
 * @param editor Editor element and save callbacks.
 */
export function registerRichTextSave(editor: SaveEditor) {
  const { ownerDocument } = editor.element

  if (
    ![...editors].some(({ element }) => element.ownerDocument === ownerDocument)
  ) {
    ownerDocument.addEventListener('keydown', onKeydown, true)
  }

  editors.add(editor)

  return () => {
    editors.delete(editor)

    if (
      ![...editors].some(
        ({ element }) => element.ownerDocument === ownerDocument,
      )
    ) {
      ownerDocument.removeEventListener('keydown', onKeydown, true)
    }
  }
}
