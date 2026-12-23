# mobile 桌面云打包快捷方式

桌面快捷方式为 **HBuilderX 打包 mobile（云端证书·无渠道）**，使用 HBuilderX 图标。双击后优先复用能够响应项目查询的 HBuilderX，未连接时再启动，导入 `apps/mobile`，再使用云端证书提交 Android 在线云打包。这也避免在 Windows 服务与桌面属于不同会话时，重复 `cli open` 出现 `client verify` 超时。成功后自动把 APK 下载到当前用户桌面，命名为 `CodeR-版本号-提交时间.apk`。窗口保留日志和保存位置；重复双击不会同时启动两个打包命令。

项目资源、AppID、版本、图标、原生模块和权限仍读取 `apps/mobile/src/manifest.json`。首次从公开源码自行发版时，请在自己的 DCloud 账号下创建应用，填写自己的 AppID 和 Android 包名，保证包名与本机打包配置一致，并配置自己的签名。打包前会按移动端锁文件准备 HBuilderX 项目本地依赖。

打包配置优先读取用户目录 `.coder/pack.android.local.json`（可用 `CODER_CONFIG_DIR` 更改私有目录），未迁移时兼容项目内的 `apps/mobile/pack.android.local.json`。首次初始化会从仓库的 `pack.android.example.json` 创建私有模板；已有项目内配置可通过 `npm run config:migrate` 迁移。

- `project`：`.`，由快捷方式解析为当前仓库的 `apps/mobile`，私有配置放在项目外也可使用。
- `platform`：`android`，生成 Android 安装包。
- `iscustom`：`false`，正式安装包。
- `safemode`：`false`，传统在线云打包。
- `android.packagename`：与当前 manifest 中的包名一致。
- `android.androidpacktype`：`"3"`，使用账号下的云端证书，无需本地证书密码。
- `android.channels`：`""`，不指定厂商渠道，生成普通安装包，对应渠道包“无”。

证书信息只写在本机私有配置中；兼容的 `apps/mobile/certificates/` 也已加入 Git 忽略。此快捷方式当前按云端证书配置，不读取或复制 HBuilderX 的账号密码。

新建快捷方式在每次运行时解析配置位置。旧快捷方式保存的项目内默认路径会自动跟随已迁移的私有配置，无需重建；通过 `-ConfigPath` 指定的其他自定义路径仍严格使用原文件，缺失时直接报错，不自动替换。

在仓库根目录创建快捷方式：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/install-mobile-pack-shortcut.ps1 -HBuilderXPath D:\HBuilderX
```

只验证配置，不编译、不提交打包：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/pack-mobile-cloud.ps1 -CheckOnly
```

双击前在 HBuilderX 登录原来的 DCloud 账号，并确认该 AppID 下已配置云端证书。快捷方式不会自动登录、创建证书或启用付费打包。云打包次数及排队情况以 HBuilderX 返回结果为准。

导入项目后，脚本先用只读的 `pack status` 确认 uni-app 打包插件已经就绪，冷启动最多等待 2 分钟。项目导入成功不代表插件已经激活；插件尚未注册时出现的“命令不存在或缺少参数”会短暂等待后重新查询。其他命令错误立即终止。

临时打包配置只在命令执行期间放入 `apps/mobile/unpackage/cloud-pack`，完成或出错后清理。CLI 输出命令、参数、配置文件或项目错误时，即使退出码为 0，也会停止，不会进入 APK 等待。脚本通过 `pack status` 查询本轮 Android 任务，排除开始时间之前的旧记录；等待下载地址最多 20 分钟，单次查询最多 30 秒。超时或失败会明确报错，云端任务不会被自动取消。

下载先写入临时文件，验证 ZIP 内包含 `AndroidManifest.xml` 后再保存为 APK；下载失败清理临时文件，已有同名安装包不覆盖。APK 默认直接放在桌面，执行脚本时可用 `-OutputDirectory` 指定已有目录。只有出现“APK 已保存”才表示下载完成。

依据：[HBuilderX 官方 CLI 云打包文档](https://hx.dcloud.net.cn/cli/pack)（包括配置文件格式、云端证书类型及状态查询）。APK 文件结构校验通过后，仍需在真机上验证安装和运行。

## 华为自由多窗与卓易通

当前项目使用经典 uni-app 的 Android APK，通过卓易通运行。`apps/mobile/AndroidManifest.xml` 已在 application、启动入口 `io.dcloud.PandoraEntry` 和页面 `io.dcloud.PandoraEntryActivity` 显式声明 `android:resizeableActivity="true"`；合并规则仅替换这一属性，避免基础清单中的窗口限制覆盖它。布局继续使用实时 `windowWidth`、`windowHeight` 和 `uni.onWindowResize`，不以物理屏幕尺寸固定页面。

Android 的允许调整窗口声明只控制 APK 自身，不能保证卓易通将其映射为鸿蒙自由窗口。截至 2026-10-05，查阅卓易通官网及其常见问题，未找到对 Mate XTs / HarmonyOS 7 自由多窗兼容性的明确承诺。华为的 Mate XTs 自由多窗说明目前标注 HarmonyOS 6.0 / 6.1，且注明部分应用不支持；不能据此确认截图中的 HarmonyOS 7 与当前卓易通版本兼容。

通过 HBuilderX 手动重新打包：

1. 单独导入 `apps/mobile` 为顶层项目。首次使用或依赖有变化时，在仓库根目录执行 `npm run setup:hbuilder`；原生清单位于该项目根目录，不是 `src` 目录。
2. 选中 `mobile`，打开“发行 → 原生 App → 云打包”，选择 **Android 正式 APK**，沿用原来的 AppID、包名 `com.coder.app` 和签名证书，渠道包为“无”。可递增 `src/manifest.json` 中的应用版本名称和版本号，方便确认安装的是新包。
3. 取消“快速打包”，提交完整云打包。此次变更是原生清单，WGT 热更新和旧标准调试基座不能更新该配置；需要调试时重新制作自定义基座。该流程仍生成 Android APK，交给卓易通安装。
4. 使用新 APK 覆盖安装，避免卸载造成会话草稿及私有附件文件丢失。将手机三屏展开，启用控制中心的“自由多窗”，重新打开 CodeR，检查是否出现系统窗口标题栏、能否拖动边角，以及缩小后输入框和软键盘是否正常。

若仍然全屏，先从屏幕顶部调出标题栏，检查是否只是窗口处于最大化；再用同一卓易通内另一个应用作对照。若对照应用也无法进入自由多窗，应继续检查卓易通版本和容器支持；若只有 CodeR 不支持，需要检查新 APK 合并后的 AndroidManifest，不能仅凭源码声明判定已经生效。可用 Android SDK 的 `apkanalyzer manifest print 新安装包.apk` 检查两个入口 Activity 的 `resizeableActivity` 值，再进行真机验证。

当前不直接切换为 HarmonyOS 原生包。华为原生多窗使用 UIAbility 的 `module.json5` / `supportWindowMode` 声明；它不能写入 Android APK 来控制卓易通。项目现有录音、分享、通知等 Android 原生桥还需进行 HarmonyOS 适配，才能评估原生鸿蒙打包。

依据：[Android Activity 多窗口声明](https://developer.android.com/guide/topics/manifest/activity-element#resizeableActivity)、[DCloud 自定义 Android 清单](https://uniapp.dcloud.io/tutorial/app-nativeresource-android.html)、[华为 Mate XTs 自由多窗说明](https://consumer.huawei.com/cn/support/content/zh-cn16075417/)、[华为原生多窗声明](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides-V5/multi-window-support-V5)、[卓易通常见问题](https://www.droitong.com/CommonQues.html)。本节记录配置与操作方式，未替代云打包清单合并检查或真机兼容性验证。
