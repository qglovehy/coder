# Android 附件权限

首次安装后增加独立的文件访问说明，设置内也可查看说明和打开安装包权限设置。这个说明不会把授权状态标记为成功。鸿蒙 / 卓易通的文件权限由宿主管理，不能通过 Android APK 强制弹出宿主授权框；可打开卓易通 → 我的 → 文件互传 → 去授权，再导入需要使用的文件。安装包权限设置入口仍是 Android 侧设置，不能保证代替鸿蒙宿主权限管理。

安装或升级后首次进入 App，以及点击添加图片、添加文件时，检查并申请附件相关权限。初始化标记升级为 v2，旧版只申请过图片权限的安装也会补申请一次；已获得相应权限时不再弹窗。

- Android 12 及以前申请 `READ_EXTERNAL_STORAGE` 和 `WRITE_EXTERNAL_STORAGE`。后者同时用于兼容存储读写授权映射；普通 Android 11 起该写权限不再提供额外访问能力，因此不以它被拒绝阻止读取文件。`WRITE_EXTERNAL_STORAGE` 由 HBuilderX 自动声明，不在 `manifest.json` 的权限列表中重复添加；否则云端生成的 `includePermissions/AndroidManifest.xml` 会因重复声明而合并失败。
- Android 13 起声明并申请 `READ_MEDIA_AUDIO`，图片仍使用 `READ_MEDIA_IMAGES`；Android 14 起保留部分照片授权的识别。
- 普通文档通过系统 `ACTION_OPEN_DOCUMENT` 选择，读取用户选中的 URI 并复制到应用私有缓存。普通 Android 的文档授权不依赖全相册或音频授权，拒绝它们不会阻止合法的文档读取。
- 系统返回永久拒绝时，提供“去设置”入口。打开应用设置后结束本次选择，授权并回到 App 后重新添加；不在后台自动打开第二个选择页。

HarmonyOS / 卓易通的宿主权限属于额外一层。实际系统弹窗名称、是否能够读取系统文件，需要在用户设备验证；不把 Android 权限检查通过当作宿主已授权。HarmonyOS 6 及以上可在“设置 → 应用和元服务”管理权限；较旧版本在卓易通“我的 → 应用管理”管理，访问系统文件可能需要“文件互传”先导入。

权限声明变更需要完整云打包并安装新版 APK，前端热更新不能新增原生权限。

参考：[Android 13 媒体权限](https://developer.android.com/about/versions/13/behavior-changes-13#granular-media-permissions)、[Android 系统文档选择](https://developer.android.com/training/data-storage/shared/documents-files)、[卓易通官方常见问题](https://www.droitong.com/CommonQues.html)。
