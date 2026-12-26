import type { InjectionKey, ShallowRef } from 'vue'

export interface AttachmentPreviewRequest {
  source: string
  name: string
  close: () => void
}

export const attachmentPreviewTarget: InjectionKey<
  ShallowRef<AttachmentPreviewRequest | undefined>
> = Symbol('attachmentPreviewTarget')
