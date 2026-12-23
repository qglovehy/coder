import { attachmentLimits } from '@coder/protocol/attachments'
import { nativeAttachment, type PickedAttachment } from './attachmentPicker'
import { imageAccess, requestImageAccess } from './attachmentPermissions'
import { isAndroidApp } from './platform'
// #ifdef APP-PLUS
import { cacheAndroidAttachment } from './androidAttachmentCache'
// #endif

export interface RecentScreenshot {
  id: string
  uri: string
  name: string
  createdAt: number
}

export const screenshotLifetime = 120000

/** 判断运行环境是否可以查询 Android 相册。 */
export function screenshotSupported() {
  return isAndroidApp()
}

/** 开启截图提醒前确认完整相册读取权限，部分授权仍可手动选择图片。 */
export async function requestScreenshotPermission() {
  if (!screenshotSupported()) {
    throw new Error('当前平台请通过添加图片选择截图')
  }

  // #ifdef APP-PLUS
  if ((await requestImageAccess()) !== 'full') {
    throw new Error('截图提醒需要允许读取相册；仅授权部分照片时请手动添加图片')
  }
  // #endif
}

/** 读取两分钟内最新的截图元数据，未授权时不查询相册、不触发权限弹窗。
 * @param now 当前时间，用于排除旧图片和未来时间。
 */
export function readRecentScreenshot(
  now = Date.now(),
): RecentScreenshot | null {
  if (!screenshotSupported()) {
    return null
  }

  // #ifdef APP-PLUS
  const invoke = plus.android.invoke as unknown as (
    object: unknown,
    method: string,
    ...args: unknown[]
  ) => unknown
  const activity = plus.android.runtimeMainActivity()

  if (imageAccess() !== 'full') {
    return null
  }

  const resolver = invoke(activity, 'getContentResolver')
  const collection = invoke(
    'android.net.Uri',
    'parse',
    'content://media/external/images/media',
  )
  let cursor: unknown

  try {
    cursor = invoke(
      resolver,
      'query',
      collection,
      null,
      'date_added >= ' + Math.floor((now - screenshotLifetime) / 1000),
      null,
      'date_added DESC, _id DESC',
    )

    if (!cursor) {
      return null
    }

    /** 读取可选相册字段，不依赖不同 Android 版本的存储路径列。
     * @param column 相册元数据列名。
     */
    function value(column: string) {
      const index = Number(invoke(cursor, 'getColumnIndex', column))

      return index >= 0 ? String(invoke(cursor, 'getString', index) || '') : ''
    }

    for (let count = 0; count < 20 && invoke(cursor, 'moveToNext'); count++) {
      const id = value('_id')
      const name = value('_display_name')
      const mime = value('mime_type')
      const size = Number(value('_size'))
      const createdAt = Number(value('date_added')) * 1000
      const location = [
        name,
        value('relative_path'),
        value('bucket_display_name'),
      ].join('/')

      if (
        !new RegExp('^[1-9]\\d*$').test(id) ||
        !name ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > attachmentLimits.fileBytes ||
        !Number.isFinite(createdAt) ||
        !new RegExp('^image\\/(png|jpeg|webp)$').test(mime) ||
        !new RegExp('screen[\\s_-]*(shot|capture)|截[屏图]', 'i').test(location) ||
        createdAt < now - screenshotLifetime ||
        createdAt > now + 1000
      ) {
        continue
      }

      return {
        id: id + ':' + createdAt,
        uri: 'content://media/external/images/media/' + id,
        name,
        createdAt,
      }
    }

    return null
  } finally {
    if (cursor) {
      invoke(cursor, 'close')
    }
  }

  // #endif
  // #ifndef APP-PLUS
  void now

  return null
  // #endif
}

/** 把截图复制到可释放的私有缓存，原始相册图片保持完整。
 * @param screenshot 已筛选的新截图元数据。
 */
export function cacheRecentScreenshot(
  screenshot: RecentScreenshot,
): PickedAttachment {
  // #ifdef APP-PLUS
  const uri = plus.android.invoke('android.net.Uri', 'parse', screenshot.uri)
  const file = cacheAndroidAttachment(uri, screenshot.name)

  return nativeAttachment(file.path, file.name, file.size, file.mime, true)

  // #endif
  // #ifndef APP-PLUS
  void screenshot

  throw new Error('当前平台请通过添加图片选择截图')
  // #endif
}
