import { ref } from 'vue'
import { storeStorage } from '../store/storage'

export const applicationVisible = ref(true)
export const applicationLocked = ref(false)

/** 仅电脑浏览器使用电脑系统目录窗口，手机 App、平板和手机网页沿用远端目录浏览。 */
export function isDesktopBrowser() {
  // #ifdef H5
  if (typeof navigator !== 'undefined') {
    return (
      new RegExp('Windows NT|Macintosh').test(navigator.userAgent) &&
      !new RegExp('Mobile|Android|iPhone|iPad').test(navigator.userAgent) &&
      !(new RegExp('Macintosh').test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    )
  }

  // #endif
  return false
}

/** 判断当前工作区是否在 Windows、macOS 或 Linux 的电脑窗口中打开。 */
export function isDesktopWorkspace() {
  // #ifdef H5
  if (typeof navigator !== 'undefined') {
    return isDesktopBrowser() ||
      (new RegExp('X11|Linux').test(navigator.userAgent) &&
        !new RegExp('Android|Mobile').test(navigator.userAgent))
  }

  // #endif
  return false
}

/** 判断当前是否为 Android 原生 App，不在 H5 或其他平台访问原生对象。 */
export function isAndroidApp() {
  // #ifdef APP-PLUS
  return typeof plus !== 'undefined' && plus.os.name === 'Android'

  // #endif
  // #ifndef APP-PLUS
  return false
  // #endif
}

/** 读取本机跨端持久化配置。
 * @param key 配置名称。
 */
export function readSetting(key: string): string {
  return storeStorage.read(key)
}

/** 保存用户选择记住的本机配置。
 * @param key 配置名称。
 * @param value 配置文本。
 */
export function writeSetting(key: string, value: string) {
  storeStorage.write(key, value)
}

/** 判断页面是否在前台，非 H5 由页面生命周期控制计时器。 */
export function pageVisible() {
  // #ifdef H5
  return document.visibilityState === 'visible'

  // #endif
  // #ifndef H5
  return true
  // #endif
}

/** 合并高频视图更新，兼容没有 requestAnimationFrame 的平台。
 * @param callback 下一帧执行的视图更新。
 */
export function scheduleFrame(callback: () => void): number {
  // #ifdef H5
  return requestAnimationFrame(callback)

  // #endif
  // #ifndef H5
  return setTimeout(callback, 16) as unknown as number
  // #endif
}

/** 取消尚未执行的视图更新。
 * @param id 调度方法返回的帧标识。
 */
export function cancelFrame(id: number) {
  // #ifdef H5
  cancelAnimationFrame(id)

  // #endif
  // #ifndef H5
  clearTimeout(id)
  // #endif
}
