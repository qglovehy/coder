import type { RemoteAttachment } from '../types/protocol'
import { readAttachmentBase64 } from './attachments'
import {
  browserAttachments,
  nativeAttachment,
  type PickedAttachment,
} from './attachmentPicker'
import { cacheResourceFile } from './resourceFiles'

/** 将电脑队列的附件复制为可编辑、可持久保存的本地草稿，失败时释放已取得的资源。
 * @param projectId 附件所属项目。
 * @param files 电脑队列中已验证的附件元数据。
 */
export async function restoreRemoteAttachments(
  projectId: string,
  files: RemoteAttachment[],
) {
  const sources: PickedAttachment[] = []

  try {
    for (const file of files) {
      const base64 = await readAttachmentBase64(projectId, file)

      // #ifdef H5
      const bytes = uni.base64ToArrayBuffer(base64)

      sources.push(
        ...browserAttachments([
          new File([bytes], file.name, { type: file.mime }),
        ]),
      )
      // #endif
      // #ifndef H5
      const path = await cacheResourceFile(file.name, base64, file.mime)
      const source = nativeAttachment(
        path,
        file.name,
        file.size,
        file.mime,
        true,
      )

      source.read = () => Promise.resolve(base64)

      sources.push(source)
      // #endif
    }

    return sources
  } catch (cause) {
    for (const source of sources) {
      source.dispose()
    }

    throw cause
  }
}
