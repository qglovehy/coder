/** 判断当前网页是否可进入卸载页。
 * @param serverMode 当前连接是否为无桌面服务器。
 */
export function canOpenUninstaller(serverMode = false) {
  // #ifdef H5
  if (typeof window !== 'undefined') {
    return (
      serverMode ||
      new RegExp('^(localhost|127(?:\\.\\d{1,3}){3}|\\[?::1\\]?)$').test(
        window.location.hostname,
      )
    )
  }

  // #endif
  return false
}

/** 在当前网页进入已准备好的本机卸载器，不接受外站或任意本机路径。
 * @param value 电脑代理返回的一次性卸载入口。
 * @param target 由本次点击预先打开的独立标签页；缺省时沿用当前页。
 */
export function navigateToUninstaller(value: unknown, target?: Window) {
  if (typeof window === 'undefined' || typeof value !== 'string') {
    throw new Error('请在电脑本机网页中打开卸载页面')
  }
  const serverPath = new RegExp('^\\/__coder\\/uninstall\\/#([a-f0-9]{64})$').test(value)
  const url = new URL(value, window.location.href)

  if (serverPath) {
    const destination = target || window

    destination.location.replace(url.href)

    return
  }

  if (
    !canOpenUninstaller() ||
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    !new RegExp('^#[a-f0-9]{64}$').test(url.hash)
  ) {
    throw new Error('卸载页面地址无效，请更新电脑代理后重试')
  }

  // #ifdef H5
  const destination = target || window

  destination.location.replace(url.href)
  // #endif
}

/** 在点击时预先打开卸载标签页，弹窗被拦截时沿用当前页。
 * @param serverMode 当前连接是否为无桌面服务器。
 */
export function prepareUninstallerNavigation(serverMode = false) {
  if (!canOpenUninstaller(serverMode)) {
    throw new Error('请在电脑本机网页中打开卸载页面')
  }
  let target: Window | null = null

  // #ifdef H5
  if (!window.navigator?.userAgent.includes('CodeRDesktop/')) {
    target = window.open('about:blank', '_blank')
  }

  if (target) {
    target.opener = null
  }
  // #endif

  return {
    navigate: (url: string) => {
      if (target?.closed) {
        throw new Error('卸载页面已关闭，请重试')
      }

      navigateToUninstaller(url, target || undefined)
    },
    close: () => target?.close(),
  }
}
