import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { KnowledgeNoteImage } from '@coder/protocol/personalKnowledge'
import { isAttachmentImage, type StoredAttachment } from './AttachmentStore'

export interface KnowledgeNoteImages {
  generatedBy?: string
  images: { name: string; mime: string; bytes: Buffer }[]
}

const inlineImageToken = new RegExp(
  '(?<!\\\\)!\\[截图\\]\\(note-upload:(\\d+)( "(?:\\\\.|[^"\\\\\\r\\n])*")?\\)',
  'g',
)

/** Ensure every inline image references a file supplied in this confirmation.
 * @param markdown Confirmed body.
 * @param files Images in upload order.
 */
export function validateCaptureImages(
  markdown: string,
  files: KnowledgeNoteImages,
) {
  const indexes = new Set(
    Array.from(markdown.matchAll(inlineImageToken), ([, index]) =>
      Number(index),
    ),
  )

  if (
    indexes.size !== files.images.length ||
    [...indexes].some((index) => index >= files.images.length)
  ) {
    throw new Error('正文图片未上传完整，请重新添加后再确认')
  }
}

/** 为已校验的正文图片分配私有文件名。
 * @param files 网关准备的图片内容。
 */
export function noteImages(files?: KnowledgeNoteImages) {
  return (files?.images ?? []).map(({ bytes, mime, name }) => ({
    id: randomUUID(),
    size: bytes.length,
    mime,
    name: name || '截图',
    ...(files?.generatedBy && { generatedBy: files.generatedBy }),
  }))
}

/** Keep background images the editor had not yet seen when it saved.
 * @param markdown Editor's submitted body.
 * @param images Current image metadata from disk.
 * @param retained Image IDs the submission explicitly keeps.
 * @param known Image IDs visible to the editor when it made the submission.
 */
export function keepBackgroundImages(
  markdown: string,
  images: readonly KnowledgeNoteImage[],
  retained: unknown,
  known: unknown,
) {
  const added = images.filter(
    ({ id, generatedBy }) =>
      generatedBy && !(Array.isArray(known) && known.includes(id)),
  )
  const absent = added.filter(
    ({ id }) =>
      !markdown.includes('](./' + id + ')') &&
      !markdown.includes('](./' + id + ' '),
  )

  return {
    markdown: absent.length
      ? [
          markdown.trimEnd(),
          ...absent.map(({ id }) => '![生成图片](./' + id + ')'),
        ].join('\n\n') + '\n'
      : markdown,
    retained: Array.isArray(retained)
      ? [...new Set([...retained, ...added.map(({ id }) => id)])]
      : retained,
  }
}

/** 将正文中的上传占位符换成已保存的图片引用。
 * @param markdown 正文。
 * @param added 按上传顺序排列的图片信息。
 */
export function inlineUploads(markdown: string, added: KnowledgeNoteImage[]) {
  return markdown.replace(inlineImageToken, (token, index, title = '') =>
    added[Number(index)]
      ? '![截图](./' + added[Number(index)].id + title + ')'
      : token,
  )
}

/** Read authenticated image uploads for the note.
 * @param attachments Images resolved for the requesting client.
 */
export async function prepareKnowledgeNoteImages(
  attachments: StoredAttachment[],
): Promise<KnowledgeNoteImages> {
  const images: KnowledgeNoteImages['images'] = []

  for (const { path, name, mime } of attachments) {
    const bytes = await readFile(path)

    if (!isAttachmentImage(bytes, mime)) {
      throw new Error('无法读取图片：' + name)
    }

    images.push({ name, mime, bytes })
  }

  return { images }
}
