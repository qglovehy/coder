# Deep Code 接入

使用 DeepSeek 文档收录的 `@vegamo/deepcode-cli`，命令为 `deepcode`。需要 Node.js 22 或以上；原生引擎压缩链路已用 0.6.0 发布包和本地模拟 API 验证。

## 安装与使用

重新运行项目安装向导，勾选「安装 Deep Code」。Windows 和 macOS 都会在电脑私有配置目录安装，保留上次选择。也可以自行执行 `npm install -g @vegamo/deepcode-cli`，代理会查找 npm 包入口；`DEEPCODE_BIN` 可指定包内 `cli.js` 的绝对路径，不能填写 `deepcode.cmd`。

启动原电脑代理，在左侧 CodeR 菜单切换 Deep Code；连接地址和口令沿用现有配置。首次填写 DeepSeek API Key，验证通过后自动进入工作区。通过「新聊天」选择本机项目，即可开始任务。Key 不进入手机持久化、响应或日志。自定义服务可在电脑配置中设置，界面不冒用 DeepSeek 官方价格和余额。

设置页自动检查版本，更新安装到独立目录，验证版本后再切换程序路径；失败保留原配置。当前任务继续运行，重启代理后加载新程序。未安装时会显示安装引导，其他 CLI 继续使用。安装向导中取消 Deep Code 后隐藏切换入口；Windows 命令行可使用 `-SkipDeepCode`，macOS 使用 `--without-deepcode`。

## 能力与 UI

通过已安装 CLI 的原生会话引擎执行任务、恢复同一会话和压缩上下文。兼容层沿当前入口的导入图定位原生导出，避免加载升级遗留分块；不修改 CLI 文件。旧版未提供引擎接口时沿用 `--exec --prompt` 和 `--resume <id>`，不声明手动压缩能力。不会绕过原生引擎直接提交聊天 HTTP 请求，也不会创建新会话冒充恢复成功。任务结果、原生思考和工具消息映射到现有聊天 UI。项目、会话、附件、队列、归档、模型偏好及账号配置与其他 CLI 隔离。

支持停止任务、正常完成后队列续发、断线恢复、跨重启恢复及原生自动压缩。发生失败或停止后暂停后续队列。模型目录和推理档位来自官方 `/models`，额外能力缺失时隐藏控件。Fast、执行中引导、远程审批、结构化提问和技能目录未由当前非交互接口提供，对应入口隐藏；需要终端交互时明确失败并保留会话。执行中 Ctrl+Enter 沿用追加队列，不发送不支持的引导请求。

自动压缩和上下文超限恢复由原生引擎在当前任务内处理，阈值沿用原生 `contextWindow`、`autoCompactWindow` 和保留预算。服务端超限触发原地摘要与继续，不重新提交用户任务或重放工具。引擎真实的压缩进度映射为「正在自动压缩上下文」，摘要写入后更新完成状态与用量；接口探测通过后，上下文圆环里显示「压缩上下文」。手动操作仅压缩已有会话，不增加用户任务。摘要失败保留原会话及错误；仍然超限时采用服务端返回的实际请求 token 数，避免继续显示上一轮较小的统计。

## 余额与计价

额度区展示 `/user/balance` 返回的币种、可用余额、赠送余额、充值余额和账户可用状态。保留原始金额精度，不转换为百分比，不进行币种换算。任务结束、前台定时与手动刷新沿用现有同步流程。

计费详情包含本机 CLI 历史记录的请求次数、输入/输出 token、缓存命中/未命中、思考 token。缺失字段显示「未提供」。本机累计可能跨账号，包含归档，不包含其他设备、其他客户端，以及 CLI 未写入历史的标题生成等辅助请求；不是账户完整账单。

参考表列出人民币和美元的缓存命中输入、未命中输入、输出高低峰价格及工具计费说明，核对日期为 **2026-10-18**。已知模型和计数完整时，按账户余额币种给出按参考单价计算的费用范围。范围不按历史时段、历史单价或额外工具费结算；思考 token 属于输出，不重复收费。价格可能变化，界面提供官方最新价格和平台账单链接。自定义服务不展示官方费用估算。

## 配置与验证

`agent.deepseek.env` 保存可选程序路径、端口和环境覆盖；默认代理目录为 `<配置目录>/agent/deepseek`，独立配置为 `<配置目录>/cli/deepseek/.deepcode/settings.json`，原生会话位于 `cli/deepseek/conversations/<会话 ID>`。托管端口默认 18792；独立启动 `npm run agent:deepseek` 默认 8792。环境变量优先，配置后重启生效。账号环境变量已配置时，手机不覆盖它。

相关测试：`npm run test:deepseek --workspace pc-agent`；手机的 `deepseek.test.ts` 覆盖 H5/App 密码输入、余额/计价和能力降级。另使用真实 0.4.3 发布包配合本地模拟 API 验证执行、续聊、原生自动压缩和用量解析；未使用付费账号请求或执行真实扣费验收。没有数据库变更。

参考：[DeepSeek 接入说明](https://api-docs.deepseek.com/zh-cn/quick_start/agent_integrations/deepcode/)、[Deep Code 源码与配置](https://github.com/lessweb/deepcode-cli)、[余额接口](https://api-docs.deepseek.com/api/get-user-balance/)、[人民币价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)、[美元价格](https://api-docs.deepseek.com/quick_start/pricing/)。
