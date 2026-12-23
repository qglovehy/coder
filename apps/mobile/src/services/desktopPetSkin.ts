import {
  desktopPetUploadChunk,
  maxDesktopPetUpload,
  type DesktopPetStatus,
} from '@coder/protocol/desktopPet'
import type { PickedAttachment } from './attachmentPicker'
import { transport } from './transport'

const action = 'device.desktopPetSkin'

/** Import a ZIP through the authenticated computer connection.
 * @param file Chosen browser or native file.
 * @param active Whether the workbench is still connected to the same computer.
 * @param progress Progress update after a confirmed chunk.
 */
export async function uploadDesktopPetSkin(
  file: PickedAttachment,
  active: () => boolean,
  progress: (percent: number) => void,
) {
  if (
    !new RegExp('\\.zip$', 'i').test(file.name) ||
    !file.size ||
    file.size > maxDesktopPetUpload
  ) {
    throw new Error('请选择 12 MB 以内的 ZIP')
  }
  const nativeData = file.blob ? undefined : await file.read()

  if (!active()) {
    throw new Error('桌宠上传已取消')
  }

  const { id } = await transport.request<{ id: string }>(action, {
    stage: 'begin',
    kind: 'zip',
    name: file.name,
    size: file.size,
  })

  try {
    for (let offset = 0; offset < file.size; offset += desktopPetUploadChunk) {
      const end = Math.min(offset + desktopPetUploadChunk, file.size)
      // Each complete chunk is a multiple of three bytes, so native Base64 can be sliced directly.
      const data = file.blob
        ? btoa(
            Array.from(
              new Uint8Array(await file.blob.slice(offset, end).arrayBuffer()),
              (byte) => String.fromCharCode(byte),
            ).join(''),
          )
        : nativeData!.slice((offset / 3) * 4, Math.ceil(end / 3) * 4)

      if (!active()) {
        throw new Error('桌宠上传已取消')
      }

      await transport.request(action, { stage: 'chunk', id, offset, data })

      progress(Math.floor((end / file.size) * 100))
    }

    if (!active()) {
      throw new Error('桌宠上传已取消')
    }

    return await transport.request<DesktopPetStatus>(action, {
      stage: 'finish',
      id,
    })
  } catch (cause) {
    if (active()) {
      void transport.request(action, { stage: 'cancel', id }).catch(() => {})
    }
    throw cause
  }
}

/** Select a saved pet or the built-in character.
 * @param skinId Saved skin id or an empty string for the built-in character.
 */
export function selectDesktopPetSkin(skinId: string) {
  return transport.request<DesktopPetStatus>(
    action,
    skinId ? { stage: 'select', skinId } : { stage: 'reset' },
  )
}

/** Delete a custom character installed on the connected computer.
 * @param skinId Saved skin id.
 */
export function deleteDesktopPetSkin(skinId: string) {
  return transport.request<DesktopPetStatus>(action, {
    stage: 'delete',
    skinId,
  })
}

/** Save the built-in example to the connected computer's desktop. */
export function downloadDesktopPetSample() {
  return transport.request<{ name: string }>(action, { stage: 'sample' })
}
