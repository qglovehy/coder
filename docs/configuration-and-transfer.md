# 配置、迁移与交付

## 配置统一放在哪里

默认在当前用户目录的 `.coder`，Windows 为 `%USERPROFILE%\.coder`。运行 `npm run config:where` 查看实际路径；应用的 **设置 → 电脑配置** 也会显示目录，支持在电脑打开和复制路径。

首次运行 `npm run agent` 会自动生成配置模板和随机固定手机口令。终端环境变量优先于文件。修改后重启 PC Agent。需要自定义位置时，在启动前设置绝对路径环境变量 `CODER_CONFIG_DIR`，必须放在项目目录之外。

公网中转地址可在连接弹窗填写 `ws://服务器IP:端口/ws/电脑标识` 并点击“连接电脑”。若中转提示电脑离线，客户端会通过电脑本机入口或相同口令的已保存直连地址认证，使用电脑已有的 `RELAY_SECRET` 注册中转；注册成功后自动保存 `remote.json` 并立即连接。连接电脑后，若已启用中转但密钥缺失或错误，会弹出密钥输入框；填写与服务器相同的 `RELAY_SECRET` 后点击“保存并重启代理”，验证注册成功才写入电脑 `agent.env`，随后自动重启并重新连接。密钥错误时保留弹窗供修改，点击遮罩或拖选文字越出弹窗不会关闭。首次配置仍需电脑运行代理且直连可达。手机首次连接时若没有可用的直连记录，需要先在电脑的本机网页完成一次连接。

| 位置                                              | 内容                                                                        |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| `agent.env`                                       | 手机连接口令、中转密钥、腾讯云语音、SMTP、电脑选项                          |
| `smtp.env`                                        | 在通知设置中保存的 SMTP 配置与授权码，覆盖原 SMTP 环境字段，各 CLI 即时共用 |
| `agent.deepseek.env`、`agent.grok.env`            | 各 CLI 的程序路径、端口和专用选项                                           |
| `remote.json`                                     | 中转地址和电脑标识，首次安装默认关闭                                        |
| `projects.json`、`projects.local.json` 及排序文件 | 本机项目路径及显示状态                                                      |
| `pack.android.local.json`                         | Android 云打包参数；`project: "."` 代表当前仓库的 `apps/mobile`             |
| `relay.env`                                       | 独立中转服务器的密钥和监听配置，部署时使用服务器自己的用户目录              |
| `cli/`                                            | 各 CLI 独立账号、配置和历史                                                 |
| `agent/`                                          | CLI 代理会话、队列及附件                                                    |
| `logs/`                                           | 电脑代理运行日志，可能含敏感信息                                            |

私有目录不能发给其他用户，密钥不回传手机。高级配置中的显式外部路径仍优先。旧账号与历史目录保留在原处，不自动覆盖或删除数据库。

连接支持存储迁移的 Windows 电脑时，设置中显示「存储迁移」。切换目录前会关闭原目录的独立桌宠并核实其退出。停止失败时保留原目录继续运行。代理启动时也会清理迁移记录中旧目录残留的桌宠，保留当前目录和其他安装的窗口，不修改桌宠显示设置或删除形象。

## 现有项目升级

先执行 `npm run config:migrate`，再重启代理。迁移会将旧 `.env`、各 CLI `.env.*.local`、本机项目和 Android 打包参数集中到用户目录，复制后逐项核对，再移除旧私有文件；仓库里的项目和中转配置恢复为无个人信息的默认值。目标已有不同内容时停止，不静默覆盖。

项目内的 CLI 程序路径转换为相对项目根目录的路径，便于同机移动源码。历史默认账号目录的覆盖项清空，使用新的集中目录；原账号和历史不删除。迁移不改变中转密钥，需要与原服务器保持一致。

兼容读取尚未迁移的旧环境文件，用户目录里的配置优先。完成迁移后不要再编辑项目里的旧配置位置。

## 自己迁移项目

- **同机移动项目**：保留 `.coder`，移动项目后安装依赖、启动即可读取配置。检查高级配置的外部绝对路径。桌面快捷方式和开机任务保存了项目及 Node 路径，移动后需在新位置重新安装这些入口。
- **换电脑**：源码与私有配置分别备份。新电脑安装 Node.js、依赖及 CLI，将私有配置放入新用户目录，检查程序路径、业务项目路径、中转电脑标识和端口，CLI 账号建议重新登录。不要直接复制数据库覆盖其他机器正在使用的历史。
- 手机及 H5 的界面偏好、通用提示词和连接记录保存在各自客户端本地，不随电脑源码目录迁移。

## 给别人使用

Windows 新开发者在项目根目录执行 `npm ci` 后双击 `Pack-CodeR-Release.vbs`。脚本会在编译前准备内置的 x64 NSIS，补齐并校验需要的 Node 运行包，生成 Windows x64 安装 EXE 和 Apple 芯片 Mac 安装 ZIP，无需启动 Docker。[Windows 安装包工具说明](../nsis-diy-package/README-CodeR.md)

其他打包入口默认从本地读取 Node 运行包。首次打包或更换 Node 版本后，可执行 `npm run setup:pack`，从 Node 官网下载并校验 SHA-256。运行包保存在项目 `.cache/node-packages/<版本>/`，缓存目录不提交 Git。源码包与源码导出命令已移除。

正式安装包默认生成 macOS M 系列 ZIP 和 Linux Docker amd64 离线包，并在 Windows 打包时生成 x64 EXE。Mac Intel 和 Linux Docker ARM64 分别使用 `npm run pack:mac:x64` 和 `npm run pack:docker:arm64` 单独生成。Windows ZIP 保留为可选功能（`--include-windows-zip` 或 PowerShell `-IncludeWindowsZip`）。每份 macOS ZIP 携带对应架构的一份 Node.js/npm 和 Codex。Claude 和 Grok 由用户在「设置 → 电脑 → CLI 工具」下载。

完整解压后，Windows 双击 `Start-CodeR.vbs`，Mac 双击 `Start-CodeR.command`。共用浏览器安装向导展示步骤、等待 Git、重试和完成状态。Windows 成功创建桌面 `CodeR.lnk`，Mac 创建 `CodeR.app`；后续桌面入口先显示轻量加载页，后台准备或复用服务，就绪后在当前标签页自动进入工作台。启动失败或缺少 Git 时，同页进入安装器供重试；连接暂时失败会自动重试，也可点击“查看启动详情”。入口保存解压目录，移动目录后重新运行安装向导以更新快捷方式。

Codex 固定安装，Deep Code 可选。命令行支持 `Start-CodeR.cmd -SkipDeepCode`、`-SetupOnly`、`-NoBrowser`；macOS/Linux 使用 `--without-deepcode`。安装不检测或安装 Git。

Windows x64 EXE 和 macOS Apple Silicon、Intel 安装包自带 Mihomo。在「设置 → 代理」可填写 Clash 订阅或上传包含 `proxies` 的 YAML 文件。保存后重启电脑代理以应用配置，节点选择即时生效。代理只用于 CodeR 和由它启动的程序。已有桌面安装需通过完整安装包更新以获得内核。

安装包内 Node 位于 `runtime/node`（Windows）、`runtime/node-darwin-arm64`（Mac M 系列）或 `runtime/node-darwin-x64`（Mac Intel）。Windows 从纯源码启动而缺少包内 Node 时，才复用系统 Node 或自动准备私有便携版。CLI 在 `.coder/tools/clis`，账号在 `.coder/cli`；不会全局修改 PATH，也不会复制发送者的账号。本机自动连接口令放在 URL 片段，进入页面后移除，不进入 H5 的 HTTP 查询参数。

安装日志和阶段文件位于 `.coder/setup`，安装选择保存在 `installation.json`。安装页只监听回环地址，操作需要随机会话口令，不向局域网暴露安装接口。设置打开时检查 CLI 版本，有更新显示圆点；更新程序位于 `.coder/tools/cli-versions`，验证后原子修改程序路径，失败保留旧配置，重启代理后生效。

打包准备阶段和 Windows 启动入口共用 `scripts/delivery-files.json` 检查必需文件。缺少入口脚本或安装页资源时会停止，并列出缺失路径；若提示缺少 `scripts/show-installer.ps1`，请等待完整解压，不能只复制根目录启动文件。PowerShell 已接管的启动异常写入 `.coder/logs/launcher-error.log`，同一次错误只显示一次提示。

CLI 安装目录为 `.coder/tools/clis`，实际 npm 包在其中的 `node_modules/@openai` 和 `node_modules/@moonshot-ai`。启动窗口会显示该路径。电脑上已经存在可用 CLI 时直接复用，不重复安装。

同一电脑解压多个源码副本时，启动入口会认证已有 PC Agent 并核对私有配置目录，匹配后复用该代理；9006 上属于 CodeR 的现有网页服务也可复用。不会停止原项目正在执行的任务。口令或配置不匹配、端口被其他应用占用时给出错误；需要运行独立实例时，应使用独立配置目录及不同服务端口。

不要直接压缩当前开发目录。Git 忽略规则无法约束普通压缩工具，构建缓存和日志也可能带有配置。

正式包只包含编译和混淆后的程序，不需要接收者安装开发依赖。业务项目和账号需要用户自行准备。

## 后台打开电脑窗口

Windows 开机代理可能在会话 0，不能直接显示桌面窗口。安装开机任务时同时安装 `CodeR Desktop Action <用户 SID>`，只以该用户的普通交互权限执行两个固定动作：打开配置目录、打开官方 Codex 登录网址。此任务不保存 Windows 密码，不接受任意命令。

旧安装可运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install-desktop-action.ps1` 补装。电脑未登录 Windows 时不能出现桌面窗口，设置中仍可复制配置路径；登录桌面后重新点击。更换用户或电脑需重新安装开机任务。
