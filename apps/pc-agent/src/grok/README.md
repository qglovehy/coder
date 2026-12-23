# Grok

手机连接原地址，在Codex 多账号下方选择 **Grok**。未安装时点击 **安装 CLI**，电脑后台下载官方稳定版并显示进度，校验完成后直接刷新到登录界面，再通过设备码完成官方登录。

使用官方 `grok --no-auto-update agent stdio`，复用 ACP 会话、模型目录、流式回复、附件与工具审批。账号、会话和附件分别保存在私有配置目录的 `cli/grok` 和 `agent/grok`；不会复用电脑默认账号或其他 CLI 的凭据。也支持电脑环境变量 `XAI_API_KEY`，此类账号需要在电脑移除变量后退出。

可选配置见 `apps/pc-agent/.env.grok.example`；独立启动使用 `npm run agent:grok`，默认端口 8795，主入口内部端口 18795。安装与升级复用现有 CLI 后台任务，下载源与官方安装器一致，不执行远程 Shell 脚本。默认首次安装无需重启；升级或替换已有自定义程序路径时按提示重启代理，不中断其他 CLI 的任务。

验证：`npm run test:grok --workspace pc-agent`。自动化使用本地 CLI 夹具，不访问真实账号；真实 Grok 版本的登录、模型调用、Windows/macOS 和原生 App 交互仍需人工验收。

账号额度通过官方 [`x.ai/billing` 扩展](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-shell/src/extensions/billing.rs)读取，复用 CLI 的账号授权。显示官方返回的周/月用量百分比及重置时间，兼容旧版月额度；缺失数据保持未知。查询不创建会话或发送模型任务，旧版缺少扩展时提示更新 Grok。此接口需要 Grok 账号授权，API Key 的消费统计不等同于订阅额度。

套餐名直接读取官方 `subscription_tier`，不根据 Plus、Premium+ 或 SuperGrok 等名称改写权益。官方提供用量时显示剩余百分比、周/月周期及重置时间。付费套餐的 proto3 会省略 0% 用量，此时显示剩余 100%；免费账号没有该字段，仍显示套餐与已知周期，并标记“用量未提供”。未知用量只新增可选的周期元数据，不向旧客户端传入空百分比。Grok 剩余比例与[官方显示规则](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/src/views/credit_bar.rs)一致，真正耗尽前至少显示 1%。

兼容性检查依据：[官方 ACP 接口](https://docs.x.ai/build/cli/headless-scripting)及 [Grok 开源实现](https://github.com/xai-org/grok-build/tree/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8)。夹具独立模拟 Grok 的认证、模型配置、原生提问与磁盘会话。

| 功能        | 自动化验证及边界                                                                           |
| ----------- | ------------------------------------------------------------------------------------------ |
| 认证        | `cached_token` / `xai.api_key`，显式 `headless`；无可用非交互认证时拒绝创建会话            |
| 会话        | 新建、连续对话、完整重启恢复、历史不重复、原生 ID 保持、重命名、归档、导出、项目隔离       |
| 异常恢复    | 原生历史缺失或不支持恢复时明确失败，不偷偷创建空会话；进程崩溃后保留历史与原 ID            |
| 并发与交互  | 多会话隔离、重复发送拦截、停止、追加引导、空闲进程回收后恢复、释放旧登录连接后恢复         |
| 跨 CLI 接力 | 统一聊天 Codex → Deep Code → Grok → Codex，历史与执行来源持久化                            |
| 模型及附件  | 模型切换、各模型实际推理档位、图片及文件输入，不重建原生会话                               |
| 工具与提问  | 客户端按会话权限处理审批；原生问题的选项、多选、自由文本、预览、取消和过期回答校验         |
| 队列与技能  | 队列自动提交、重复确认去重，读取 CLI 真实命令目录                                          |
| 上下文      | 实时读取通知及响应 `_meta.totalTokens`、官方状态栏容量和自动压缩结果，未知容量不伪造百分比 |

当前未接入：手动压缩按钮、Grok TUI 专用仪表盘和计划管理界面。官方 CLI 自身的自动压缩由 CLI 管理。电脑普通终端中的历史不会自动导入独立账号目录。

上下文通过 `clientCapabilities._meta["x.ai/statusLine"]` 与会话 `_meta.clientStatusLine` 声明接收状态栏，读取 `_x.ai/session/update` 的 `session_status.context_window.context_tokens` 和 `context_window_size`，使用当前模型实际窗口容量。普通 `session/update._meta.totalTokens` 在运行中更新用量，整轮响应提供最终校准；相同数值不重复保存和推送。官方 `auto_compact_started` 提供压缩前用量及容量，`auto_compact_completed.tokens_after` 提供压缩后用量，用量下降不代表历史丢失。订阅累计消费、子代理用量不作为主会话上下文。旧版 CLI 未提供容量时仍展示已用 token，并明确标记窗口上限未提供。

真实环境人工验收：安装官方 CLI 后完成一次设备码登录；连续发送两轮并重启代理，再核对早期上下文；切换到其他 CLI 后切回；在 Windows/macOS 和原生 App 分别验证图片、审批、提问、取消及断线重连。未经这些验收，不将协议夹具通过等同于真实 Grok 全功能认证。
