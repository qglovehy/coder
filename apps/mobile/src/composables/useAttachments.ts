import { markRaw, onBeforeUnmount, ref } from 'vue'
import { attachmentLimits } from '@coder/protocol/attachments'
import type { RemoteAttachment } from '../types/protocol'
import {
  browserAttachments,
  pickAttachments,
  type PickedAttachment,
} from '../services/attachmentPicker'
import { uploadAttachment } from '../services/attachments'
import { transport } from '../services/transport'

export interface AttachmentDraft {
  key: string
  name: string
  size: number
  mime: string
  preview: string
  progress: number
  status: 'ready' | 'uploading' | 'error'
  error: string
  source: PickedAttachment
  removed: boolean
}

/** 为可读取的附件资源创建输入框草稿元数据。
 * @param source 平台选择或从电脑取回的本地文件资源。
 */
export function attachmentDraft(source: PickedAttachment): AttachmentDraft {
  return {
    key: Date.now() + '-' + Math.random().toString(36).slice(2),
    name: source.name,
    size: source.size,
    mime: source.mime,
    preview: source.preview,
    progress: 0,
    status: 'ready',
    error: '',
    source: markRaw(source),
    removed: false,
  }
}

/** 管理输入框附件，删除或发送成功后释放资源。
 * @param keepOnUnmount 是否由会话草稿管理器负责离开页面时的资源清理。
 */
export function useAttachments(keepOnUnmount = false) {
  const files = ref<AttachmentDraft[]>([])
  const error = ref('')
  const uploading = ref(false)
  const picking = ref(false)
  let revision = 0

  /** 验证本次选择并加入预览。
   * @param selected 平台选择器返回的文件。
   * @returns 是否有附件成功加入草稿。
   */
  function add(selected: PickedAttachment[]) {
    error.value = ''
    const before = files.value.length

    for (const file of selected) {
      if (
        uploading.value ||
        files.value.length >= attachmentLimits.count ||
        !file.size ||
        file.size > attachmentLimits.fileBytes ||
        files.value.reduce((sum, item) => sum + item.size, 0) + file.size >
          attachmentLimits.totalBytes
      ) {
        file.dispose()

        error.value = '最多 8 个附件，单个不超过 20 MB，总计不超过 50 MB'

        continue
      }

      files.value.push(attachmentDraft(file))
    }

    return files.value.length > before
  }

  /** 从系统相册或文件选择器添加附件。
   * @param kind 图片或文件。
   */
  async function pick(kind: 'image' | 'file') {
    if (picking.value || uploading.value) {
      return
    }
    const ticket = revision

    picking.value = true

    error.value = ''

    try {
      const selected = await pickAttachments(kind)

      if (ticket !== revision) {
        selected.forEach((file) => file.dispose())
      } else {
        add(selected)
      }
    } catch (cause) {
      if (ticket === revision) {
        error.value = cause instanceof Error ? cause.message : '附件选择失败'
      }
    } finally {
      picking.value = false

      // 系统选择器可能挂起网络线程；返回后主动检查，上传会等待恢复结束。
      void transport.resume().catch(() => {})
    }
  }

  /** 接入浏览器粘贴和拖拽文件。
   * @param selected 浏览器文件数组。
   */
  function addBrowser(selected: File[]) {
    add(browserAttachments(selected))
  }

  /** 移除预览；上传中移除会中止这次发送。
   * @param key 本地附件标识。
   */
  function remove(key: string) {
    const file = files.value.find((item) => item.key === key)

    if (!file) {
      return
    }

    file.removed = true

    file.source.dispose()

    files.value = files.value.filter((item) => item.key !== key)

    error.value = files.value.find((item) => item.error)?.error || ''
  }

  /** 上传本次发送的附件，失败保留草稿，可手动重试。
   * @param projectId 当前项目标识。
   * @param selected 本次上传的附件快照，默认使用输入框，也可来自待发送队列。
   */
  async function prepare(
    projectId: string,
    selected: AttachmentDraft[] = [...files.value],
  ): Promise<RemoteAttachment[]> {
    const ticket = revision
    const result: RemoteAttachment[] = []

    uploading.value = true

    error.value = ''

    try {
      const status = await transport.request<{ capabilities: string[] }>(
        'device.status',
      )

      if (
        selected.length &&
        !status.capabilities.includes('attachment.upload')
      ) {
        throw new Error('电脑代理版本尚未支持附件，请更新并重启电脑代理')
      }

      for (const file of selected) {
        file.status = 'uploading'

        file.error = ''

        file.progress = 0

        try {
          const base64 = await file.source.read()
          const item = await uploadAttachment(
            projectId,
            file,
            base64,
            () => file.removed || revision !== ticket,
            (value) => {
              file.progress = value
            },
          )

          result.push(item)

          file.status = 'ready'
        } catch (cause) {
          file.status = 'error'

          file.error = cause instanceof Error ? cause.message : '附件上传失败'

          throw cause
        }
      }

      if (selected.some((file) => file.removed) || revision !== ticket) {
        throw new Error('附件已变更，请重新发送')
      }

      return result
    } catch (cause) {
      for (const file of result) {
        void transport
          .request('attachment.cancel', { projectId, id: file.id })
          .catch(() => {})
      }

      if (ticket === revision) {
        error.value = cause instanceof Error ? cause.message : '附件上传失败'
      }

      throw cause
    } finally {
      uploading.value = false
    }
  }

  /** 将输入框附件的所有权交给待发送队列，保留本地预览和读取资源。 */
  function take() {
    const selected = [...files.value]

    revision++

    files.value = []

    error.value = ''

    return selected
  }

  /** 接回队列转交的附件，保留预览和读取资源并重置上传状态。
   * @param selected 重新编辑条目中的附件草稿。
   */
  function restore(selected: AttachmentDraft[]) {
    clear()

    files.value = [...selected]

    for (const file of files.value) {
      file.status = 'ready'

      file.progress = 0

      file.error = ''
    }
  }

  /** 发送成功或切换上下文后清空临时预览。 */
  function clear() {
    revision++

    for (const file of files.value) {
      file.removed = true

      file.source.dispose()
    }

    files.value = []

    error.value = ''
  }

  if (!keepOnUnmount) {
    onBeforeUnmount(clear)
  }

  return {
    files,
    error,
    uploading,
    picking,
    pick,
    add,
    addBrowser,
    remove,
    prepare,
    take,
    restore,
    clear,
  }
}
