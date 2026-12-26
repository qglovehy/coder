import { attachmentLimits } from '@coder/protocol/attachments'
import { resourceFileType } from '@coder/protocol/resources'
import { readNativeAttachment } from './nativeAttachmentReader'
import { writeAndroidBase64File } from './resourceFiles'

const inlineImage = new RegExp(
  '^data:(image/(?:png|jpeg|gif|webp));base64,',
  'i',
)
let previousAndroidImage: unknown

/** 通过现有 App 文件提供者将原图放入 Android 系统剪贴板。
 * @param base64 原始图片内容。
 * @param extension 图片扩展名，供接收方识别格式。
 */
function copyAndroidImage(base64: string, extension: string) {
  const invoke = plus.android.invoke as unknown as (
    object: unknown,
    method: string,
    ...args: unknown[]
  ) => unknown
  const activity = plus.android.runtimeMainActivity()
  const cache =
    invoke(activity, 'getExternalCacheDir') || invoke(activity, 'getCacheDir')
  const file = invoke(
    'java.io.File',
    'createTempFile',
    'copied-image-',
    '.' + extension,
    cache,
  )

  try {
    writeAndroidBase64File(file, base64)
    const authority =
      String(invoke(activity, 'getPackageName')) + '.dc.fileprovider'
    const uri = invoke(
      'io.dcloud.common.util.DCloud_FileProvider',
      'getUriForFile',
      activity,
      authority,
      file,
    )
    const resolver = invoke(activity, 'getContentResolver')
    const mime = String(invoke(resolver, 'getType', uri))

    if (!mime.startsWith('image/')) {
      throw new Error('系统无法读取剪贴板图片')
    }
    const clip = invoke(
      'android.content.ClipData',
      'newUri',
      resolver,
      '图片',
      uri,
    )
    const clipboard = invoke(activity, 'getSystemService', 'clipboard')

    invoke(clipboard, 'setPrimaryClip', clip)
  } catch (error) {
    invoke(file, 'delete')

    throw error
  }

  const previous = previousAndroidImage

  previousAndroidImage = file

  if (previous) {
    try {
      invoke(previous, 'delete')
    } catch {
      // 旧缓存由系统清理，当前图片已写入剪贴板。
    }
  }
}

/** 将原图解码为 iOS 图片并写入系统剪贴板。
 * @param base64 原始图片内容。
 */
function copyIosImage(base64: string) {
  const invoke = plus.ios.invoke as unknown as (
    object: unknown,
    method: string,
    ...args: unknown[]
  ) => unknown
  const data = invoke(
    invoke('NSData', 'alloc'),
    'initWithBase64EncodedString:options:',
    base64,
    0,
  )
  const image = data && invoke('UIImage', 'imageWithData:', data)

  try {
    if (!image) {
      throw new Error('图片解码失败')
    }

    invoke(invoke('UIPasteboard', 'generalPasteboard'), 'setImage:', image)
  } finally {
    if (image) {
      plus.ios.deleteObject(image as object)
    }

    if (data) {
      plus.ios.deleteObject(data as object)
    }
  }
}

/** 将 App 中显示的原始附件写入系统图片剪贴板。
 * @param source 附件的图片数据或手机上的文件路径。
 * @param name 附件名称，供本地文件识别图片格式。
 */
export async function copyNativeImage(source: string, name: string) {
  const inline = inlineImage.exec(source)
  const type = resourceFileType(name, inline?.[1]?.toLowerCase())

  if (type.kind !== 'image') {
    throw new Error('无法识别附件图片格式')
  }
  const base64 = inline
    ? source.slice(inline[0].length)
    : await readNativeAttachment(source)

  if (
    !base64 ||
    base64.length > Math.ceil(attachmentLimits.fileBytes / 3) * 4
  ) {
    throw new Error('附件为空或超过图片大小限制')
  }

  if (plus.os.name === 'Android') {
    const extension = type.mime === 'image/jpeg' ? 'jpg' : type.mime.slice(6)

    copyAndroidImage(base64, extension)
  } else {
    copyIosImage(base64)
  }
}
