import { themeValue, type ThemeMode, type ThemeName } from './theme'

/** 获取设备主题；不支持或读取失败时由调用方继续使用已有主题。 */
export function readSystemTheme(): unknown {
  // #ifdef H5
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
  ) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'
  }

  // #endif
  // #ifndef H5
  try {
    return uni.getSystemInfoSync().theme
  } catch {
    return undefined
  }
  // #endif
}

/** 监听系统主题并提供精确解绑，旧 WebView 使用兼容监听方法。
 * @param update 将有效系统主题交给状态层。
 */
export function observeSystemTheme(update: (value: unknown) => void) {
  // #ifdef H5
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
  ) {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const listener = (event: MediaQueryListEvent) =>
      update(event.matches ? 'dark' : 'light')

    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', listener)

      return () => query.removeEventListener('change', listener)
    }

    query.addListener(listener)

    return () => query.removeListener(listener)
  }

  // #endif
  // #ifndef H5
  if (
    typeof uni.onThemeChange === 'function' &&
    typeof uni.offThemeChange === 'function'
  ) {
    const listener = (event: UniNamespace.OnThemeChangeCallbackResult) =>
      update(event.theme)

    uni.onThemeChange(listener)

    return () => uni.offThemeChange(listener)
  }

  // #endif
  return () => undefined
}

/** 同步页面之外的宿主颜色；原生窗口仅在页面已挂载后更新。
 * @param name 当前生效的暗色或浅色主题。
 * @param mode 用户选择的模式，供原生对话框决定是否跟随系统。
 */
export function applyPlatformTheme(name: ThemeName, mode: ThemeMode) {
  const backgroundColor = themeValue(name, '--surface-canvas')
  const frontColor = themeValue(name, '--native-front-color')

  // #ifdef H5
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = name
    const meta = document.querySelector('meta[name="theme-color"]')

    meta?.setAttribute('content', backgroundColor)

    try {
      // 启动器使用随机端口；同主机 Cookie 仅共享主题模式，不共享账号或连接配置。
      document.cookie =
        'coder-theme=' + mode + '; Path=/; Max-Age=31536000; SameSite=Strict'
    } catch {
      // 禁用 Cookie 时仍保留工作台本身的主题和偏好存储。
    }
  }

  // #endif
  // #ifdef MP-WEIXIN
  uni.setNavigationBarColor({ frontColor, backgroundColor })

  uni.setBackgroundColor({
    backgroundColor,
    backgroundColorTop: backgroundColor,
    backgroundColorBottom: backgroundColor,
  })

  // #endif
  // #ifdef APP-PLUS
  if (typeof plus !== 'undefined') {
    plus.navigator.setStatusBarStyle(name === 'dark' ? 'light' : 'dark')

    plus.navigator.setStatusBarBackground(backgroundColor)

    plus.webview.currentWebview()?.setStyle({
      background: backgroundColor,
      backgroundColorBottom: backgroundColor,
      statusbar: { background: backgroundColor },
    })

    plus.nativeUI.setUIStyle(mode === 'system' ? 'auto' : name)
  }

  // #endif
  // 预处理后部分平台不需要前景色或原生模式参数。
  void frontColor

  void mode
}
