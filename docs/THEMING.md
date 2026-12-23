# 主题准备

当前默认仍为暗色。设置弹窗提供明亮、深色、跟随系统三种模式，直接调用 `useTheme().setMode('dark' | 'light' | 'system')`，点击后立即生效并自动保存在本机，不依赖连接电脑或保存其他设置。系统主题变化不写入磁盘；旧配置及损坏字段回退到暗色。

## 颜色来源

- `apps/mobile/src/styles/theme-palette.json`：两套完整变量的唯一编辑入口，包括界面颜色、提示状态、附件、控件、图标滤镜及原生前景色。
- `apps/mobile/src/styles/theme.css`：生成的 CSS。根节点和页面默认暗色，`data-theme="light"` 与 `.theme-light` 应用浅色。页面内的弹窗、浮层和附件卡片继承相同变量；新增页面也要使用主题 class。
- `apps/mobile/src/styles/root.css`：字体、安全区等与主题无关的基础变量。
- `apps/mobile/src/theme.json`：生成的 uni-app 宿主主题。`pages.json` 使用 `@变量` 引用，三端 manifest 开启主题支持。

修改颜色后执行 `npm run theme:sync`，同步 CSS、原生主题及固定启动背景。`npm run check:theme` 已加入 lint，检查两套变量是否齐全、别名循环、未定义引用、界面硬编码颜色、生成文件与原生配置是否同步。不要直接修改生成文件。

颜色、背景、描边、阴影使用 `var(--...)`。`currentColor` 可用于跟随当前文字的进度条和绘制；透明值使用 `--transparent`。原生 slider 不能保证接受 CSS 变量，通过 `theme.value('--model-thumb')` 从同一调色板取实际值。

现有 `--neutral-*` 名称保留以控制迁移范围，浅色映射已覆盖这些变量。新增用途优先使用语义变量，例如 `--surface-panel`、`--text-error`，不要把变量名当作固定的 RGB 值。

## 图标与图片

普通工具图标仍共享 SVG/PNG 基础素材，由 `AppIcon` 的 `--icon-filter` 适配主题，选中、强调、反色按钮另有滤镜变量。电池边框使用独立滤镜，充电闪电按需求始终白色。头像文字使用固定白色语义变量，以保持品牌底色上的对比度。

静态 SVG/PNG 的基础颜色不是 CSS 变量；它们是可复用的素材，不随界面颜色硬编码检查扫描。真实附件、截图、应用标识和启动插图不进行主题反色。新增界面图标应沿用图标组件或显式接入滤镜，避免直接放入固定浅色图片。

## 状态与平台

`useTheme` 提供共享的实际主题、class、模式保存和原生值解析。`useThemeLifecycle` 在工作区页面初始化设备主题，挂载后同步宿主，返回前台重新读取，离开时释放监听；不创建轮询计时器。

- H5：通过 `matchMedia` 跟随系统，兼容旧 WebView 的监听方式；同步 HTML 根节点及浏览器 `theme-color`。
- 微信小程序：同步导航栏、页面上下背景，系统事件使用 uni-app 的监听及解绑 API。
- App：同步状态栏前景、背景及当前 WebView 背景。iOS 原生弹窗通过 `plus.nativeUI.setUIStyle` 适配模式，该接口在 Android 无效果；Android 原生系统选择器仍以系统主题为准。应用内容页的手动主题独立生效。

原生配置中的颜色无法引用 CSS 变量，固定暗色的启动屏幕和初始安全区颜色由同步脚本维护。加载后的内容页可切换主题；启动插图及原生冷启动过渡不是动态网页样式，仍需在重新打包的真机上检查浅色冷启动、状态栏、底部手势区、键盘与系统选择器。manifest 已移除强制固定系统主题的配置，相关能力需新包才能完整生效。

平台依据：[uni-app DarkMode](https://en.uniapp.dcloud.io/tutorial/darkmode.html)、[HTML5+ 原生界面主题](https://www.html5plus.org/doc/zh_cn/nativeui.html)。

## 验证范围

主题回归覆盖旧偏好、手动与系统优先级、持久化、别名解析、主要文字对比度、三端平台分支、现代与旧 WebView 监听解绑，以及实际 Vue 生命周期卸载后的观察释放。主要正文、百分比及提示文字的对比度至少为 4.5；浅色额度红绿使用较深颜色，避免在白底上不可辨认。

类型、lint、颜色校验和三端预处理检查不替代真机验证。本次不构建、不打包、不部署，尚未验证 App 安装包内的原生主题行为。
