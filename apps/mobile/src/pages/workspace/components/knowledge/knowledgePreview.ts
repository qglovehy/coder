import type {
  KnowledgeCitation,
  KnowledgeNoteImage,
  KnowledgeOriginalFile,
  KnowledgeSource,
} from '@coder/protocol/personalKnowledge'

export interface KnowledgePreviewEntry {
  title: string
  images?: KnowledgeNoteImage[]
  section?: string
  text: string
  url?: string
  documentId?: string
  sourceId?: string
  file?: KnowledgeOriginalFile
  markdown?: boolean
  formattedMarkdown?: string
  folder?: KnowledgeSource['folder']
  citations?: KnowledgeCitation[]
  folderEntry?: string
}

export type KnowledgeChapterDirection = 'previous' | 'next'

type KnowledgeChapter = { id: string; title: string }

export type KnowledgeChapters = Record<
  KnowledgeChapterDirection,
  KnowledgeChapter | undefined
>

/** Find neighbors in the current list without leaving the entry's category.
 * @param entries Full filtered list, in display order.
 * @param id Entry open in the preview.
 * @param category Category used by the list.
 */
export function knowledgeChapters<T extends KnowledgeChapter>(
  entries: readonly T[],
  id: string,
  category: (entry: T) => string,
): KnowledgeChapters | undefined {
  const current = entries.find((entry) => entry.id === id)

  if (!current) {
    return
  }
  const group = category(current)
  const chapters = entries.filter((entry) => category(entry) === group)
  const index = chapters.indexOf(current)

  return { previous: chapters[index - 1], next: chapters[index + 1] }
}

/** Select the Markdown viewer for stored or registered Markdown files.
 * @param filename Original display filename, when known.
 */
export function isKnowledgeMarkdown(filename = '') {
  return new RegExp('\\.(md|markdown)$', 'i').test(filename)
}

/** Hide a matching opening heading when the dialog already shows the note title.
 * @param markdown Note preview body.
 * @param title Title displayed by the dialog.
 */
export function notePreviewBody(markdown: string, title: string) {
  let body = markdown
  const expected = title.trim().replace(new RegExp('\\s+', 'g'), ' ')
  const heading = new RegExp(
    '^(?:[ \\t]*\\r?\\n)* {0,3}#{1,6}[ \\t]+([^\\r\\n]+)(?:\\r?\\n|$)',
  )

  for (let match = heading.exec(body); match; match = heading.exec(body)) {
    const name = match[1].replace(new RegExp('[ \\t]+#+[ \\t]*$'), '').trim()

    if (name.replace(new RegExp('\\s+', 'g'), ' ') !== expected) {
      break
    }

    body = body.slice(match[0].length)
  }

  return body === markdown
    ? body
    : body.replace(new RegExp('^(?:[ \\t]*\\r?\\n)+'), '')
}

export interface KnowledgeNoteDraft {
  title: string
  section: string
  markdown: string
  formattedMarkdown?: string
  keepImages?: string[]
  knownImages?: string[]
  uploadedSources: string[]
  upload: () => Promise<{ id: string }[]>
  uploadOriginals?: () => Promise<{ id: string }[]>
  removeOriginalAttachmentIds?: string[]
}

/** Identifiers assigned to the note and its attachments after a successful save. */
export interface KnowledgeNoteSaveResult {
  id: string
  images?: KnowledgeNoteImage[]
  removedOriginalAttachmentIds?: string[]
  warning?: string
}

/** Source save behavior and confirmation for a draft that stays open. */
export interface KnowledgeSourceSaveOptions {
  keepEditing: boolean
  onSaved: (result: KnowledgeNoteSaveResult) => void
}
