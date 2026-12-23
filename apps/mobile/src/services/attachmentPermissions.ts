import { isAndroidApp, readSetting, writeSetting } from './platform'
import { showDialog } from './dialog'

export type ImageAccess = 'full' | 'partial' | 'denied'
const selectedImagesPermission =
  'android.permission.READ_MEDIA_VISUAL_USER_SELECTED'
const audioReadPermission = 'android.permission.READ_MEDIA_AUDIO'
const legacyWritePermission = 'android.permission.WRITE_EXTERNAL_STORAGE'
let pending: Promise<ImageAccess> | undefined
let filePending: Promise<void> | undefined

/** 打开系统设置后结束所有正在等待的附件选择，避免后台继续打开选择页。 */
class AttachmentSettingsOpenedError extends Error {}

/** 获取当前 Android API 级别，权限名称必须与设备版本对应。 */
function androidVersion() {
  const version = plus.android.importClass(
    'android.os.Build$VERSION',
  ) as unknown as { SDK_INT: number }

  return Number(version.SDK_INT)
}

/** 获取读取完整相册所需的权限，Android 13 起使用图片媒体权限。 */
export function imageReadPermission() {
  return androidVersion() >= 33
    ? 'android.permission.READ_MEDIA_IMAGES'
    : 'android.permission.READ_EXTERNAL_STORAGE'
}

/** 检查单项读取授权，避免已授权后再次弹窗。
 * @param permission 系统权限名称。
 */
function permissionGranted(permission: string) {
  return (
    Number(
      plus.android.invoke(
        plus.android.runtimeMainActivity(),
        'checkSelfPermission',
        permission,
      ),
    ) === 0
  )
}

/** 系统不再允许弹出授权框时提供设置入口；已废弃的写存储权限不作为跳转依据。
 * @param deniedAlways 系统返回的永久拒绝权限列表。
 */
async function guideDeniedPermissions(deniedAlways: string[]) {
  const actionable = deniedAlways.filter((permission) =>
    [
      audioReadPermission,
      imageReadPermission(),
      ...(androidVersion() <= 29 ? [legacyWritePermission] : []),
    ].includes(permission),
  )

  if (!actionable.length) {
    return
  }

  const { confirm: openSettings } = await showDialog({
    title: '附件访问权限未开启',
    content:
      '系统已停止弹出部分授权提示。如图片或附件选择页为空，请在 CodeR 权限设置中允许图片和视频、音乐和音频、文件访问。',
    confirmText: '去设置',
    cancelText: '暂不设置',
  })

  if (!openSettings) {
    return
  }

  openAttachmentPermissionSettings()

  throw new AttachmentSettingsOpenedError(
    '请开启音乐和音频、文件等所需权限，返回 APP 后重新添加附件',
  )
}

/** 打开当前安装包的权限设置，鸿蒙宿主授权仍需在卓易通或手机设置中管理。 */
export function openAttachmentPermissionSettings() {
  if (!isAndroidApp()) {
    return
  }

  try {
    const activity = plus.android.runtimeMainActivity()
    const intent = plus.android.newObject(
      'android.content.Intent',
      'android.settings.APPLICATION_DETAILS_SETTINGS',
    )
    const packageName = plus.android.invoke(activity, 'getPackageName')
    const uri = plus.android.invoke(
      'android.net.Uri',
      'parse',
      'package:' + packageName,
    )

    plus.android.invoke(intent, 'setData', uri)

    plus.android.invoke(activity, 'startActivity', intent)
  } catch {
    throw new Error(
      '无法打开应用权限设置，请在手机设置 → 应用和元服务 → CodeR 中开启权限',
    )
  }
}

/** 解释所选文件授权和鸿蒙宿主授权，避免把 Android 授权结果当成卓易通已经授权。 */
export async function showFileAccessGuide() {
  await showDialog({
    title: '文件访问授权',
    content:
      '选择文件时授权。\n\n鸿蒙 / 卓易通：找不到文件时，前往卓易通 → 我的 → 文件互传 → 去授权，再导入文件。',
    confirmText: '知道了',
    showCancel: false,
  })
}

/** 首次安装后说明文件授权入口，只提示一次，不把说明弹窗计作已获得权限。 */
export async function initializeFileAccessGuide() {
  const key = 'coder-file-access-guide-v1'

  if (!isAndroidApp() || readSetting(key) === '1') {
    return
  }

  writeSetting(key, '1')

  await showFileAccessGuide()
}

/** 区分完整、部分与未授权；不以部分照片访问权限代替完整相册读取。 */
export function imageAccess(): ImageAccess {
  if (!isAndroidApp()) {
    return 'denied'
  }

  if (permissionGranted(imageReadPermission())) {
    return 'full'
  }

  if (androidVersion() >= 34 && permissionGranted(selectedImagesPermission)) {
    return 'partial'
  }

  return 'denied'
}

/** 申请图片及音频或旧版存储读写权限，合并启动与用户点击产生的并发请求。 */
export async function requestImageAccess(): Promise<ImageAccess> {
  if (!isAndroidApp()) {
    throw new Error('当前平台不支持 Android 相册权限申请')
  }

  if (filePending) {
    try {
      await filePending
    } catch (error) {
      if (error instanceof AttachmentSettingsOpenedError) {
        throw error
      }

      // 文件授权失败由原调用方提示，随后独立检查图片授权。
    }
  }

  if (pending) {
    return pending
  }

  const additionalPermission =
    androidVersion() >= 33 ? audioReadPermission : legacyWritePermission

  if (imageAccess() === 'full' && permissionGranted(additionalPermission)) {
    return 'full'
  }

  const permission = imageReadPermission()
  const imagePermissions =
    androidVersion() >= 34
      ? [permission, selectedImagesPermission]
      : [permission]
  const permissions = [
    ...(imageAccess() === 'full' ? [] : imagePermissions),
    ...(!permissionGranted(additionalPermission) ? [additionalPermission] : []),
  ]
  const existingAccess = imageAccess()

  pending = new Promise<ImageAccess>((resolve, reject) => {
    plus.android.requestPermissions(
      permissions,
      (result) => {
        void guideDeniedPermissions(result.deniedAlways || []).then(() => {
          if (
            existingAccess === 'full' ||
            result.granted.includes(permission)
          ) {
            resolve('full')
          } else if (
            existingAccess === 'partial' ||
            result.granted.includes(selectedImagesPermission)
          ) {
            resolve('partial')
          } else {
            reject(
              new Error(
                '未获得照片或文件读取权限，请在系统设置 → CodeR → 权限中允许访问照片和文件',
              ),
            )
          }
        }, reject)
      },
      () =>
        reject(new Error('无法申请照片或文件读取权限，请检查系统应用权限设置')),
    )
  })

  try {
    return await pending
  } finally {
    pending = undefined
  }
}

/** 文件选择前补齐存储或音频授权；新版文档使用系统授予的 URI，不以拒绝音频权限阻止普通文档。 */
export async function requestFileAccess() {
  if (!isAndroidApp()) {
    return
  }

  // 启动和图片选择可能正在申请相同权限，先等待完成再检查，避免两个系统弹窗互相覆盖。
  if (pending) {
    try {
      await pending
    } catch (error) {
      if (error instanceof AttachmentSettingsOpenedError) {
        throw error
      }

      // 图片授权失败由原调用方提示，不以相册拒绝阻止系统文档选择。
    }
  }

  if (filePending) {
    return filePending
  }

  const permissions =
    androidVersion() >= 33
      ? [audioReadPermission]
      : [imageReadPermission(), legacyWritePermission]
  const missing = permissions.filter(
    (permission) => !permissionGranted(permission),
  )

  if (!missing.length) {
    return
  }

  filePending = new Promise<void>((resolve, reject) => {
    plus.android.requestPermissions(
      missing,
      (result) => {
        void guideDeniedPermissions(result.deniedAlways || []).then(() => {
          if (
            androidVersion() >= 33 ||
            permissionGranted(imageReadPermission()) ||
            result.granted.includes(imageReadPermission())
          ) {
            resolve()
          } else {
            reject(
              new Error(
                '未获得文件访问权限，请在系统设置 → CodeR → 权限中允许音乐和音频、文件访问',
              ),
            )
          }
        }, reject)
      },
      () =>
        reject(
          new Error('无法申请文件访问权限，请检查音乐和音频、文件权限设置'),
        ),
    )
  })

  try {
    await filePending
  } finally {
    filePending = undefined
  }
}

/** 安装或升级后补齐图片、音频和旧版存储权限，拒绝后不在每次启动重复弹窗。 */
export async function initializeAttachmentPermissions() {
  if (
    !isAndroidApp() ||
    readSetting('coder-attachment-permission-initialized-v2') === '1'
  ) {
    return
  }

  writeSetting('coder-attachment-permission-initialized-v2', '1')

  return requestImageAccess()
}
