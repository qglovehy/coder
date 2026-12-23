import { computed, ref, watch } from 'vue'
import { knowledgeNoteAttachmentScope } from '@coder/protocol/attachments'
import type { KnowledgeNoteImage } from '@coder/protocol/personalKnowledge'
import { attachmentDraft, useAttachments } from '@/composables/useAttachments'
import { transport } from '@/services/transport'
import type { RichTextImage } from '@/components/richTextEditor'
import { noteImages, replaceNoteImages } from './noteMarkdown'
import type { KnowledgeNoteSaveResult } from './knowledgePreview'

/** Manage pasted and stored images for one knowledge editor.
 * @param kind Library record type.
 * @param ownerId Existing record ID.
 * @param initialImages Images registered when the editor opens.
 * @param insert Insert image references at the editor selection.
 */
export function useKnowledgeImages(
  kind: 'note' | 'source',
  ownerId: string | undefined,
  initialImages: KnowledgeNoteImage[],
  insert: (sources: string[]) => void,
) {
  const attachments = useAttachments()
  const stored = ref<Record<string, RichTextImage>>({})
  const savedImages = ref(initialImages)
  const savedSources = new Map<string, string>()
  const restoredFiles = new Map<string, ReturnType<typeof attachmentDraft>>()
  const failed = ref(false)
  const retry = ref(0)
  const imageSources = computed(() => ({
    ...stored.value,
    ...Object.fromEntries(
      attachments.files.value.map(({ key, name, preview }) => [
        'note-draft:' + key,
        { src: preview, label: name },
      ]),
    ),
  }))
  /** Keep local image references linked to their stored IDs after each save.
   * @param result Saved note metadata.
   * @param sources Local image references in upload order.
   */
  function markSaved(result: KnowledgeNoteSaveResult, sources: string[]) {
    if (!result.images) {
      return
    }
    const kept = new Set(result.images.map(({ id }) => './' + id))

    for (const [local, stored] of savedSources) {
      if (!kept.has(stored)) {
        savedSources.delete(local)
      }
    }

    if (sources.length) {
      result.images.slice(-sources.length).forEach(({ id }, index) => {
        savedSources.set(sources[index], './' + id)
      })
    }

    savedImages.value = result.images
  }

  watch(
    retry,
    async (_, __, onCleanup) => {
      let active = true

      onCleanup(() => {
        active = false
      })

      failed.value = false

      await Promise.all(
        initialImages.map(async ({ id, name, mime, size }) => {
          try {
            const { data } = await transport.request<{ data: string }>(
              kind === 'source'
                ? 'knowledge.sourceImage'
                : 'knowledge.noteImage',
              { id: ownerId, imageId: id },
            )

            if (active) {
              stored.value['./' + id] = {
                src: 'data:' + mime + ';base64,' + data,
                label: name,
              }

              restoredFiles.set(
                './' + id,
                attachmentDraft({
                  name,
                  mime,
                  size,
                  preview: stored.value['./' + id].src,
                  read: () => Promise.resolve(data),
                  dispose: () => {},
                }),
              )
            }
          } catch {
            if (active) {
              failed.value = true
            }
          }
        }),
      )
    },
    { immediate: true },
  )

  /** Add files selected or pasted in the editor and insert their document references.
   * @param files Clipboard images, or undefined to open the system picker.
   */
  async function insertImages(files?: File[]) {
    const before = new Set(attachments.files.value.map(({ key }) => key))

    if (attachments.picking.value || attachments.uploading.value) {
      return
    }

    if (files) {
      attachments.addBrowser(files)
    } else {
      await attachments.pick('image')
    }

    insert(
      attachments.files.value
        .filter(({ key }) => !before.has(key))
        .map(({ key }) => 'note-draft:' + key),
    )
  }

  /** Prepare only images referenced by the submitted document.
   * @param markdown Current Markdown body.
   */
  function draft(markdown: string) {
    const sources = new Set(noteImages(markdown).map(([, source]) => source))
    const registered = new Set(savedImages.value.map(({ id }) => './' + id))
    const pendingFiles = new Map([
      ...attachments.files.value.map(
        (file) => ['note-draft:' + file.key, file] as const,
      ),
      ...restoredFiles,
    ])
    const uploads = [...pendingFiles].filter(
      ([source]) =>
        sources.has(source) &&
        !savedSources.has(source) &&
        !registered.has(source),
    )
    const storedSources = new Set(
      [...sources].map((source) => savedSources.get(source) ?? source),
    )
    const uploadedSources = uploads.map(([source]) => source)
    const uploadTokens = new Map(
      uploadedSources.map((source, index) => [source, 'note-upload:' + index]),
    )

    return {
      markdown: replaceNoteImages(markdown, (match, source, title) => {
        const destination = savedSources.get(source) ?? uploadTokens.get(source)

        return destination ? '![截图](' + destination + title + ')' : match
      }).trim(),
      keepImages: savedImages.value
        .filter(({ id }) => storedSources.has('./' + id))
        .map(({ id }) => id),
      uploadedSources,
      upload: () =>
        uploads.length
          ? attachments.prepare(
              knowledgeNoteAttachmentScope,
              uploads.map(([, file]) => file),
            )
          : Promise.resolve([]),
    }
  }

  return {
    imageSources,
    failed,
    retry,
    insertImages,
    markSaved,
    draft,
    picking: attachments.picking,
    error: attachments.error,
    clear: attachments.clear,
  }
}
