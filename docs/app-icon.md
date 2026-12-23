# 移动应用图标

CodeR 图标使用内置 `image_gen` 工具生成，蓝色云端终端符号体现 Codex，手机和连接线体现远程访问。

当前采纳版本为白色背景，蓝色外部阴影收缩为贴合图案的细描边，手机位于云朵左下侧，通过一条连续的青蓝色弧形线连接至云朵下沿接口。云朵与白色终端符号保留原有方向。`apps/mobile/unpackage/res/icons` 内全部 17 张 PNG 已按原尺寸同步，并同步 1024 主图与 `static/app-icons/icon-48.png`，共 19 张。该导出目录属于本地打包资源；再次在 HBuilderX 生成图标时应选择更新后的 `static/icon.png`。

- 1024 × 1024 主图：`apps/mobile/static/icon.png`。
- Android、iPhone、iPad 和 App Store 图标保留用户在 HBuilderX 中配置的 `app-plus.distribute.icons` 路径。
- 原有低密度 Android 配置引用 `static/app-icons/icon-48.png`，保留对应文件。
- 1024 主图使用 RGB PNG，无透明通道，外边缘保持直角。
- HBuilderX 的“安卓/iOS图标配置”由用户维护；若要在界面重新生成，选择上述 1024 主图作为来源。
- 图标随原生安装包生效，需要重新进行 App 云打包并安装；仅更新 WGT 不会更换桌面图标。

配置字段及尺寸依据：[DCloud App 图标文档](https://uniapp.dcloud.net.cn/tutorial/app-icons.html)。

## 浏览器页签图标

网页使用独立的 `apps/mobile/static/favicon-48.png`，不再引用手机应用的 `static/app-icons/icon-48.png`。页签图案的手机位于云朵右下侧，连接线从云朵下方连向手机，终端符号保持原方向。

执行 `node scripts/export-favicon.mjs` 可从已有的右侧手机图案 `scripts/assets/coder-desktop.png` 重新导出 48 × 48 PNG。原生应用图标仍使用左侧手机版本。

## 深色启动界面

启动资源位于 `apps/mobile/src/launch`，原生打包配置位于 `app-plus.distribute.splashscreen`。HBuilderX 导入的是 `apps/mobile`，原生资源路径相对此项目根目录解析，启动资源使用 `src/launch/…` 路径：

- Android：`splash-480x762.9.png`、`splash-720x1242.9.png`、`splash-1080x1882.9.png`。NinePatch 可显示区域使用不透明黑底 `#111111`，只在左右、上下黑色留白设置对称伸缩区域，中间云朵、连接线和手机保持比例并居中；不再将整张图拉伸铺满窗口。外围一像素标记边框保持透明，仅包含 NinePatch 所需黑色标记，不进入实际显示区域。
- Android 12 最先出现的系统启动屏受系统约束，使用深色背景和居中图标；三个系统图标尺寸也统一使用不透明黑底 `#111111`，与原生窗口背景一致。
- iOS：`coder-launch.zip` 包含单个 `LaunchScreen.storyboard` 和 1x、2x、3x 黑底 PNG（418、836、1254 像素），直接放在 ZIP 根目录。使用 `scaleAspectFit` 和居中约束，图案区域默认为 256 点正方形，窄窗口按剩余空间缩小，保持比例且不裁剪图案。图片和 Storyboard 窗口统一使用不透明 `#111111` 背景。
- 原生启动背景、状态栏和安全区域沿用 `styles/root.css` 的 `--surface-canvas`。原生配置及 Storyboard 不支持 CSS 变量，因此使用对应颜色值；以后修改该变量时也要同步原生配置和启动资源。
- 沿用首页渲染完成后自动关闭启动屏的策略。工作区继续使用已有 `useFoldLayout` 窗口监听，不增加额外启动页或等待时间。

所有尺寸从透明图案 `splash-mark.png` 导出，旧的 `splash-source.png` 保留作为编辑参考。导出脚本先填充不透明 `#111111` 画布，再按原比例绘制透明图案，使图案四周及连接线内部的空白与窗口背景完全一致，避免非均匀黑底原图形成可见方块，也避免资源空白处透出白色底层。执行 `node scripts/export-splash.mjs` 可重新导出 PNG；更新 iOS 图片或 Storyboard 后，须同步重建 `coder-launch.zip`，保持四个文件位于 ZIP 根目录。此次调整未构建或安装 App，启动效果仍需新原生包冷启动验证。

依据：[DCloud 启动界面文档](https://uniapp.dcloud.net.cn/tutorial/app-splashscreen.html)。原生启动行为和折叠切换需重新云打包后在真机确认。

### 黑底启动图提示词

此前使用内置 `image_gen` 编辑 `splash-mark.png`，关闭 `transparent_background`，得到的图像带有轻微底色色偏。现由导出脚本填充精确纯色背景。历史提示词如下。

```text
Use case: precise-object-edit. Asset type: CodeR native app splash image. Edit target: the provided transparent square launch logo. Change ONLY the transparent background to a perfectly flat, opaque near-black #111111 background across the entire square, including all corners, margins and the empty area between the cable, phone and cloud. Preserve the blue/cyan cloud, white right-facing >_ glyph, connecting curved cable and phone exactly as supplied: same shape, lighting, position, scale, normal proportions, direction and antialiased edges. Do not redesign, move, enlarge, shrink, mirror or stretch any part. No gradients, no background glow, no shadow added to the background, no extra text or objects. Keep the same square composition and safe margins. Output an opaque PNG, with no transparent pixels.
```

### 此前透明启动图提示词

使用内置 `image_gen` 编辑 `splash-source.png`，开启 `transparent_background`，产物为 `apps/mobile/src/launch/splash-mark.png`。此次提示词如下：

```text
Use case: background-extraction. Edit target: the provided CodeR launch-screen image. Remove only the entire opaque dark gray/black background to actual transparent alpha. Keep only the central glossy blue/cyan cloud, white right-facing >_ terminal glyph, cyan connected curved cable and smartphone at lower right. Preserve their exact shapes, positions relative to each other, original normal aspect ratio, glossy lighting, vivid colors and antialiased edges; do not redesign, mirror, elongate or flatten the artwork. No solid background, no checkerboard painted into the image, no drop shadow outside the existing close cyan edge glow, no new elements, no text. Output a square transparent PNG with the complete logo group centered and occupying about 75 percent of the canvas width, with clear transparent safe margins on all sides. This asset is for an aspect-fit centered native splash logo; the screenshot is stretched but the edit target has the correct original proportions.
```

## 页面安全区域

工作区统一预留上下左右安全区：H5 使用 CSS `env()`，App 使用实时窗口信息中的安全区，并扣除原生窗口已经避让的距离。顶部同时保护项目侧栏和会话标题；底部同时保护使用额度、输入区及页脚。收拢抽屉和弹窗共用安全区变量。

App 使用 `adjustResize`，键盘弹出后使用压缩后的窗口高度，避免重复扣减键盘高度。iOS 底部原生安全区占位关闭，由工作区统一处理；原生背景和状态栏文字使用深色主题配置。相关原生配置变更需要重新云打包安装。

## 最终生成提示词

本次手机左侧编辑使用内置 `image_gen`，以原 1024 主图为编辑目标。生成后按每个目标文件原有宽高进行高质量缩放，输出不透明 RGB PNG。最终提示词如下：

```text
Use case: precise-object-edit. Edit target: the provided square CodeR app icon. Keep the same glossy blue/cyan cloud silhouette, white terminal >_ glyph correctly facing right, thin cyan outline, lighting, smooth antialiased edges, solid white background and overall square framing. Change only the connected smartphone and cable: move the upright dark blue smartphone from the LOWER RIGHT to the LOWER LEFT of the cloud, with its same visual size and glossy cyan outline. The phone should occupy approximately x=12%-30%, y=54%-85% of the square and face forward. Remove the original phone and its cable from the right side completely and restore the cloud edge there. Reconnect the phone naturally to the cloud: one clean cyan-blue curved cable goes from the phone's right edge to a small bright round port on the cloud's lower edge near x=58%, y=63%, swooping down gently in the white space below the cloud. The cable must attach continuously to both endpoints, without gaps, tangles, crossings or disconnected stubs. Preserve the cloud and terminal glyph orientation; DO NOT mirror the whole image. Blue glow confined closely to outlines, no large diffuse shadow. Crisp polished same icon style, no new text or extra elements. Output a square 1024x1024 icon.
```

此前白底细描边编辑的提示词保留如下：

```text
Use case: precise-object-edit. Edit target: this exact CodeR mobile app launcher icon. Preserve the blue cloud, its white >_ terminal glyph, cyan curved link and small smartphone, exact shapes, proportions, center placement and scale. Change only the background and external glow: replace the entire large blue background gradient/halo/shadow with clean pure opaque white #FFFFFF, including the space surrounding the cloud, link and phone and all margins and corners. Reduce any BLUE OUTSIDE glow to only a thin crisp blue/cyan outline hugging the cloud, phone and link contours, about 2-4 pixels at 1024 resolution. No spreading glow, no background tint, no ambient blue shadow. The blue cloud fill remains blue and dimensional with the existing internal highlights. Keep the phone interior and white glyph unchanged. No text, no new objects, no border around the square canvas, no rounded canvas corners. Square 1024x1024 opaque app artwork.
```

原始深色图标生成提示词保留如下，启动页仍沿用原有深色资源：

```text
Create one premium mobile app launcher icon for CodeR, a mobile companion that remotely controls Codex running on a computer. Square 1024x1024 opaque full-bleed artwork, no mockup, no layout sheet. Logo-brand design, extremely legible at small sizes. Dominant recognizable Codex visual: a softly sculpted vivid blue cloud containing a bold clean white terminal glyph >_ in its center. Add a small elegantly integrated smartphone outline at the lower right, connected to the cloud by a simple cyan curved link and one subtle connection node, making remote access immediately apparent. Dark graphite background with a very subtle deep navy gradient, electric blue and cyan highlights, restrained polished dimensional lighting. Strong simple silhouette, balanced centered composition, generous safe padding all around for launcher masking, beautiful precise edges. No outer rounded-square border or pre-cut rounded corners. No words, no tiny details, no extra symbols, no watermark. The cloud terminal remains the main focus; the phone is a secondary remote-control cue.
```

启动图基于上述图标使用内置 `image_gen` 编辑，最终提示词：

```text
Create a launch-screen artwork derivative of this CodeR icon. Preserve precisely the distinctive blue cloud, white >_ terminal symbol, cyan link, and small phone, with the same style and shapes. Change only background and scale/composition: uniformly scale the entire existing logo group down to occupy roughly the central 36 percent of this square canvas, centered in both axes, surrounded by very generous empty padding. Replace the navy gradient background with a perfectly flat uniform opaque dark gray #111111 across the entire canvas and margins. Keep gentle light only on the logo itself, no ambient gradient and no halo spreading into the margins. No text, no border, no outer icon tile, no rounded background. This is a native splash-screen image, suitable for stretching only its flat outer margins on folding phones; never stretch the logo.
```
