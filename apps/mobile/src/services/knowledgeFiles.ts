import {
  knowledgeTransferBytes,
  knowledgeImportWarningBytes,
  type KnowledgeBackupExport,
  type KnowledgeBackupRestore,
  type KnowledgeOriginalFile,
} from '@coder/protocol/personalKnowledge'
import type { PickedAttachment } from './attachmentPicker'
import { cacheResourceFile, openResourceFile } from './resourceFiles'
import { saveExportFile } from './saveExportFile'
import { transport } from './transport'

// 按 3 字节对齐，Base64 编码后占 240 KiB，给 256 KiB 请求留出头部空间。
const uploadChunkBytes = 180 * 1024

/** Transfer a selected file in bounded chunks and commit its original with the source record.
 * @param file 用户选择的原件。
 * @param source 资料标题、类别和正文等信息。
 * @param progress 每次确认写入后更新传输进度。
 */
export async function saveKnowledgeFile(
  file: PickedAttachment,
  source: object,
  progress: (value: number) => void,
) {
  return transferKnowledgeFile<{ id: string }>(file, source, progress, false)
}

/** Transfer a full portable backup and activate it after server-side validation.
 * @param file 用户明确选择的知识库 ZIP。
 * @param progress 已上传的百分比。
 * @param current 发起导入的连接是否仍然有效。
 */
export async function restoreKnowledgeFile(
  file: PickedAttachment,
  progress: (value: number) => void,
  current: () => boolean = () => true,
) {
  return transferKnowledgeFile<KnowledgeBackupRestore>(
    file,
    { confirmed: true },
    progress,
    true,
    current,
  )
}

/** Retrieve a Linux agent's temporary ZIP through the authenticated connection.
 * @param file 导出服务返回的 ZIP 标识、名称及大小。
 * @param progress 已接收的百分比。
 * @param current 当前连接是否仍是导出备份的代理。
 */
export async function downloadKnowledgeBackup(
  file: KnowledgeBackupExport,
  progress: (value: number) => void,
  current: () => boolean,
) {
  const parts: Uint8Array[] = []

  try {
    for (let offset = 0; offset < file.size; offset += knowledgeTransferBytes) {
      if (!current()) {
        throw new Error('连接的电脑已更换，请重新导出知识库')
      }
      const response = await transport.request<{
        data?: string
        offset?: number
        error?: string
      }>('knowledge.backupRead', { id: file.id, offset })
      const end = Math.min(offset + knowledgeTransferBytes, file.size)

      if (typeof response.data !== 'string' || response.offset !== end) {
        throw new Error(response.error || '知识库备份下载不完整')
      }
      const bytes = new Uint8Array(uni.base64ToArrayBuffer(response.data))

      if (bytes.byteLength !== end - offset) {
        throw new Error('知识库备份下载不完整')
      }

      parts.push(bytes)

      progress(Math.floor((end / file.size) * 100))
    }
  } finally {
    if (current()) {
      await transport
        .request('knowledge.backupDownloadClose', { id: file.id })
        .catch(() => {})
    }
  }

  if (!current()) {
    throw new Error('连接的电脑已更换，请重新导出知识库')
  }

  return saveExportFile(file.name, parts, 'application/zip')
}

/** Reuse the knowledge file protocol for the two isolated upload queues.
 * @param file 待分块传输的本地文件。
 * @param metadata 完成上传时交给代理的业务参数。
 * @param progress 已上传的百分比。
 * @param backup 是否是整库备份。
 * @param current 发起导入的连接是否仍然有效。
 */
async function transferKnowledgeFile<T>(
  file: PickedAttachment,
  metadata: object,
  progress: (value: number) => void,
  backup: boolean,
  current: () => boolean = () => true,
) {
  const prefix = backup ? 'knowledge.backup' : 'knowledge.file'
  const id = await stageKnowledgeFile(file, prefix, progress, current)

  if (!current()) {
    throw new Error('连接已变化，已停止导入')
  }

  try {
    return await transport.request<T>(
      prefix + (backup ? 'Restore' : 'Finish'),
      { ...metadata, id },
    )
  } catch (cause) {
    if (current()) {
      void transport.request(prefix + 'Cancel', { id }).catch(() => {})
    }
    throw cause
  }
}

/** Stream bounded chunks into a private upload without committing a source.
 * @param file File to stage.
 * @param prefix Upload action namespace.
 * @param progress Percentage acknowledged by the computer.
 * @param current 发起导入的连接是否仍然有效。
 */
async function stageKnowledgeFile(
  file: PickedAttachment,
  prefix: string,
  progress: (value: number) => void,
  current: () => boolean,
) {
  const started = await transport.request<{ id?: string; error?: string }>(
    prefix + 'Begin',
    {
      name: file.name,
      size: file.size,
      confirmLarge: file.size > knowledgeImportWarningBytes,
    },
  )

  if (!started.id) {
    throw new Error(started.error || '无法上传原件')
  }

  const id = started.id

  try {
    const native = file.blob || file.readRange ? '' : await file.read()

    for (let offset = 0; offset < file.size; offset += uploadChunkBytes) {
      const end = Math.min(offset + uploadChunkBytes, file.size)
      const data = file.blob
        ? uni.arrayBufferToBase64(
            await file.blob.slice(offset, end).arrayBuffer(),
          )
        : file.readRange
          ? await file.readRange(offset, end)
          : native.slice((offset / 3) * 4, Math.ceil(end / 3) * 4)

      if (!current()) {
        throw new Error('连接已变化，已停止上传')
      }
      const response = await transport.request<{
        offset?: number
        error?: string
      }>(prefix + 'Chunk', { id, data, offset })

      if (response.offset !== end) {
        throw new Error(response.error || '原件传输不完整')
      }

      progress(Math.floor((end / file.size) * 100))
    }

    return id
  } catch (cause) {
    if (current()) {
      void transport.request(prefix + 'Cancel', { id }).catch(() => {})
    }
    throw cause
  }
}

/** Download the registered original and use the platform's standard file opening behavior.
 * @param id 原件对应的资料标识。
 * @param file 保存的文件名称和字节数。
 * @param path 登记的项目文件夹内相对路径，省略时下载资料附件。
 */
export async function openKnowledgeFile(
  id: string,
  file: KnowledgeOriginalFile,
  path?: string,
) {
  const chunks: string[] = []

  for (let offset = 0; offset < file.size; offset += knowledgeTransferBytes) {
    const result = await transport.request<{
      data?: string
      offset?: number
      error?: string
    }>(path === undefined ? 'knowledge.fileRead' : 'knowledge.folderRead', {
      id,
      offset,
      path,
    })

    if (
      typeof result.data !== 'string' ||
      result.offset !== Math.min(offset + knowledgeTransferBytes, file.size)
    ) {
      throw new Error(result.error || '原件读取不完整')
    }

    chunks.push(result.data)
  }

  const cache = await cacheResourceFile(file.name, chunks.join(''), '')

  await openResourceFile(cache, file.name)
}
