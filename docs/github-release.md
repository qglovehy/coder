# GitHub 发布检查表

## 首次公开源码

1. 从准备公开的提交下载源码 ZIP，解压到新目录。在 GitHub 新建空仓库，把解压后的文件放在仓库根目录。通过 Git 提交源码。若从 Windows 解压后创建仓库，先用 `git add .` 暂存，再运行下面的命令记录启动脚本的执行权限。
2. 检查目录中的配置和截图，清除连接口令、API Key、内部地址、公网入口、证书、真实日志、账号和客户资料。保留示例配置、`LICENSE`、`NOTICE` 和第三方许可说明。确认你有权公开代码、素材与截图。
3. 用 Node.js 24 和 npm 在干净目录执行 `npm ci`，再按 README 启动代理和网页，完成一次本机连接。
4. 在 GitHub 启用私密漏洞报告与推送保护。在默认分支先跑通 CI，再把已通过的检查设为合并条件。用 Issues 跟进普通问题，通过 Security 页面收取私密报告。

```sh
git add --chmod=+x -- Start-CodeR.sh Start-CodeR.command Uninstall-CodeR.command Pack-CodeR-Release.command Pack-CodeR-Release-Standalone.command
```

## 发布安装包

1. 从同一个已测试的提交打标签，记录 Node.js、打包工具、CLI 和随包资源的具体版本。发布前检查实际包里的第三方许可、版权说明和所需的源码获取方式。
2. 用各平台的干净环境验证安装、首次启动和卸载。确认签名状态，发布说明列出支持的平台、架构、已知限制和对应文件的 SHA-256。Android 云打包使用发布者自己的 AppID、包名、DCloud 账号和签名。
3. 将通过验收的文件作为 GitHub Release 附件上传。源码 ZIP 可用于开发，独立安装包供日常安装使用。
