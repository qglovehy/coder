const missingPluginMessage =
  '录音原生插件未包含或加载失败，请取消快速打包，重新完整云打包并安装 APK'

/** 将原生桥的字符串或普通错误对象转成 JS Error，区分插件加载和设备错误。
 * @param cause UTS 桥或 Android 原生层抛出的错误。
 */
export function nativeRecordingError(cause: unknown): Error {
  const detail =
    typeof cause === 'string'
      ? cause
      : cause && typeof cause === 'object'
        ? String(
            (cause as { message?: unknown }).message ||
              (cause as { errMsg?: unknown }).errMsg ||
              '',
          )
        : ''

  if (
    !detail ||
    new RegExp('ClassNotFound|NoClassDefFound|NoSuchMethod|插件.*不存在|plugin.*not.*found|not.*find.*class|coderNative|coder-native', 'i').test(
      detail,
    )
  ) {
    return new Error(missingPluginMessage)
  }

  return new Error('原生录音调用失败：' + detail.slice(0, 300))
}
