void (() => {
  const system = window.matchMedia('(prefers-color-scheme: dark)')

  /** 同步工作台保存的模式；只有系统模式才响应操作系统明暗变化。 */
  function synchronizeTheme() {
    let mode = 'dark'

    try {
      mode =
        new RegExp('(?:^|;\\s*)coder-theme=(dark|light|system)(?:;|$)').exec(
          document.cookie,
        )?.[1] || 'dark'
    } catch {
      // 浏览器限制 Cookie 时沿用工作台的默认暗色。
    }

    document.documentElement.dataset.theme =
      mode === 'system' ? (system.matches ? 'dark' : 'light') : mode
  }

  synchronizeTheme()

  if (typeof system.addEventListener === 'function') {
    system.addEventListener('change', synchronizeTheme)
  } else {
    system.addListener(synchronizeTheme)
  }

  // 安装页与工作台可以同时打开，跨端口的主题变化也及时反映到当前页。
  setInterval(synchronizeTheme, 1000)
})()
