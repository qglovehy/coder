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

1. 更新 `nsis-diy-package/coder.json` 的版本号，把经过测试的提交推送到 `master`。首次加入工作流时也会触发。GitHub 会自动打包 Windows x64 EXE 和 Apple 芯片 Mac ZIP，把两个安装包及 `SHA256SUMS.txt` 上传到 Release 草稿。例如，配置中的 `1.0.0.0` 对应 `v1.0.0`。每个新版本使用新的版本号。
2. 用各平台的干净环境验证安装、首次启动和卸载。核对实际包的第三方许可、版权说明、源码获取方式、签名状态和 SHA-256。Android 云打包使用发布者自己的 AppID、包名、DCloud 账号和签名。
3. 验收通过后，在检出待发布版本的本地项目里执行 `npm run release:publish`。脚本读取项目版本，确认草稿附件齐全后发布，GitHub 会为该提交创建版本标签。首次使用需要安装 GitHub CLI 并用有发布权限的账号运行 `gh auth login`。

验收前，可以在 PowerShell 中把草稿附件下载到本机临时目录。

```powershell
gh release download $(node scripts/github-release.mjs tag) --dir "$env:TEMP\coder-release-check"
```

打包失败时，可通过 `gh run list --workflow release.yml` 找到任务，再用 `gh run rerun <运行编号> --failed` 重跑。需要为当前 `master` 重新发起打包时，执行 `gh workflow run release.yml --ref master`。
