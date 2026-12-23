import {
  nativeAttachment,
  browserAttachments,
  type PickedAttachment,
} from './attachmentPicker'
import { cacheResourceFile } from './resourceFiles'

export type DraftFileReference = NonNullable<PickedAttachment['durable']>
export interface DraftFileMetadata {
  key: string
  name: string
  size: number
  mime: string
  reference?: DraftFileReference
}

/** 验证原生引用属于本应用的附件缓存，防止误读或误删其他文件。
 * @param path 元数据中的原生文件路径。
 */
function appDraftPath(path: string) {
  return (
    new RegExp('(?:^|\\/)(?:composer-drafts|resource-cache)\\/').test(path) &&
    !new RegExp('(?:^|\\/)\\.\\.(?:\\/|$)').test(path)
  )
}

/** 使用 IndexedDB 文件仓库，等事务提交后才确认落盘。
 * @param id 本地文件唯一标识。
 * @param action 读、写或删除。
 * @param blob 写入的二进制文件。
 */
async function browserFile(
  id: string,
  action: 'get' | 'put' | 'delete',
  blob?: Blob,
): Promise<Blob | undefined> {
  // #ifdef H5
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('coder-draft-files', 1)

    request.onupgradeneeded = () => request.result.createObjectStore('files')

    request.onsuccess = () => resolve(request.result)

    request.onerror = () => reject(new Error('无法打开草稿附件存储'))
  })

  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(
        'files',
        action === 'get' ? 'readonly' : 'readwrite',
      )
      const store = transaction.objectStore('files')
      const request =
        action === 'get'
          ? store.get(id)
          : action === 'put'
            ? store.put(blob, id)
            : store.delete(id)

      transaction.oncomplete = () =>
        resolve(action === 'get' ? request.result : undefined)

      transaction.onabort = () =>
        reject(new Error('草稿附件存储失败，可能空间不足'))

      transaction.onerror = () =>
        reject(new Error('草稿附件存储失败，可能空间不足'))
    })
  } finally {
    database.close()
  }

  // #endif
  // #ifndef H5
  void id

  void action

  void blob

  throw new Error('此平台不能访问浏览器附件仓库')
  // #endif
}

/** 复制附件到 App 私有持久目录，不读取或串行化整个文件。
 * @param path 系统选择、分享或截图的来源路径。
 * @param name 新文件唯一名称。
 */
async function copyAppFile(path: string, name: string): Promise<string> {
  // #ifdef APP-PLUS
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(
      '_doc/',
      (root) => {
        root.getDirectory(
          'composer-drafts',
          { create: true },
          (directory) => {
            plus.io.resolveLocalFileSystemURL(
              path,
              (entry) => {
                entry.copyTo(
                  directory,
                  name,
                  (copy) => resolve(copy.toLocalURL()),
                  () => reject(new Error('附件保存失败，请检查手机存储空间')),
                )
              },
              () => reject(new Error('附件源文件无法读取')),
            )
          },
          () => reject(new Error('无法创建草稿附件目录')),
        )
      },
      () => reject(new Error('无法访问 App 文件目录')),
    )
  })

  // #endif
  // #ifndef APP-PLUS
  void path

  void name

  throw new Error('此平台不能访问 App 文件目录')
  // #endif
}

/** 将附件保存到独立的文件仓库，返回可恢复的引用。
 * @param source 系统选择或分享产生的文件。
 */
export async function saveDraftFile(
  source: PickedAttachment,
): Promise<DraftFileReference> {
  if (source.durable) {
    return source.durable
  }
  const id =
    Date.now() +
    '-' +
    Math.random().toString(36).slice(2) +
    '-' +
    source.name.replace(new RegExp('[\\\\/:*?"<>|]', 'g'), '_').slice(-100)

  // #ifdef H5
  if (!source.blob) {
    throw new Error('附件缺少原始文件，无法保存草稿')
  }

  await browserFile(id, 'put', source.blob)

  return { kind: 'h5', id }
  // #endif
  // #ifdef APP-PLUS
  const path = source.path
    ? await copyAppFile(source.path!, id)
    : await cacheResourceFile(source.name, await source.read(), source.mime)

  return { kind: 'app', id: path }

  // #endif
  // #ifdef MP
  if (!source.path) {
    throw new Error('附件缺少原始路径，无法保存草稿')
  }
  const saved = await new Promise<string>((resolve, reject) =>
    uni.saveFile({
      tempFilePath: source.path!,
      success: (result) => resolve(result.savedFilePath),
      fail: () => reject(new Error('附件保存失败，请检查存储空间')),
    }),
  )

  return { kind: 'mp', id: saved }
  // #endif
}

/** 按持久引用恢复附件，文件丢失时保留条目并明确报告。
 * @param metadata 草稿附件元数据。
 */
export async function loadDraftFile(
  metadata: DraftFileMetadata,
): Promise<PickedAttachment> {
  const reference = metadata.reference

  if (!reference) {
    throw new Error('此附件上次未完成保存，请重新选择')
  }

  // #ifdef H5
  if (reference.kind === 'h5') {
    const blob = await browserFile(reference.id, 'get')

    if (!blob || blob.size !== metadata.size) {
      throw new Error('保存的附件已丢失或损坏，请重新选择')
    }
    const source = browserAttachments([
      new File([blob], metadata.name, { type: metadata.mime }),
    ])[0]

    source.durable = reference

    return source
  }

  // #endif
  // #ifdef APP-PLUS
  if (reference.kind === 'app') {
    if (!appDraftPath(reference.id)) {
      throw new Error('草稿附件路径不属于本应用的缓存目录')
    }

    await new Promise<void>((resolve, reject) =>
      plus.io.resolveLocalFileSystemURL(
        reference.id,
        (entry) => {
          entry.getMetadata(
            (data) =>
              data.size === metadata.size
                ? resolve()
                : reject(new Error('保存的附件大小异常，请重新选择')),
            () => reject(new Error('保存的附件无法读取')),
          )
        },
        () => reject(new Error('保存的附件已丢失，请重新选择')),
      ),
    )
    const source = nativeAttachment(
      reference.id,
      metadata.name,
      metadata.size,
      metadata.mime,
    )

    source.durable = reference

    return source
  }

  // #endif
  // #ifdef MP
  if (reference.kind === 'mp') {
    const source: PickedAttachment = {
      ...metadata,
      path: reference.id,
      preview: metadata.mime.startsWith('image/') ? reference.id : '',
      durable: reference,
      read: () =>
        new Promise((resolve, reject) =>
          uni.getFileSystemManager().readFile({
            filePath: reference.id,
            encoding: 'base64',
            success: (result) => resolve(String(result.data)),
            fail: () => reject(new Error('保存的附件无法读取')),
          }),
        ),
      dispose: () => {},
    }

    return source
  }
  // #endif
  throw new Error('此附件属于其他平台，请重新选择')
}

/** 为独立输入框复制附件，由新输入框负责释放这份副本。
 * @param source 原草稿中的附件。
 */
export async function copyDraftAttachment(source: PickedAttachment) {
  let reference: DraftFileReference
  let cleanup: () => Promise<void>

  // #ifndef MP
  reference = await saveDraftFile({ ...source, durable: undefined })

  cleanup = () => deleteDraftFile(reference)
  // #endif
  // #ifdef MP
  const path = await cacheResourceFile(
    Math.random().toString(36).slice(2) + '-' + source.name,
    await source.read(),
    source.mime,
  )

  reference = { kind: 'mp', id: path }

  cleanup = () =>
    new Promise<void>((resolve, reject) => {
      uni.getFileSystemManager().unlink({
        filePath: path,
        success: () => resolve(),
        fail: () => reject(new Error('草稿附件清理失败')),
      })
    })
  // #endif

  try {
    const copy = await loadDraftFile({
      ...source,
      key: reference.id,
      reference,
    })
    const release = copy.dispose

    copy.durable = undefined

    copy.dispose = () => {
      release()

      void cleanup().catch(() => {})
    }

    return copy
  } catch (cause) {
    await cleanup().catch(() => {})

    throw cause
  }
}

/** 在元数据提交后删除不再被任何草稿引用的文件。
 * @param reference 已发送或明确删除的附件引用。
 */
export async function deleteDraftFile(reference: DraftFileReference) {
  if (reference.kind === 'app' && !appDraftPath(reference.id)) {
    throw new Error('草稿附件路径不属于本应用的缓存目录')
  }

  // #ifdef H5
  if (reference.kind === 'h5') {
    await browserFile(reference.id, 'delete')
  }

  // #endif
  // #ifdef APP-PLUS
  if (reference.kind === 'app') {
    await new Promise<void>((resolve, reject) =>
      plus.io.resolveLocalFileSystemURL(
        reference.id,
        (entry) =>
          entry.remove(
            () => resolve(),
            () => reject(new Error('草稿附件清理失败')),
          ),
        () => resolve(),
      ),
    )
  }

  // #endif
  // #ifdef MP
  if (reference.kind === 'mp') {
    await new Promise<void>((resolve, reject) =>
      uni.removeSavedFile({
        filePath: reference.id,
        success: () => resolve(),
        fail: () => reject(new Error('草稿附件清理失败')),
      }),
    )
  }
  // #endif
}
