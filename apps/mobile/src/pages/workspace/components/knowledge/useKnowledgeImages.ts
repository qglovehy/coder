import { computed, ref, watch } from 'vue'
import {
  attachmentLimits,
  knowledgeNoteAttachmentScope,
} from '@coder/protocol/attachments'
import type { KnowledgeNoteImage } from '@coder/protocol/personalKnowledge'
import { attachmentDraft, useAttachments } from '@/composables/useAttachments'
import { transport } from '@/services/transport'
import type {
  RichTextFormatPreview,
  RichTextImage,
  RichTextImageStorage,
} from '@/components/richTextEditor'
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
  let documentId = ownerId
  const knownImages = new Set(initialImages.map(({ id }) => id))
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
    documentId = result.id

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
        knownImages.add(id)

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

  /** 从当前文档中找出需要保留或上传的图片。
   * @param markdown 当前正文。
   * @param staged 尚未应用的格式化图片。
   * @param registeredImages 已由小R保存且即将在预览中使用的图片。
   */
  function collectImages(
    markdown: string,
    staged?: ReadonlyMap<string, ReturnType<typeof attachmentDraft>>,
    registeredImages = savedImages.value,
  ) {
    const sources = new Set(noteImages(markdown).map(([, source]) => source))
    const registered = new Set(registeredImages.map(({ id }) => './' + id))
    const pendingFiles = new Map([
      ...attachments.files.value.map(
        (file) => ['note-draft:' + file.key, file] as const,
      ),
      ...restoredFiles,
      ...(staged ?? []),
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
    const keep = registeredImages.filter(({ id }) =>
      storedSources.has('./' + id),
    )

    return { keep, uploads }
  }

  /** 校验格式化结果中的附件额度，确认应用正文后再登记新图片。
   * @param preview 待应用的正文和图片。
   */
  function stageFormatImages(preview: RichTextFormatPreview) {
    const staged = new Map(
      Object.entries(preview.images).map(([source, image]) => [
        source,
        attachmentDraft({
          name: image.name,
          mime: image.mime,
          size: image.size,
          preview: 'data:' + image.mime + ';base64,' + image.data,
          read: () => Promise.resolve(image.data),
          dispose: () => {},
        }),
      ]),
    )
    const registered = new Map(savedImages.value.map((file) => [file.id, file]))

    for (const image of Object.values(preview.images)) {
      if (image.savedId) {
        registered.set(image.savedId, {
          id: image.savedId,
          name: image.name,
          mime: image.mime,
          size: image.size,
        })
      }
    }
    const { keep, uploads } = collectImages(preview.markdown, staged, [
      ...registered.values(),
    ])
    const referencedUploads = new Set(uploads.map(([source]) => source))

    const kept = new Set(keep.map(({ id }) => './' + id))

    if (
      [...staged.keys()].some(
        (source) => !referencedUploads.has(source) && !kept.has(source),
      )
    ) {
      throw new Error('格式化正文未完整引用新图片，请重试')
    }

    const files = [...keep, ...uploads.map(([, file]) => file)]

    if (
      files.length > attachmentLimits.count ||
      files.reduce((sum, file) => sum + file.size, 0) >
        attachmentLimits.totalBytes
    ) {
      throw new Error('每份正文最多保存 8 张图片，总计不超过 50 MB')
    }

    return () => {
      savedImages.value = [...registered.values()]

      for (const [source, file] of staged) {
        const id = preview.images[source]?.savedId

        if (id) {
          knownImages.add(id)
        }

        restoredFiles.set(source, file)

        stored.value[source] = { src: file.preview, label: file.name }
      }
    }
  }

  const formatImageStorage: RichTextImageStorage = {
    target: () => (documentId ? { kind, id: documentId } : undefined),
    lookup: (source) =>
      restoredFiles.get(source)?.source ??
      attachments.files.value.find(({ key }) => 'note-draft:' + key === source)
        ?.source,
    stage: stageFormatImages,
  }

  /** Prepare only images referenced by the submitted document.
   * @param markdown Current Markdown body.
   */
  function draft(markdown: string) {
    const { keep, uploads } = collectImages(markdown)
    const uploadedSources = uploads.map(([source]) => source)
    const uploadTokens = new Map(
      uploadedSources.map((source, index) => [source, 'note-upload:' + index]),
    )

    return {
      markdown: replaceNoteImages(markdown, (match, source, title) => {
        const destination = savedSources.get(source) ?? uploadTokens.get(source)

        return destination ? '![截图](' + destination + title + ')' : match
      }).trim(),
      keepImages: keep.map(({ id }) => id),
      knownImages: [...knownImages],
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
    formatImageStorage,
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
