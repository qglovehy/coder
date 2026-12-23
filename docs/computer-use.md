# 电脑操作

Windows 和 macOS 电脑代理会自动为 Codex 三个账号、Claude Code、Gemini、Kimi Code、Deep Code 注册本项目的 `coder_computer` MCP 工具。API Key 接入复用所选 CLI，因此 Claude、Codex、Gemini、Kimi、DeepSeek、GLM 接入也使用同一能力。APP 和 PC Web 共用会话链路，不需要额外安装或为桌面工具填写 API Key。更新后重启电脑代理，新建或恢复会话后使用。

每次会话执行都会追加简短的桌面能力提示，保留完整用户偏好，模型可根据“打开百度网盘并搜索游戏”等自然语言决定是否调用工具。提示词用于引导选择；真实执行依赖 MCP 注册、CLI 的工具调用和图片结果回传。纯文本模型、禁用工具调用的服务或不支持图片结果的兼容接口，不能仅靠提示词获得看图操作能力；应如实反馈能力限制。

Codex 使用进程级 MCP 参数注册工具，并在 `thread/start`、`thread/resume` 的会话配置中传入独立停止作用域。Claude 使用 `--mcp-config`，Gemini/Kimi 使用 ACP `session/new` 与 `session/load` 的 `mcpServers`，Deep Code 在独立会话 HOME 的 settings.json 中合并该服务，保留其他 MCP 配置。不改用户项目的 AGENTS.md、CLAUDE.md、GEMINI.md 或账号的全局 MCP 文件。

在会话中直接要求“查看电脑屏幕”“点击桌面上的某个应用”等。工具支持截图、移动、单击/双击、右键、拖动、纵向滚动、Unicode 文本输入及组合键。每次操作后返回真实截图，沿用聊天现有的工具调用与错误展示。

从本轮第一次电脑操作开始，每块屏幕持续显示柔和连续、亮度稳定的蓝色边缘光晕，主屏顶部居中显示紧凑提示条：“AI 正在操作电脑”“AI 可能出错，请留意屏幕”，右侧以高对比 Esc 键帽及“停止”标明快捷键。Windows 上可直接点击右侧 Esc／停止区域，效果与按物理 Esc 相同；提示条其他区域和屏幕光晕继续透传点击，提示不抢焦点。提示条最大宽度 416px、高度 64px。截图、点击、输入及模型判断下一步的间隔共用同一提示进程，不再逐步创建和销毁。轮次完成或取消、操作异常、MCP 退出时清理；MCP 意外终止后，原生提示最多在 15 秒内随心跳过期清理。Windows 支持截图排除时提示全程可见；旧系统及 Mac 仅在原生截图采集期间短暂隐藏，完成后恢复原窗口，提示不会成为模型的截图内容。

正常电脑操作直接执行，CodeR 不增加“是否继续”确认弹窗。本机物理 Esc 会停止正在执行的动作，并在电脑私有目录按原生会话保存停止状态。同一会话后续操作及重新连接仍保持停止；新建会话使用独立作用域，不继承旧会话或旧版本公共停止文件的限制，也不会删除旧会话的停止状态。模型发送给目标应用的 Esc 不冒充本机停止。用户再次明确要求继续后，调用 `resume` 直接恢复并返回新截图，不自动重放中断的动作。历史停止标记不能证明用户刚刚按过 Esc；提示层启动超时或显示故障按实际原因报告，不记录成用户取消。各 CLI 已有的权限审批和操作系统授权不受影响。

截图包含整个虚拟桌面，宽度最大 1600 像素；模型使用返回图片中的坐标，驱动自动映射屏幕缩放和负坐标副屏。每次操作返回的真实截图会保存在电脑私有目录 `computer-use-screenshots`，并转存为对应项目的会话附件。即使某个 CLI 的事件省略了图片块，代理也可依据工具返回的截图标识恢复，客户端不能指定任意电脑文件路径。

CLI 历史可能在 Base64 图片中间插入省略文本。恢复时优先读取截图标识对应的原图；原图缓存已清理时，保留先前有效的项目附件索引，不以截断内容覆盖。文件格式、大小、项目和路径校验继续执行，无法恢复时仍显示实际原因。

APP 和 PC Web 在操作步骤下直接展示完整截图，点击放大，不隐藏在折叠的执行摘要中。原生会话和统一历史保存稳定附件引用；刷新、重启和切换接入后仍可读取，不把 base64 图片塞入聊天正文。

桌面操作复用现有 `ActivityLogs`，在原有“设置 → 日志”中查看 `computer.started`、`computer.completed`、`computer.failed` 和 `computer.unresolved` 事件，手机离线不影响记录。日志关联接入、项目、会话、轮次、执行项、动作参数、时间、实际错误、截图本机路径和 SHA-256。输入正文仅记录字符数，沿用现有脱敏规则；未收到结果不标记为成功。历史重放只恢复截图，不重复记录成新操作。保留策略不变：日志按日期存储并保留最近 7 天；截图和会话附件继续保存在电脑端。校验值用于核对文件，不提供不可篡改的第三方存证。

操作发生在当前登录用户的前台桌面，会移动真实鼠标并影响当前焦点。电脑应保持解锁，同一时间只让一个会话操作桌面。锁屏、安全桌面及权限更高的应用可能拒绝操作，错误会返回会话。会话原有的工具审批模式继续由各 CLI 管理，本接入不覆盖审批规则；Deep Code 仍不支持当前 CodeR 的远程询问模式。

开机代理在 Session 0 中运行时，桌面驱动会通过临时 InteractiveToken 任务进入同一 Windows 用户的已登录桌面，不改变代理的开机启动方式，也不需要保存密码或提权。动作与截图通过仅当前用户可访问的随机命名管道在内存中传输；任务在完成或失败后清理。未登录、会话权限不足和锁屏会分别返回实际错误。

macOS 驱动使用系统自带的 JXA、AppKit、Quartz 和 `screencapture`，支持 Intel 和 Apple Silicon，不需要安装 Xcode、Python 或额外 npm 原生扩展。首次截图会依次请求“屏幕录制”和“辅助功能”系统授权；辅助功能同时用于监听本机 Esc，确保用户可以中止操作。用户在本机确认后重试，按系统提示需要时重新打开启动 CodeR 的应用或重启代理。不新增设置页面；拒绝后显示缺少的权限和系统设置位置，工具不代替用户批准。

Mac 使用 `CMD`（或 `COMMAND`）表示 Command，`CTRL` 仍是 Control，`ALT` / `OPTION` 都是 Option。中文及 emoji 通过 Unicode 键盘事件输入，不改写剪贴板。多显示器按桌面逻辑坐标合成截图，再映射为返回图片的像素坐标；Retina、不同比例和负坐标副屏仍需真机验收。当前用户的多个桌面动作通过操作系统文件锁串行化，进程退出即释放。锁屏、未登录桌面、权限不足及安全键盘输入分别返回原因；需要从已登录的 GUI 会话运行代理，登录前 LaunchDaemon 中的普通聊天能力不等同于桌面操作能力。Linux 不注册桌面工具。

实现依据：[Apple 的 JXA Objective-C 桥接说明](https://developer.apple.com/library/archive/releasenotes/InterapplicationCommunication/RN-JavaScriptForAutomation/Articles/OSX10-10.html)、[Quartz 输入事件](https://developer.apple.com/documentation/coregraphics/quartz-event-services)、[屏幕录制授权](<https://developer.apple.com/documentation/coregraphics/cgrequestscreencaptureaccess()>)。

验证命令：

```powershell
node --test scripts/tests/computer-use.test.mjs
node --test scripts/tests/computer-use-macos.test.mjs
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File scripts/tests/computer-use-overlay.test.ps1
npx tsx --import ./apps/pc-agent/tests/setup.ts --test apps/pc-agent/tests/computerUse.test.ts
npx tsx --import ./apps/pc-agent/tests/setup.ts --test apps/pc-agent/tests/claude.test.ts apps/pc-agent/tests/gemini.test.ts apps/pc-agent/tests/kimi.test.ts apps/pc-agent/tests/deepseek.test.ts apps/pc-agent/tests/unifiedWorkspace.test.ts
```

在已登录并解锁的 Windows 上执行原生回归（仅截图，不发送键鼠输入）；从 Session 0 运行可验证后台代理跨会话访问及临时任务清理：

```powershell
node --test scripts/tests/computer-use-windows.integration.mjs
```

在已登录且解锁的 Mac 上执行真实截图回归（首次可能要求在本机确认权限；不发送键鼠输入）：

```sh
node --test scripts/tests/computer-use-macos.integration.mjs
```

Windows 可运行的 macOS 隔离测试替换 Apple 框架，检查授权请求、拒绝后无输入、坐标映射、Unicode、Command、拖动中断释放和截图失败；不能证明 JXA 桥接和系统弹窗已经在 Mac 实际运行。Mac 还需验证授权、拒绝及重新授权、百度网盘中文搜索、Command 快捷键、右键及双击、拖动、滚动、Retina/多屏、权限撤销、锁屏和并发截图。

人工验收：分别通过 APP 和 PC Web，切换各 CLI 账号及 API Key 接入，以自然语言要求截屏、打开测试应用并输入中文，检查工具发现、图片回传、点击位置、组合键、滚动和拖动；确认询问模式的审批不被绕过；多显示器及不同缩放比例分别验证；锁屏及不支持读图的模型检查真实错误反馈。

提示层验收：检查四角无拼接断层、光晕自然渐隐、顶部文字清晰；控制目标应用时无焦点切换，返回截图不含提示。正常调用不出现 CodeR 确认弹窗。Windows 顶部右侧 Esc／停止区域显示手形光标，左键点击应停止；点击提示条其他区域应透传给下层窗口，右键不触发停止。输入或拖动期间按物理 Esc，应释放已按下的键鼠、清除提示并阻止下一步；用户明确要求继续后，恢复直接返回截图，不出现额外确认弹窗。Mac 的原生面板、全局 Esc 监听和真实多屏显示尚需在 Mac 实机验收，框架替身测试不代表原生行为已经通过。

接入约定参考：[Codex MCP](https://developers.openai.com/codex/mcp)、[Claude CLI 参数](https://code.claude.com/docs/en/cli-reference)、[ACP 会话建立和恢复](https://agentclientprotocol.com/protocol/session-setup)、[Deep Code 配置](https://deepcode.vegamo.cn/en/docs/configuration/configuration)。
