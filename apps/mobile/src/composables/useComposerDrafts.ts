import { useComposerStore } from '../store/composer'
import { markRaw, reactive, onBeforeUnmount, watch, type Ref } from 'vue'
import { onHide } from '@dcloudio/uni-app'
import type { AttachmentDraft, useAttachments } from './useAttachments'
import type { QueuedPrompt } from './usePromptQueue'
import type { RemotePromptDraft } from './useRemotePromptDrafts'
import { type ComposerArchive } from '../services/composerDrafts'
import {
  deleteDraftFile,
  loadDraftFile,
  saveDraftFile,
  type DraftFileMetadata,
  type DraftFileReference,
} from '../services/draftFiles'
import { message } from '../services/message'

/** 保存独立会话输入框与完整引导队列，附件使用私有文件引用。
 * @param options 输入框、附件、队列与当前隔离键。
 */
export function useComposerDrafts(options: {
  text: Ref<string>
  attachments: ReturnType<typeof useAttachments>
  queue: Ref<QueuedPrompt[]>
  remoteQueue?: Ref<RemotePromptDraft[]>
  context: () => string
}) {
  const composerStore = useComposerStore()
  const drafts = new Map<
    string,
    { text: string; attachments: AttachmentDraft[] }
  >()
  const pending = new Set<string>()
  const failed = new Set<string>()
  let archive: ComposerArchive = { version: 1, drafts: {}, queue: [] }
  let context = options.context()
  let switching = false
  let disposed = false
  let blocked = false
  let transferring = false
  let knownFiles = new Map<string, DraftFileReference>()

  /** 报告本地存储失败，保留当前输入供用户继续编辑。
   * @param cause 元数据或文件存储错误。
   */
  function report(cause: unknown) {
    message.warning(
      cause instanceof Error
        ? cause.message
        : '草稿保存失败，请检查本机存储空间',
    )
  }

  /** 恢复附件读取器，异步验证文件，不覆盖已编辑的输入框。
   * @param metadata 本地附件元数据和持久文件引用。
   */
  function restoreFile(metadata: DraftFileMetadata): AttachmentDraft {
    let sourceDisposed = false

    if (!metadata.reference) {
      failed.add(metadata.key)
    }
    const file: AttachmentDraft = reactive({
      key: metadata.key,
      name: metadata.name,
      size: metadata.size,
      mime: metadata.mime,
      preview:
        metadata.reference?.kind !== 'h5' && metadata.mime.startsWith('image/')
          ? metadata.reference?.id || ''
          : '',
      status: 'ready',
      progress: 0,
      error: '',
      removed: false,
      source: markRaw({
        ...metadata,
        preview: '',
        durable: metadata.reference,
        read: async () => {
          const loaded = await ready

          if (!loaded) {
            throw new Error(file.error || '附件未完成持久化，请重新选择')
          }

          return loaded.read()
        },
        dispose: () => {
          sourceDisposed = true

          void ready.then((loaded) => loaded?.dispose())
        },
      }),
    })
    const ready = loadDraftFile(metadata)
      .then((loaded) => {
        if (sourceDisposed || file.removed || disposed) {
          loaded.dispose()

          return undefined
        }

        Object.assign(file.source, loaded)

        file.preview = loaded.preview

        return loaded
      })
      .catch((cause) => {
        file.status = 'error'

        file.error =
          cause instanceof Error
            ? cause.message
            : '保存的附件无法读取，请重新选择'

        return undefined
      })

    return file
  }

  try {
    archive = composerStore.load()

    for (const [key, value] of Object.entries(archive.drafts)) {
      drafts.set(key, {
        text: value.text,
        attachments: value.attachments.map(restoreFile),
      })
    }

    options.queue.value = archive.queue.map((entry) => ({
      ...entry,
      attachments: entry.attachments.map(restoreFile),
      status: entry.status === 'sending' ? 'error' : entry.status,
      error:
        entry.status === 'sending'
          ? '上次发送未确认，请检查会话后手动重试'
          : entry.error,
    }))

    if (options.remoteQueue) {
      options.remoteQueue.value = (archive.remoteQueue || []).map((entry) => ({
        ...entry,
        attachments: entry.attachments.map(restoreFile),
      }))
    }
  } catch (cause) {
    blocked = true

    report(cause)
  }

  /** 序列化附件元数据，不包含预览 URL、Blob 或 base64。
   * @param file 输入框或队列中的附件。
   */
  function metadata(file: AttachmentDraft): DraftFileMetadata {
    return {
      key: file.key,
      name: file.name,
      size: file.size,
      mime: file.mime,
      reference: file.source.durable,
    }
  }

  /** 将当前编辑内容与其他会话一起同步保存。 */
  function persist() {
    if (switching || disposed || blocked) {
      return false
    }

    drafts.set(context, {
      text: options.text.value,
      attachments: [...options.attachments.files.value],
    })
    const savedDrafts: ComposerArchive['drafts'] = {}

    for (const [key, value] of drafts) {
      if (value.text || value.attachments.length) {
        savedDrafts[key] = {
          text: value.text,
          attachments: value.attachments.map(metadata),
        }
      }
    }

    archive = {
      version: 1,
      drafts: savedDrafts,
      queue: options.queue.value.map((entry) => ({
        ...entry,
        attachments: entry.attachments.map(metadata),
      })),
      remoteQueue: options.remoteQueue?.value.map((entry) => ({
        ...entry,
        attachments: entry.attachments.map(metadata),
      })),
    }

    try {
      composerStore.save(archive)

      return true
    } catch (cause) {
      report(cause)

      return false
    }
  }

  /** 获取仍被输入框或引导队列引用的全部文件。 */
  function references() {
    const files = [
      ...Object.values(archive.drafts).flatMap((value) => value.attachments),
      ...archive.queue.flatMap((entry) => entry.attachments),
      ...(archive.remoteQueue || []).flatMap((entry) => entry.attachments),
    ]

    return new Map(
      files
        .filter((file) => file.reference)
        .map((file) => [
          file.reference!.kind + ':' + file.reference!.id,
          file.reference!,
        ]),
    )
  }

  knownFiles = references()

  /** 清理已提交删除的文件，切换会话和退出 App 不删除仍引用的附件。 */
  function clean() {
    if (!persist()) {
      return
    }
    const current = references()

    for (const [key, reference] of knownFiles) {
      if (!current.has(key)) {
        void deleteDraftFile(reference).catch(report)
      }
    }

    knownFiles = current
  }

  /** 尽早保存新附件，复制完成后释放原临时资源。
   * @param file 当前仍由某个输入框或队列持有的附件。
   */
  async function storeFile(file: AttachmentDraft) {
    if (
      file.source.durable ||
      pending.has(file.key) ||
      failed.has(file.key) ||
      file.removed
    ) {
      return
    }

    pending.add(file.key)
    const previous = file.source

    try {
      const reference = await saveDraftFile(previous)

      if (file.removed) {
        await deleteDraftFile(reference)

        return
      }

      previous.durable = reference

      if (disposed) {
        // 文件复制比页面退出慢时，仍补写既有存档中的引用。
        const latest = composerStore.load()

        for (const item of [
          ...Object.values(latest.drafts).flatMap((value) => value.attachments),
          ...latest.queue.flatMap((entry) => entry.attachments),
          ...(latest.remoteQueue || []).flatMap((entry) => entry.attachments),
        ]) {
          if (item.key === file.key) {
            item.reference = reference
          }
        }

        composerStore.save(latest)

        return
      } else {
        persist()

        knownFiles.set(reference.kind + ':' + reference.id, reference)
      }

      const loaded = await loadDraftFile({ ...metadata(file), reference })

      if (file.removed || disposed) {
        loaded.dispose()
      } else {
        // 上传可能仍在读取原临时文件；把它的释放推迟到该附件退出输入框。
        const release = loaded.dispose

        if (file.status === 'uploading') {
          loaded.dispose = () => {
            previous.dispose()

            release()
          }
        } else {
          previous.dispose()
        }

        file.source = markRaw(loaded)

        file.preview = loaded.preview
      }
    } catch (cause) {
      failed.add(file.key)

      if (!file.removed && !disposed) {
        file.error = '附件草稿保存失败，请重新选择或检查存储空间'

        report(cause)
      }
    } finally {
      pending.delete(file.key)

      if (disposed || file.removed) {
        previous.dispose()
      }
    }
  }

  /** 切换输入框；创建会话时将未发送草稿转入新会话。
   * @param next 目标电脑、项目、会话隔离键。
   * @param transfer 是否转移当前的新聊天草稿。
   */
  function select(next: string, transfer = false) {
    if (next === context) {
      return
    }

    persist()

    switching = true
    const previous = drafts.get(context)

    if (transfer && previous) {
      drafts.set(next, previous)

      drafts.delete(context)
    }

    context = next
    const value = drafts.get(next)

    options.attachments.take()

    options.attachments.restore(value?.attachments || [])

    options.text.value = value?.text || ''

    switching = false

    persist()
  }

  const stopContext = watch(
    options.context,
    (next) => {
      if (!transferring) {
        select(next)
      }
    },
    { flush: 'post' },
  )
  const stopText = watch(options.text, persist, { flush: 'sync' })
  const stopFiles = watch(
    () => [
      options.attachments.files.value.map(metadata),
      options.queue.value.map((entry) => ({
        ...entry,
        attachments: entry.attachments.map(metadata),
      })),
      options.remoteQueue?.value.map((entry) => ({
        ...entry,
        attachments: entry.attachments.map(metadata),
      })),
    ],
    () => {
      if (switching || disposed) {
        return
      }

      persist()

      for (const file of [
        ...options.attachments.files.value,
        ...options.queue.value.flatMap((entry) => entry.attachments),
        ...(options.remoteQueue?.value || []).flatMap(
          (entry) => entry.attachments,
        ),
      ]) {
        void storeFile(file)
      }

      clean()
    },
    { deep: true, flush: 'post' },
  )

  const initial = drafts.get(context)

  if (initial) {
    switching = true

    options.attachments.restore(initial.attachments)

    options.text.value = initial.text

    switching = false
  }

  onHide(clean)

  onBeforeUnmount(() => {
    clean()

    disposed = true

    stopContext()

    stopText()

    stopFiles()

    for (const file of [...drafts.values()]
      .flatMap((value) => value.attachments)
      .concat(options.queue.value.flatMap((entry) => entry.attachments))
      .concat(
        (options.remoteQueue?.value || []).flatMap(
          (entry) => entry.attachments,
        ),
      )) {
      if (!pending.has(file.key)) {
        file.source.dispose()
      }
    }
  })

  /** 暂停自动切换，确保新建会话响应时草稿以转移方式交接。
   * @param action 创建会话的异步动作。
   */
  async function promote(action: () => Promise<void>) {
    transferring = true

    try {
      await action()

      select(options.context(), true)
    } finally {
      transferring = false

      select(options.context())
    }
  }

  /** 将旧 CLI 会话草稿迁入统一会话，已有新草稿优先，重复迁移不覆盖。
   * @param next 统一会话的隔离键。
   * @param previous 旧 CLI 会话的隔离键。
   */
  function migrate(next: string, previous: string) {
    if (next === previous || blocked || disposed) {
      return
    }

    persist()
    const source = drafts.get(previous)
    const target = drafts.get(next)

    if (source && (!target || (!target.text && !target.attachments.length))) {
      drafts.set(next, source)

      drafts.delete(previous)

      if (context === next) {
        switching = true

        options.attachments.take()

        options.attachments.restore(source.attachments)

        options.text.value = source.text

        switching = false
      }
    }

    for (const entry of [
      ...options.queue.value,
      ...(options.remoteQueue?.value || []),
    ]) {
      if (entry.context === previous) {
        entry.context = next
      }
    }

    persist()
  }

  /** 判断目标目录是否能接收草稿，避免覆盖该目录已有的文字或附件。
   * @param next 目标草稿隔离键。
   */
  function canTransferTo(next: string) {
    const target = drafts.get(next)

    return (
      next === context ||
      (!blocked && !target?.text && !target?.attachments.length)
    )
  }

  return { select, promote, persist, migrate, canTransferTo }
}
