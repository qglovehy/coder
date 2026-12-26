# CodeR

**希望每个人，都能拥有属于自己的 AI 工作台。**

我们希望，AI 能融入每个人自己的工作方式。无论是写代码、整理资料，还是把一个想法慢慢做出来，你都可以有一个按自己习惯配置、随时能接着用的工作空间。CodeR 从这个愿望出发，把常用的 AI 工具、项目和知识库放到一起，让你在电脑前专注做事，离开电脑后也能通过手机继续。也欢迎大家一起完善它，让更多人搭建出适合自己的专属 AI 工作台。

CodeR 是运行在自己电脑上的 AI 工作台，将 Codex、Claude Code、Gemini CLI、Grok 和 Deep Code 接入同一个界面。你可以用它写代码、整理资料、处理日常任务，也可以离开电脑后，在手机上查看进展、补充要求和继续对话。电脑负责执行任务，手机和网页负责交互；配置和会话保存在自己的设备上，模型请求仍会发送到对应的服务商。

我们也希望它足够轻量，尽量减少额外的内存开销。你可以在网页和桌面窗口之间选择，也可以在基础模式与全能模式之间切换，让工作台适应自己的使用习惯。

[界面预览](#界面预览) · [本地调试](#本地调试) · [打包与安装](#打包与安装) · [更多文档](#更多文档)

## 轻量使用，按习惯切换

| 特点           | 说明                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 注重低内存占用 | 网页与桌面共用工作台服务，Windows 桌面版复用系统 WebView2 环境。实际占用随会话、CLI 进程和本地模型变化，本项目暂未提供统一的内存实测数字。 |
| 网页 / 桌面    | 网页直接在浏览器中打开，桌面模式使用独立窗口。Windows 和 macOS 可在「设置 → 功能 → 桌面模式」中选择，切换后通过启动入口重新打开。          |
| 基础 / 全能    | 基础模式保留项目侧栏、会话列表和状态面板，方便管理多个项目；全能模式以小R和当前任务为中心，把常用工具集中在底部，界面更简洁。              |

在基础模式点击「开启小R全能模式」即可进入全能模式；在全能模式点击顶部「返回基础模式」即可切回。如果正在知识库中，先返回会话，再返回基础模式。这是界面布局的切换，与网页或桌面的打开方式分别设置。

## 适合哪些场景

| 场景               | 可以怎样用                                                  |
| ------------------ | ----------------------------------------------------------- |
| 在手机上接着开发   | 在电脑上启动任务，用手机查看回复、确认操作、补充要求。      |
| 日常工作与资料整理 | 使用“小R”助手对话、处理文件，将资料收进知识库。             |
| 多个项目切换       | 按项目管理会话，查看任务进展、历史记录和待发送队列。        |
| 多种模型入口       | 在同一工作台使用不同 CLI 或自定义 API，分别管理账号和历史。 |
| 本机长期使用       | 安装到自己的 Windows、macOS 或 Linux 电脑上。               |

CodeR 需要配合相应 CLI、用户自己的账号或 API Key 使用；开源项目本身不提供模型额度。不同系统的原生功能、不同 CLI 的能力存在差异。

## 小 R 能做什么

| 你想做的事 | 可以交给小 R |
| --- | --- |
| 看项目和会话 | 找项目或历史会话，查看任务进展、会话状态和用量，也能新建会话或压缩上下文。 |
| 派发任务 | 让小 R 把任务交给合适的智能体，在指定项目或小 R 工作目录执行，再回看结果。 |
| 整理资料 | 查询知识库，把对话里的结论和笔记归档，也可以使用当前会话的附件。 |
| 管理智能体和技能 | 创建或调整智能体，查找、创建和更新技能。 |
| 管理 MCP | 添加、导入、修改、启停、重连或删除接入。每个接入的配置和工具列表可在独立的「MCP 连接」抽屉查看。 |
| 设置定时任务 | 安排一次、每天、每周、法定工作日、节假日或自选日期时间的任务。网页和桌面端可粘贴图片和文件，到点由电脑代理在小 R 工作目录执行。 |

可以直接向小 R 描述要做的事，也可以从「收起的功能」打开「功能清单」选一项。需要确认的修改会先显示在对话里。MCP 凭据在「MCP 连接」里填写，定时任务需要电脑代理在线。

## 界面预览

以下截图由项目使用者提供，部分个人项目和资料内容已在原图中打码。截图中的模型、CLI 版本和设备状态仅展示当时的界面，以实际安装和账号支持情况为准。

### 首页与小R助手

![CodeR 首页：小R助手、输入区和底部常用工具入口](docs/screenshots/home-desktop.png)

### 基础工作台

![CodeR 基础工作台：项目侧栏、小R助手、设备状态和智能体入口](docs/screenshots/workspace-desktop.png)

### 小R 直接操作 CodeR

CodeR 内置了功能清单。用一句话告诉小R你想做什么，它就能直接操作工作台，比如查看项目列表、查询会话状态、压缩上下文或打开设置。需要你确认的操作会先征求你的同意。从「收起的功能」打开「功能清单」，就能查看支持的操作。[查看功能清单说明](packages/feature-catalog/README.md)

![小R工作台，红箭头指向底部功能清单入口，右侧展示可调用的会话操作](docs/screenshots/feature-catalog.png)

### 工具栏：右键菜单与拖拽排序

全能模式的底部工具栏可以按自己的习惯调整，把常用入口放在顺手的位置。

| 操作       | 使用说明                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| 右键图标   | 打开该图标的操作菜单，可选择「窄屏收起」或「固定收起」。窄屏收起只在窄屏布局生效，固定收起则始终放入「收起的功能」。 |
| 恢复图标   | 打开「收起的功能」，点击对应图标旁的「恢复到底栏」，即可重新放回工具栏。                                             |
| 拖拽排序   | 用鼠标按住图标左右拖动，松手保存新顺序；拖动过程中可按 Esc 取消。                                                    |
| 触屏操作   | 原地长按图标后松手打开菜单；长按后左右拖动可调整顺序。                                                               |
| 压缩上下文 | 右键「会话设置」图标，在当前 CLI 和会话支持时可选择「压缩上下文」，可能消耗模型额度。                                |

排序和收起设置保存在当前设备的浏览器或桌面窗口中，不会自动同步到其他设备。

![CodeR 全能模式工具栏：右键会话设置图标，显示压缩上下文、窄屏收起和固定收起菜单](docs/screenshots/toolbar-context-menu.png)

### 模型与智能体切换

![会话设置中的模型、推理强度和智能体切换](docs/screenshots/model-agent-switcher.png)

## 本地调试

### 环境准备

建议统一使用 **Node.js 24 或更新版本**、npm 和 Git。首次开发需要联网安装依赖；使用模型时还需要对应服务的网络和账号。以下命令都在项目根目录执行。

```sh
# 按仓库锁文件安装依赖
npm ci

# 以 Codex 为例，安装需要使用的 CLI
npm install -g @openai/codex
```

Windows 上如果 `npm ci` 报 `UNKNOWN`，并且报错路径在 `npm-cache\_cacache` 中，可以在项目根目录用单独的缓存重试：

```sh
npm ci --cache .cache/npm --no-audit --no-fund
```

如果仍提示无法清理 `node_modules`（`EPERM`），先关闭正在使用这个项目的 HBuilderX、开发服务或其他安装进程，再运行上面的命令。

### 启动电脑代理

```sh
npm run agent
```

代理负责连接 CLI、执行任务和保存会话。默认端口为 `8787`，首次运行会初始化用户目录下的 `.coder`，生成连接口令；以终端显示的地址和口令为准。

### 启动网页

在另一个终端执行：

```sh
npm run dev
```

电脑打开 `http://localhost:9006`，连接地址填写 `ws://127.0.0.1:8787`，口令使用代理终端显示的值。

手机与电脑处于同一可信局域网时，打开 `http://电脑局域网IP:9006`，连接地址填写 `ws://电脑局域网IP:8787`。电脑防火墙需要允许对应端口在该网络内访问。

下图左侧是电脑代理，右侧是网页开发服务。手机打开右侧的 `Network` 地址，再填写左侧的「局域网 WebSocket」地址和手机连接口令。

![Windows 本地调试：左侧运行 npm run agent，右侧运行 npm run dev](docs/screenshots/local-development-windows.png)

### 配置与 CLI 登录

```sh
# 查看私有配置目录
npm run config:where

# 旧版本配置迁移；完成后重启代理
npm run config:migrate
```

| 入口                   | 说明                                                             |
| ---------------------- | ---------------------------------------------------------------- |
| 设置 → 电脑配置        | 查看配置位置，修改连接、模型和本机选项。私有配置不要提交到仓库。 |
| 设置 → CLI 工具        | 下载或更新其他 CLI。各 CLI 使用各自的授权和服务条款。            |
| Claude 桌面登录        | 通过官方 CLI 的终端窗口完成登录。                                |
| Claude Linux 登录      | 在本机终端执行 `npm run claude:login`，完成后回到网页重新检查。  |
| Deep Code / 自定义 API | 使用自己的 API Key，按对应服务商规则计费。                       |

只有网页能打开、没有代理连接或 CLI 授权时，还不能执行任务。CLI 账号与 CodeR 的连接口令是两套不同的授权。

### 常用开发命令

| 命令                                | 用途                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------ |
| `npm run agent`                     | 启动电脑代理。                                                           |
| `npm run dev`                       | 启动 H5 开发服务，默认端口 9006。                                        |
| `npm run build`                     | 只生成 H5 静态资源，输出至 `apps/mobile/dist/build/h5`；不是完整安装包。 |
| `npm run setup:hbuilder`            | 准备 `apps/mobile` 的本地依赖，供 HBuilderX 调试与原生 App 打包。        |
| `npm run test --workspace pc-agent` | 运行电脑代理测试。                                                       |
| `npm run test --workspace mobile`   | 运行手机与网页模块测试。                                                 |
| `npm run lint`                      | 检查代码规范、函数说明和主题约定。                                       |
| `npm run licenses:check`            | 检查第三方依赖清单是否与锁文件一致。                                     |

Windows 安装器测试可直接使用项目内置的 NSIS。[Windows 安装包工具说明](nsis-diy-package/README-CodeR.md)

完整工程约定见 [开发说明](docs/DEVELOPMENT.md)。

## 打包与安装

打包命令在本地生成完整安装包，供自己使用或交付给其他人。

### 打包前准备

```sh
npm ci
```

打包需要开发依赖。包含 Windows 桌面程序的构建，在 Windows 上需要 .NET Framework 4.7.2 或更新版本，在 macOS/Linux 上需要 .NET 9 或更新版本。在 Windows 上生成 EXE 时，脚本会在编译前准备项目内置的 x64 NSIS。[Windows 安装包工具说明](nsis-diy-package/README-CodeR.md)

### 双击打包 Windows 和 Apple 芯片 Mac

在 Windows 上完成上面的准备后，双击 `Pack-CodeR-Release.vbs`。脚本会在编译前从 Node 官网下载并校验本次缺少的运行包，之后复用 `.cache/node-packages/` 中的缓存。默认在桌面生成 Windows x64 安装 EXE 和 Apple 芯片 Mac 安装 ZIP，两份都内置 Codex CLI `0.179.0`，无需启动 Docker。

### 一次打包 Windows、macOS 和 Linux

使用其他打包命令前，首次打包或更换 Node 版本时先运行 `npm run setup:pack`，从 Node 官网下载并校验运行包。然后在 Windows 的项目根目录运行下面的命令，也可以双击 `Pack-CodeR-Release.cmd`。

```powershell
.\Pack-CodeR-Release.cmd
```

命令默认在桌面生成三个包：Windows x64 安装 EXE、macOS Apple 芯片安装 ZIP 和 Linux AMD64 Docker 部署包。打包前请启动 Docker 的 Linux 容器模式。

如果 Linux 上希望解压后直接安装，用 `npm run pack:linux:amd64` 生成原生包。Intel Mac 用 `npm run pack:mac:x64`。各平台单独打包的命令见下方表格。

### 独立完整交付包

```sh
npm run pack:release-standalone

# 只打 Windows 包，并指定输出目录
npm run pack:release-standalone -- --windows-only --output-directory "D:/CodeR-output"
```

生成包含各平台运行环境的独立 ZIP，默认输出到桌面。Windows EXE 使用下面的专用命令生成。双击入口为 `Pack-CodeR-Release-Standalone.vbs` / `.cmd` / `.command`。

### 按平台生成正式安装包

| 命令                                                    | 产物与说明                                       |
| ------------------------------------------------------- | ------------------------------------------------ |
| `npm run pack:windows-installer`                        | Windows 安装 EXE，支持安装目录、桌面入口和卸载。 |
| `npm run pack:mac:arm64`                                | macOS Apple Silicon 安装 ZIP。                   |
| `npm run pack:mac:x64`                                  | macOS Intel 安装 ZIP。                           |
| `npm run pack:linux`                                    | Linux AMD64 与 ARM64 原生安装 ZIP。              |
| `npm run pack:linux:amd64` / `npm run pack:linux:arm64` | 只生成指定架构的 Linux 原生包。                  |

正式安装包包含压缩后的程序、对应运行环境及第三方声明。默认输出到桌面，也可通过 `--output-directory` 指定目录。

### 接收安装包后怎样启动

| 系统       | 启动方式                                                           |
| ---------- | ------------------------------------------------------------------ |
| Windows    | 运行安装 EXE；ZIP 方式完整解压后双击 `Start-CodeR.vbs` 或 `.cmd`。 |
| macOS      | 完整解压对应芯片的 ZIP，运行 `Start-CodeR.command`。               |
| Linux 原生 | 解压后运行 `bash Start-CodeR.sh --install`。                       |

正式安装入口会准备服务并打开工作台，不需要再运行 `npm run dev`。安装向导主要准备 Codex，其他 CLI 在工具设置中按需安装。

### Android APP 打包

准备 HBuilderX、真实 AppID、应用签名和本机云打包配置后，在 Windows 上运行：

```sh
npm run setup:hbuilder
npm run pack:app

# 指定 HBuilderX 和安装包输出目录
npm run pack:app -- -HBuilderXPath "D:/HBuilderX" -OutputDirectory "D:/CodeR-output"
```

`pack:app` 调用 DCloud 云打包，生成完整 Android APK 并保存到指定目录，默认输出到桌面。云打包需要自己的 DCloud 账号及签名配置；具体步骤见 [手机云打包](docs/mobile-cloud-pack.md)。

## 更多文档

| 文档                                             | 内容                                                       |
| ------------------------------------------------ | ---------------------------------------------------------- |
| [详细使用说明](docs/usage-guide.md)              | 原 README 的功能与操作细节；当前命令入口以本页和脚本为准。 |
| [配置与迁移](docs/configuration-and-transfer.md) | 私有目录、CLI 账号隔离、迁移与交付。                       |
| [自定义 API 接入](docs/api-connections.md)       | 模型服务、API Key 和独立接入配置。                         |
| [个人助手](docs/personal-assistant.md)           | 小R及日常工作入口。                                        |
| [Linux 安装](docs/linux-installation.md)         | Linux 原生安装说明。                                       |
| [macOS 验收](docs/mac-installation-test.md)      | 安装、系统能力与待验证边界。                               |
| [插件开发](docs/plugins.md)                      | 插件目录、扩展能力与接口。                                 |
| [项目架构](docs/ARCHITECTURE.md)                 | 前后端及公共包的职责。                                     |

## 开源许可

CodeR 原创代码采用 [Apache-2.0](LICENSE)，版权声明见 [NOTICE](NOTICE)。第三方 CLI、依赖、模型、素材和商标仍适用各自许可与服务条款，详见 [第三方许可清单](THIRD_PARTY_NOTICES.md) 和 [开源核对记录](docs/open-source-review.md)。

如果你想参与开发或报告问题，请查看[贡献说明](CONTRIBUTING.md)和[安全问题报告](SECURITY.md)。准备公开新版本时，可按[GitHub 发布检查表](docs/github-release.md)核对源码、安装包和第三方声明。
