import { ref, shallowRef } from 'vue'
import {
  resourceFileType,
  type ArticleFilePreview,
  type ChatFileResult,
} from '@coder/protocol/resources'
import type { RemoteAttachment, RemoteWebPage } from '@/types/protocol'
import {
  readAttachmentBase64,
  readAttachmentImage,
  readResourceBase64,
} from '@/services/attachments'
import { transport } from '@/services/transport'
import { message } from '@/services/message'
import { cacheResourceFile, openResourceFile } from '@/services/resourceFiles'

interface LinkedFile {
  projectId: string
  path: string
}

interface ArticleFile {
  id: string
  kind: 'source' | 'document'
  attachmentId: string
  name: string
  nativeOpen: boolean
}

const visible = ref(false)
const loading = ref(false)
const error = ref('')
const url = ref('')
const page = shallowRef<RemoteWebPage | null>(null)
const file = shallowRef<LinkedFile>()
const articleFile = shallowRef<ArticleFile>()
const downloadableOriginal = shallowRef<RemoteAttachment>()
const openingOriginal = ref(false)
const pdfPreview = ref('')
const image = shallowRef<{ source: string; name: string }>()
const canReveal = ref(false)
const revealing = ref(false)
let revision = 0

type LegacyArticleOriginal = { text?: string; truncated?: boolean; image?: string; opened?: boolean }

/** Release the PDF created for the previous reader session. */
function clearPdfPreview() {
  // #ifdef H5
  if (pdfPreview.value) {
    URL.revokeObjectURL(pdfPreview.value)
  }

  // #endif
  pdfPreview.value = ''
}

/** 旧代理继续使用原文件读取协议。
 * @param target 当前项目文件链接。
 */
async function readLegacyFile(
  target: LinkedFile,
): Promise<ChatFileResult | { kind: 'legacy'; file: RemoteAttachment }> {
  const { projectId, path } = target
  const attachment = await transport.request<RemoteAttachment>('file.prepare', {
    projectId,
    path,
  })
  const { kind } = resourceFileType(attachment.name, attachment.mime)

  if (kind === 'image') {
    return { kind, file: attachment, canReveal: false }
  }

  if (kind === 'html' || kind === 'markdown' || kind === 'text') {
    return {
      kind: 'text',
      canReveal: false,
      page: await transport.request<RemoteWebPage>('file.preview', {
        projectId,
        id: attachment.id,
      }),
    }
  }

  return { kind: 'legacy', file: attachment }
}

/** 提供聊天区共享的阅读状态，关闭或切换链接后忽略旧请求结果。 */
export function useWebPage() {
  /** 清除上一次的内容并更新弹窗地址。
   * @param address 网页地址或文件路径。
   * @param linkedFile 当前请求的文件上下文。
   */
  function start(address: string, linkedFile?: LinkedFile) {
    url.value = address

    file.value = linkedFile

    articleFile.value = undefined

    downloadableOriginal.value = undefined

    openingOriginal.value = false

    clearPdfPreview()

    visible.value = true

    loading.value = true

    error.value = ''

    page.value = null

    image.value = undefined

    canReveal.value = false

    revealing.value = false

    return ++revision
  }

  /** 展示电脑已清理的文本、Markdown 或 HTML 内容。
   * @param content 文件预览响应，不包含可执行网页资源。
   */
  function show(content: RemoteWebPage) {
    start(content.url)

    page.value = content

    loading.value = false
  }
  /** 让电脑获取网页并立即显示加载状态。
   * @param address 消息中的绝对 HTTP(S) 链接。
   */
  async function open(address: string) {
    if (!new RegExp('^https?:\\/\\/\\S+$', 'i').test(address)) {
      message.info('暂时只支持打开 HTTP(S) 网页链接')

      return
    }
    const ticket = start(address)

    try {
      const result = await transport.request<RemoteWebPage>('webpage.read', {
        url: address,
      })

      if (ticket === revision && visible.value) {
        page.value = result
      }
    } catch (failure) {
      if (ticket === revision && visible.value) {
        error.value =
          failure instanceof Error ? failure.message : '网页获取失败，请重试'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** 预览项目文件或在电脑端定位本地路径。
   * @param projectId 文件所属项目，无项目时传空字符串。
   * @param path 链接指向的路径。
   */
  async function openFile(projectId: string, path: string) {
    if (
      loading.value &&
      file.value?.projectId === projectId &&
      file.value.path === path
    ) {
      return
    }
    const target = { projectId, path }
    const ticket = start(path, target)

    try {
      const result = await transport
        .request<ChatFileResult>('file.open', target)
        .catch((failure: unknown) => {
          if (
            !projectId ||
            ticket !== revision ||
            !(failure instanceof Error) ||
            !new RegExp('(?:^会话无效$|暂不支持此操作：file\\.open$)').test(failure.message)
          ) {
            throw failure
          }

          return readLegacyFile(target)
        })

      if (ticket !== revision) {
        return
      }

      if (result.kind === 'folder') {
        close()

        message.success('已在电脑上打开目录')

        return
      }

      if (result.kind === 'legacy') {
        const attachment = result.file
        const bytes = await readAttachmentBase64(projectId, attachment)

        if (ticket === revision) {
          const source = await cacheResourceFile(
            attachment.name,
            bytes,
            attachment.mime,
          )

          if (ticket === revision) {
            await openResourceFile(source, attachment.name, attachment.mime)

            if (ticket === revision) {
              close()
            }
          }
        }

        return
      }

      canReveal.value = result.canReveal

      if (result.kind === 'text') {
        page.value = result.page
      } else {
        const source = await readAttachmentImage(projectId, result.file)

        if (ticket === revision) {
          image.value = { source, name: result.file.name }
        }
      }
    } catch (failure) {
      if (ticket === revision) {
        error.value =
          failure instanceof Error ? failure.message : '文件读取失败，请重试'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** Open a library original in the shared file reader.
   * @param target Article and original identifiers from the knowledge library.
   */
  async function openArticleFile(target: ArticleFile) {
    const ticket = start(target.name)
    const { id, kind, attachmentId } = target
    const payload = { id, kind, attachmentId }

    articleFile.value = target

    canReveal.value = target.nativeOpen

    try {
      const result = await transport
        .request<ArticleFilePreview>('knowledge.articleAttachmentPreview', payload)
        .catch((failure: unknown) => {
          if (
            ticket !== revision ||
            !(failure instanceof Error) ||
            !new RegExp('^(?:未知的知识库操作|暂不支持此操作：knowledge\\.articleAttachmentPreview)$')
              .test(failure.message)
          ) {
            throw failure
          }

          const { kind } = resourceFileType(target.name)

          if (kind === 'document' || kind === 'file') {
            throw new Error('当前电脑代理无法预览此格式，可在知识库目录中查看附件副本。')
          }

          return transport.request<LegacyArticleOriginal>(
            'knowledge.articleAttachmentOpen',
            payload,
          )
        })

      if (ticket !== revision) {
        return
      }

      if (!('kind' in result)) {
        if (result.image) {
          image.value = { source: result.image, name: target.name }
        } else if (result.text !== undefined) {
          page.value = {
            url: target.name,
            title: target.name,
            text: result.text,
            truncated: !!result.truncated,
            format: 'text',
          }
        } else if (result.opened) {
          error.value = '当前电脑代理已在文件管理器中定位附件副本。'
        }

        return
      }

      canReveal.value = result.canReveal

      if (result.kind === 'text') {
        page.value = result.page
      } else if (result.kind === 'image') {
        const storedImage = result.file
        const bytes = await readArticleBytes(target, storedImage, ticket)

        if (ticket === revision) {
          image.value = {
            source: 'data:' + storedImage.mime + ';base64,' + bytes,
            name: storedImage.name,
          }
        }
      } else {
        downloadableOriginal.value = result.file

        // #ifdef H5
        if (
          result.file.mime === 'application/pdf' &&
          typeof navigator !== 'undefined' &&
          navigator.pdfViewerEnabled
        ) {
          const bytes = await readArticleBytes(target, result.file, ticket)

          if (ticket === revision && atob(bytes.slice(0, 8)).startsWith('%PDF-')) {
            const source = await cacheResourceFile(
              result.file.name, bytes, 'application/pdf',
            )

            if (ticket === revision) {
              pdfPreview.value = source
            } else {
              URL.revokeObjectURL(source)
            }
          }
        }
        // #endif
      }
    } catch (failure) {
      if (ticket === revision) {
        error.value =
          failure instanceof Error ? failure.message : '附件读取失败，请重试'
      }
    } finally {
      if (ticket === revision) {
        loading.value = false
      }
    }
  }

  /** Read the current knowledge attachment through its owning article.
   * @param target Verified article and attachment identifiers.
   * @param original Metadata for chunk validation.
   * @param ticket Reader revision.
   */
  function readArticleBytes(target: ArticleFile, original: RemoteAttachment, ticket: number) {
    const { id, kind, attachmentId } = target

    return readResourceBase64(original, (offset) => {
      if (ticket !== revision) {
        throw new Error('文件预览已关闭')
      }

      return transport.request('knowledge.articleAttachmentRead', {
        id, kind, attachmentId, offset,
      })
    })
  }

  /** Hand the full original to the same download or system viewer as chat. */
  async function openOriginal() {
    const target = articleFile.value
    const original = downloadableOriginal.value

    if (!target || !original || openingOriginal.value) {
      return
    }
    const ticket = revision

    openingOriginal.value = true

    try {
      const bytes = await readArticleBytes(target, original, ticket)

      if (ticket === revision) {
        const source = await cacheResourceFile(original.name, bytes, original.mime)

        if (ticket === revision) {
          await openResourceFile(source, original.name, original.mime)
        }
      }
    } catch (failure) {
      if (ticket === revision) {
        message.error(failure instanceof Error ? failure.message : '无法打开附件副本')
      }
    } finally {
      if (ticket === revision) {
        openingOriginal.value = false
      }
    }
  }

  /** 在电脑打开当前文件的目录，连续点击复用当前操作。 */
  async function reveal() {
    if ((!file.value && !articleFile.value) || !canReveal.value || revealing.value) {
      return
    }
    const ticket = revision

    revealing.value = true

    try {
      const original = articleFile.value

      if (original) {
        const { id, kind, attachmentId } = original

        await transport.request('knowledge.articleAttachmentOpen', {
          id, kind, attachmentId, reveal: true,
        })
      } else {
        await transport.request<ChatFileResult>('file.open', {
          ...file.value,
          reveal: true,
        })
      }

      if (ticket === revision) {
        if (!original) {
          close()
        }

        message.success(original ? '已在文件管理器中选中知识库附件副本' : '已在电脑上打开目录')
      }
    } catch (failure) {
      if (ticket === revision) {
        message.error(
          failure instanceof Error ? failure.message : '打开目录失败，请重试',
        )
      }
    } finally {
      if (ticket === revision) {
        revealing.value = false
      }
    }
  }

  /** 图片无法解码时显示状态，并尝试打开其所在目录。 */
  function onImageError() {
    if (image.value) {
      image.value = undefined

      error.value = '此图片无法预览'

      if (!articleFile.value) {
        void reveal()
      }
    }
  }

  /** 关闭阅读并使未完成的请求失效。 */
  function close() {
    revision++

    visible.value = false

    loading.value = false

    page.value = null

    image.value = undefined

    file.value = undefined

    articleFile.value = undefined

    downloadableOriginal.value = undefined

    openingOriginal.value = false

    clearPdfPreview()

    canReveal.value = false

    revealing.value = false
  }

  /** 重试当前链接；加载过程中避免重复请求。 */
  function retry() {
    if (loading.value || revealing.value) {
      return
    }

    if (articleFile.value) {
      void openArticleFile(articleFile.value)
    } else if (file.value) {
      void openFile(file.value.projectId, file.value.path)
    } else if (url.value) {
      void open(url.value)
    }
  }

  return {
    visible,
    loading,
    error,
    url,
    page,
    file,
    articleFile,
    downloadableOriginal,
    openingOriginal,
    pdfPreview,
    image,
    canReveal,
    revealing,
    open,
    openFile,
    openArticleFile,
    openOriginal,
    close,
    retry,
    show,
    reveal,
    onImageError,
  }
}
