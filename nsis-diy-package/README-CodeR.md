# CodeR Windows 安装包

双击 `build-coder.cmd`，或在项目根目录运行 `npm run pack:windows-installer`。脚本会校验并解压项目内置的 NSIS。产物为 Windows x64 安装 EXE，默认输出到桌面。终端会显示构建目录和日志路径。

如需使用自己的 NSIS，可设置 `CODER_NSIS_HOME`，或将完整工具放到 `nsis-diy-package/NSIS`。工具需支持 `amd64-unicode`。项目内的 `nsis-3.13.7507.353-amd64.zip` 收录上游 `nsis-3.13.7507.353-negrutiu-amd64.exe` 中打包所需的文件和 `COPYING`。原始 EXE 的 SHA-256 为 `22da08f172a757c7e3bce05273250d535876487da2d96c4bb0767672a003fd75`。[上游发布及源码](https://github.com/negrutiu/nsis/releases/tag/v3.13.7507.353)

`coder.json` 设置 AppID、名称、版本和发布者。`CodeR.Workbench` 用于定位已有安装及卸载登记，升级时应保持一致。

安装包支持选择目录、离线安装 Codex 和可选的 Deep Code、创建入口及卸载。Claude 和 Grok 从「设置 → 电脑 → CLI 工具」手动下载。覆盖安装会先关闭本安装拥有的服务。卸载默认保留账号、配置和聊天记录。

已有正式运行目录时可用其重新生成安装包：

```powershell
node scripts/pack-windows-installer.mjs --payload "已准备好的正式运行目录" --output "输出目录"
```

`scripts/windows-x64-installer.nsi` 定义安装向导，`scripts/windows-native-installer.ps1` 负责安装和卸载交接。

在 Windows 上可运行相关测试。

```powershell
node --test scripts/tests/windows-installer.test.mjs scripts/tests/windows-x64-installer.test.mjs
```
