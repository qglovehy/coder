export interface AndroidNativeBridge {
  startRecording: () => string
  readRecording: () => string
  stopRecording: () => string
  pendingShares: () => string
  acknowledgeShare: (id: string) => void
  postNotification?: (id: string, title: string, content: string) => string
  cancelNotification?: (id: string) => string
  checkDeviceCredential?: () => string
  startDeviceCredential?: () => string
  readDeviceCredential?: (id: string) => string
  cancelDeviceCredential?: (id: string) => void
}

let bridge: AndroidNativeBridge | undefined

/** 在 App 入口注册 UTS 原生接口，业务与原生插件导入分离。
 * @param value 当前安装包提供的 Android 原生实现。
 */
export function installAndroidNativeBridge(
  value: AndroidNativeBridge | undefined,
) {
  bridge = value
}

/** 获取 App 注册的原生接口；H5 和业务测试无需加载 UTS。 */
export function androidNativeBridge() {
  return bridge
}
