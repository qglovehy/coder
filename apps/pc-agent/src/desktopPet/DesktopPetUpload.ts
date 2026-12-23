import { randomUUID } from 'node:crypto'
import {
  desktopPetUploadChunk,
  maxDesktopPetUpload,
} from '@coder/protocol/desktopPet'

type Upload = {
  owner: object
  id: string
  kind: 'png' | 'zip'
  name?: string
  bytes: Buffer
  received: number
  expires: number
}

export class DesktopPetUpload {
  private upload?: Upload

  /** Transfer one bounded file before validating it as a desktop pet skin.
   * @param owner Authenticated socket context that owns the upload.
   * @param request Begin, chunk, finish or cancel payload.
   */
  transfer(owner: object, request: unknown) {
    const payload = request as {
      stage?: string
      kind?: 'png' | 'zip'
      name?: unknown
      size?: number
      id?: string
      offset?: number
      data?: string
    } | null
    const now = Date.now()

    if (this.upload && now >= this.upload.expires) {
      this.upload = undefined
    }

    if (payload?.stage === 'begin') {
      const { kind, size } = payload

      if (
        (kind !== 'png' && kind !== 'zip') ||
        typeof size !== 'number' ||
        !Number.isInteger(size) ||
        size < 1 ||
        size > maxDesktopPetUpload
      ) {
        throw new Error('请选择 12 MB 以内的 PNG 或 ZIP')
      }

      if (this.upload && this.upload.owner !== owner) {
        throw new Error('另一处设置正在上传桌宠形象')
      }
      const id = randomUUID()
      const name =
        typeof payload.name === 'string'
          ? Array.from(
              (payload.name.split(new RegExp('[/\\\\]')).at(-1) ?? '')
                .replace(new RegExp('\\.(?:png|zip)$', 'i'), '')
                .replace(new RegExp('[\\p{Cc}\\p{Cf}]', 'gu'), '')
                .trim(),
            )
              .slice(0, 64)
              .join('')
          : undefined

      this.upload = {
        owner,
        id,
        kind,
        name,
        bytes: Buffer.allocUnsafe(size),
        received: 0,
        expires: now + 60000,
      }

      return { id }
    }

    const upload = this.upload

    if (!upload || upload.owner !== owner || payload?.id !== upload.id) {
      throw new Error('桌宠上传已失效，请重新选择文件')
    }

    if (payload.stage === 'cancel') {
      this.upload = undefined

      return {}
    }

    if (payload.stage === 'finish' && upload.received === upload.bytes.length) {
      this.upload = undefined

      return {
        kind: upload.kind,
        bytes: upload.bytes,
        ...(upload.name && { name: upload.name }),
      }
    }

    if (
      payload.stage === 'chunk' &&
      typeof payload.data === 'string' &&
      payload.data.length <= 4 * Math.ceil(desktopPetUploadChunk / 3) &&
      new RegExp('^[A-Za-z0-9+/]+={0,2}$').test(payload.data) &&
      payload.data.length % 4 === 0
    ) {
      const data = Buffer.from(payload.data, 'base64')

      if (
        data.length &&
        upload.received === payload.offset &&
        upload.received + data.length <= upload.bytes.length
      ) {
        data.copy(upload.bytes, upload.received)

        upload.received += data.length

        upload.expires = now + 60000

        return {}
      }
    }
    throw new Error('桌宠上传数据不完整')
  }

  /** Release a staged upload when its authenticated socket disconnects.
   * @param owner Closed authenticated socket context.
   */
  disconnect(owner: object) {
    if (this.upload?.owner === owner) {
      this.upload = undefined
    }
  }
}
