# CodeR Windows 安装包

在 Windows 上准备支持目标 `amd64-unicode` 的 NSIS 工具链。工具目录需要有 `makensis.exe`、`COPYING`、`Include`、`Stubs` 和 `Plugins`。可以使用 `nsis-3.13.7507.353-negrutiu-amd64.exe`，下载后核对发布页的 SHA-256。[支持原生 x64 的 NSIS v3.13.7507.353](https://github.com/negrutiu/nsis/releases/tag/v3.13.7507.353)

将目录设为本机环境变量 `CODER_NSIS_HOME`，也可以放在项目的 `nsis-diy-package/NSIS`。双击 `build-coder.cmd`，或在项目根目录运行 `npm run pack:windows-installer`。产物为 NSIS x64 安装器，默认输出到桌面。终端会显示构建目录和日志路径。

`coder.json` 设置 AppID、名称、版本和发布者。`CodeR.Workbench` 用于定位已有安装及卸载登记，升级时应保持一致。

安装包支持选择目录、离线安装 Codex 和可选的 Deep Code、创建入口及卸载。Claude 和 Grok 从「设置 → 电脑 → CLI 工具」手动下载。覆盖安装会先关闭本安装拥有的服务。卸载默认保留账号、配置和聊天记录。

已有正式运行目录时可用其重新生成安装包：

```powershell
node scripts/pack-windows-installer.mjs --payload "已准备好的正式运行目录" --output "输出目录"
```

`scripts/windows-x64-installer.nsi` 定义安装向导，`scripts/windows-native-installer.ps1` 负责安装和卸载交接。

配置好 NSIS 后可运行相关测试。

```powershell
node --test scripts/tests/windows-installer.test.mjs scripts/tests/windows-x64-installer.test.mjs
```
