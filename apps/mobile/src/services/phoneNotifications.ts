import { androidNativeBridge } from './nativeBridge'
import { isAndroidApp } from './platform'
import { readonly, ref } from 'vue'

export interface PhoneNotification {
  id?: string
  title: string
  content: string
}

const notificationPermission = 'android.permission.POST_NOTIFICATIONS'
let permissionRequest: Promise<void> | undefined
const lastResult = ref({ error: '', message: '' })
export const phoneNotificationResult = readonly(lastResult)

/** 判断是否安装了 Android 手机通知实现，其他平台不调用原生对象。 */
export function phoneNotificationsSupported() {
  return (
    isAndroidApp() &&
    typeof androidNativeBridge()?.postNotification === 'function'
  )
}

/** 按需申请 Android 13 及以上的通知权限，合并同时到达的业务请求。 */
export async function requestPhoneNotificationPermission() {
  if (!phoneNotificationsSupported()) {
    throw new Error(
      '手机系统通知需要 Android App 和新版原生插件，请重新完整打包安装',
    )
  }

  if (permissionRequest) {
    return permissionRequest
  }

  const version = plus.android.importClass(
    'android.os.Build$VERSION',
  ) as unknown as { SDK_INT: number }

  if (
    Number(version.SDK_INT) < 33 ||
    Number(
      plus.android.invoke(
        plus.android.runtimeMainActivity(),
        'checkSelfPermission',
        notificationPermission,
      ),
    ) === 0
  ) {
    return
  }

  permissionRequest = new Promise<void>((resolve, reject) => {
    plus.android.requestPermissions(
      [notificationPermission],
      (result) => {
        if (result.granted.includes(notificationPermission)) {
          resolve()
        } else {
          reject(
            new Error(
              '未获得手机通知权限，请在系统通知设置中允许 CodeR 发送通知',
            ),
          )
        }
      },
      () => reject(new Error('无法申请手机通知权限，请检查系统通知设置')),
    )
  })

  try {
    await permissionRequest
  } finally {
    permissionRequest = undefined
  }
}

/** 校验通知内容与标识，错误时不触发权限弹窗。
 * @param notification 业务功能提供的标题、正文和可选稳定标识。
 */
function normalizeNotification(notification: PhoneNotification) {
  const title = notification.title.trim()
  const content = notification.content.trim()
  const id =
    notification.id?.trim() ||
    `coder-${Date.now()}-${Math.random().toString(36).slice(2)}`

  if (
    !title ||
    title.length > 100 ||
    !content ||
    content.length > 2000 ||
    id.length > 200
  ) {
    throw new Error(
      '通知标题须为 1～100 字，正文为 1～2000 字，标识不超过 200 字',
    )
  }

  return { id, title, content }
}

/** 校验原生返回值，插件缺失或系统拒绝时明确报错。
 * @param run 执行发布或撤销的原生调用。
 */
function runNativeNotification(run: () => string) {
  let result: { ok?: boolean; error?: string }

  try {
    const response = run()

    if (typeof response !== 'string') {
      throw new Error('通知原生接口未加载，请重新完整打包安装')
    }

    result = JSON.parse(response)
  } catch (cause) {
    if (cause instanceof SyntaxError) {
      throw new Error('通知原生接口返回无效结果，请重新完整打包安装')
    }

    const message =
      cause instanceof Error
        ? cause.message
        : String((cause as { errMsg?: string } | null)?.errMsg || cause)

    throw new Error('手机通知操作失败：' + message)
  }

  if (!result || result.ok !== true) {
    throw new Error(result?.error || '系统未确认手机通知操作成功')
  }
}

/** 向手机系统通知栏发布消息；相同 id 更新原通知，成功后返回可撤销的标识。
 * @param notification 指定功能完成时提供的消息内容。
 */
export async function notifyPhone(
  notification: PhoneNotification,
): Promise<string> {
  try {
    const payload = normalizeNotification(notification)

    await requestPhoneNotificationPermission()

    runNativeNotification(() =>
      androidNativeBridge()!.postNotification!(
        payload.id,
        payload.title,
        payload.content,
      ),
    )

    lastResult.value = {
      error: '',
      message: '已提交系统通知；若通知栏未显示，请检查系统及卓易通的通知管理。',
    }

    return payload.id
  } catch (cause) {
    lastResult.value = {
      error: cause instanceof Error ? cause.message : '手机系统通知发送失败',
      message: '',
    }

    throw cause
  }
}

/** 撤销指定通知，不因清理消息再次申请通知权限。
 * @param id 创建通知时返回或提供的业务标识。
 */
export function cancelPhoneNotification(id: string) {
  if (!id.trim() || id.length > 200) {
    throw new Error('请提供有效的手机通知标识')
  }

  if (!isAndroidApp() || !androidNativeBridge()?.cancelNotification) {
    throw new Error(
      '手机系统通知需要 Android App 和新版原生插件，请重新完整打包安装',
    )
  }

  runNativeNotification(() =>
    androidNativeBridge()!.cancelNotification!(id.trim()),
  )
}
