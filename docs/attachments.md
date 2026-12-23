# 图片与文件附件

Android APK 与 H5 输入框点击左下角「+」添加图片或文件。图片显示缩略图，点击可放大；普通文件显示名称和大小。发送前点击卡片右上角「×」移除，上传中移除会取消本次发送。H5 也支持粘贴图片和拖放文件。允许只发送附件。

## 电脑网页拖入微信图片

H5 在拖放事件中同步捕获 `files`、`items.getAsFile()`，兼容只提供文件条目的微信拖放。读取实际文件头识别 PNG、JPEG、GIF、WebP，为缺少 MIME 或使用 `.dat` 后缀的可读图片补齐类型和扩展名；普通文档保留原信息。也可从 HTML 图片、`DownloadURL`、`text/uri-list` 中提取图片地址，去重后读取为附件。

读取期间显示状态并阻止发送，成功后沿用原有预览和上传流程；切换会话或卸载输入框后，未完成读取不会加入新会话。链接读取有 15 秒超时，数量与大小沿用附件限制。微信若只传 `file://` 或本地路径，浏览器无法直接读取，此时仅记录日志，不弹出提示，也不添加附件；远程地址跨域或其他读取失败仍通过现有 warning toast 提示，3 秒后自动消失，不在输入框中常驻或占用草稿空间。

相关自动测试覆盖文件条目、文件签名、地址去重、读取失败和大小限制；实际微信版本的拖放格式仍需电脑浏览器验证。浏览器接口依据：[MDN DataTransferItem.getAsFile](https://developer.mozilla.org/en-US/docs/Web/API/DataTransferItem/getAsFile)、[MDN DataTransfer.getData](https://developer.mozilla.org/en-US/docs/Web/API/DataTransfer/getData)。

## 更新与测试

1. 重启运行新代码的电脑 agent。
2. HBuilderX 重新云打包并安装 APK。manifest 已启用 Camera、Gallery 模块；现有应用图标保持原配置。
3. 使用原来的中转地址和电脑连接口令连接，发送一张图片和一个文件，确认回复与历史卡片。

宝塔中转服务无需更新，仍只转发 WebSocket 数据，不保存附件。新客户端连接旧电脑 agent 会提示升级，避免静默丢失附件。

## 数据链路

手机选择文件 → 顺序分块上传 → 现有中转转发 → 电脑 agent 校验并落盘 → Codex `turn/start`。

图片以 `localImage` 输入交给 Codex；普通文件通过任务文本中的附件元数据提供电脑本地路径，供 Codex 读取。解析 PDF、表格等文件的能力取决于电脑环境及 Codex 使用的工具，不是把任意二进制文件直接当成文字输入。

电脑附件保存在当前运行用户的 `~/.codex/remote-attachments/<随机标识>/`。已提交附件保留以支持历史回看，不进入项目或 Git。未提交附件在取消、连接关闭、代理正常退出或闲置 30 分钟后删除。历史图片在点击时按块读取，普通文件展示名称与大小。任务提交失败时手机保留原草稿，重试不会自动重发任务。

## 限制与平台

- 最多 8 个附件，单个 20 MB，总计 50 MB；空文件不接收。
- 图片视觉输入支持 PNG、JPEG、WebP、GIF；其他类型作为普通文件。
- 单块最多 64 KB，保持现有 256 KB 请求上限。
- Android 图片与普通文件都先复制到应用私有临时目录，再读取上传，兼容 `content://`、`file://` 和相册临时路径。取消或发送后释放副本，不删除用户原文件。内容提供者不支持查询名称和类型时，仍尝试读取授权文件流。
- iOS 当前支持图片选择，普通文件需要另接原生文件选择插件。小程序不在本次附件链路支持范围内。

验证包含真实本地 WebSocket 中转、分块字节完整性、权限隔离、取消与断线清理、Codex 输入映射、历史附件恢复，以及 H5 窄屏预览／移除／发送。Codex RPC 使用测试替身，Android 系统选择器仍需安装新 APK 后真机验证。

## 鸿蒙卓易通中的 Android APK

卓易通运行的 APK 使用 Android 附件逻辑。文件内容读取同时兼容 Data URL 与纯 Base64，检查实际字节数，失败显示读取阶段和原生错误码；15 秒未完成会结束读取。图片和普通文件共享此逻辑。

这次调整只涉及移动端，重新打包安装 APK 后，分别测试图库图片、拍照图片与普通文档。服务器和电脑代理不需要为这次读取兼容修改配置。若仍失败，保留界面上的完整错误码；实际卓易通环境仍需要手机验证。

## 接收系统分享

`apps/mobile/AndroidManifest.xml` 将 Android `SEND` 和 `SEND_MULTIPLE` 注册到独立 `com.coder.nativebridge.ShareReceiverActivity`，而不是 DCloud 主 Activity。实现位于 `src/uni_modules/coder-native/utssdk/app-android`。原始 `EXTRA_STREAM`、多文件列表、ClipData 和 data URI 在接收 Activity 直接读取，持有临时 URI 授权时通过 ContentResolver 在工作线程复制到 `filesDir/codex-share-cache`。

复制完成的文件、文字及明确的读取错误用 UUID 批次写入私有 SharedPreferences 队列，随后唤起已有 App。App 冷启动、`onShow`、`newintent` 以及前台每秒检查都会读取该队列，后台停止检查；接收不再依赖 DCloud 转交原始 Intent、序列化 Parcelable 或前台分享必定触发 `onShow`。成功交给业务后才确认队列批次，同一批次确认重试不重复回填，不同分享即使是同一文件也会分别处理。

未连接电脑时文件保留在业务待接收队列，等连接、项目加载和会话恢复完成后加入输入框附件区。用户点击发送后才上传；不覆盖已有草稿，数量和大小沿用单个 20 MB、最多 8 个、总计 50 MB 的限制。删除附件会释放私有缓存。只读取系统分享提供的 `content://` 或 `file://`，不下载远程 URL。旧主 Intent 读取代码仅作为原生桥未注册时的兼容路径，正式安装包使用独立原生队列。

本次新增 Java 类并更换分享接收 Activity，需 HBuilderX 完整云打包 0.1.1（101）并重新安装 APK。普通热更新和普通基座不能包含 Java 接收器。Java 已使用 Android API 23 SDK 校验语法和 API 类型；前端回归覆盖原生批次交接、确认去重及旧 Intent 兼容读取。尚未构建 APK，UTS 封装及实际打包集成、卓易通 URI 转交需真机验证。

参考：[DCloud UTS 原生混编](https://uniapp.dcloud.net.cn/plugin/uts-plugin-hybrid.html)、[Android 接收系统分享](https://developer.android.com/training/sharing/receive)。华为原生分享能否转交到卓易通取决于其 Android 兼容层；当前接收入口针对卓易通已经显示 CodeR 的情形。
