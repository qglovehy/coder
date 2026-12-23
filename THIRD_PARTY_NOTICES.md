# 第三方组件与许可说明

CodeR 原创代码使用根目录的 Apache-2.0 LICENSE；第三方组件继续适用各自的许可证。下面的清单不授予额外权利，也不代表所有组件已经完成法律合规审查。

## CLI 接入

CLI 下载版本会变化，应以实际安装版本携带的许可为准。CLI 代码许可与模型服务的账号、地区、计费及使用条款是两回事。

| 组件          | 来源                                                                                             | 上游许可 / 条款                                                                                                                                        | CodeR 的处理                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex CLI     | [openai/codex](https://github.com/openai/codex)；`@openai/codex`                                 | [Apache-2.0](https://github.com/openai/codex/blob/main/LICENSE) 和 [NOTICE](https://github.com/openai/codex/blob/main/NOTICE)                          | 发布脚本附带目标平台程序及 vendor 内辅助文件；同时收集 npm 包根声明，以及同版本 `rust-v<version>` 标签的 LICENSE、NOTICE。放在 `third-party/codex/<platform-arch>/`，SOURCE.json 记录版本及来源。必要声明获取失败时停止打包。 |
| Deep Code CLI | [lessweb/deepcode-cli](https://github.com/lessweb/deepcode-cli)；`@vegamo/deepcode-cli`          | [MIT](https://github.com/lessweb/deepcode-cli/blob/main/LICENSE)                                                                                       | 通过独立 CLI 接入，由用户安装或在工具设置下载。分发其代码或程序时保留上游版权及许可。此项目来源不应表述为 DeepSeek 官方 CLI。                                                                                                 |
| Claude Code   | [anthropics/claude-code](https://github.com/anthropics/claude-code)；`@anthropic-ai/claude-code` | [专有许可](https://github.com/anthropics/claude-code/blob/main/LICENSE.md)、[产品集成和认证条件](https://code.claude.com/docs/en/legal-and-compliance) | 运行独立官方 CLI；不属于 CodeR 的 Apache-2.0 授权范围。已停止网页代收授权码，服务器由用户直接在官方终端登录。仍须遵守商业、计费及账号条款，详见核对记录。                                                                     |
| Gemini CLI    | [google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)；`@google/gemini-cli`    | [Apache-2.0](https://github.com/google-gemini/gemini-cli/blob/main/LICENSE)                                                                            | 独立 CLI 接入，保留实际安装版本的许可。Google 服务条款另行适用。                                                                                                                                                              |
| Grok CLI      | [xai-org/grok-build](https://github.com/xai-org/grok-build)；下载源 `https://x.ai/cli`           | [公开仓库 Apache-2.0](https://github.com/xai-org/grok-build/blob/main/LICENSE)                                                                         | 当前安装器直接下载官方程序；仍需确认具体下载版本的许可及服务条款，公开仓库许可不能替代对具体产物的核对。                                                                                                                      |

## npm 依赖

[完整版本清单](third-party/npm-inventory.json)从项目的五份 npm 锁文件生成，包含传递依赖、开发依赖和各平台可选依赖，并记录锁文件摘要、包名、版本、许可字段及安装位置。同一包在不同锁文件中的来源均保留。这不是最终安装包的精确文件清单，也不包含由 CLI 安装器另外下载的包。

更新依赖后运行 `npm run licenses:inventory`；用 `npm run licenses:check` 检查是否过期。`UNSPECIFIED` 表示锁文件没有许可字段，不表示没有限制或已获授权。双许可证按其条款选择适用许可，不能将 `OR` 当成必须同时满足，也不能忽略 `AND`。

主要模块包括 Vue、Pinia、uni-app、Tiptap、Markdown-it、Mermaid、ECharts、Three.js、MathJax、DOMPurify、MCP SDK、WebSocket、sqlite-vec、Transformers.js 及其依赖。包的准确版本和声明以完整清单和原包为准。特别复核 LGPL 的 libvips、MPL 的 resvg、EPL/GPL 双许可的 elkjs，以及未声明许可的条目，确认哪些实际进入交付包及相应源码、修改和重新链接义务。

正式发布保留既有 `dependencyNotices()` 收集逻辑，将已安装依赖的许可证、NOTICE 和版权文件汇总到 `third-party/npm-NOTICES.txt`。锁文件清单不能代替这些原文；缺少原文或嵌套许可目录的包仍需补查，不能因为收集器未找到文件就视为免除义务。

## 其他程序和资源

| 组件                        | 许可证据                                                                                                                                | 分发注意事项                                                                                                       |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Node.js / npm               | 对应运行包的 LICENSE 及其第三方声明                                                                                                     | 打包流程保留 Node LICENSE 和 npm 原目录；具体版本以交付产物为准。                                                  |
| Mihomo                      | [GPL-3.0 文本](third-party/mihomo/LICENSE)；[上游](https://github.com/MetaCubeX/mihomo)                                                 | 当前正式流程不内置 Mihomo，并拒绝相关运行目录。旧模块仅供历史参考；如另行分发历史 GPL 程序，仍须履行对应源码义务。 |
| NSIS                        | [上游源码与发行版](https://github.com/negrutiu/nsis/releases/tag/v3.13.7507.353)                                                        | 项目内置 x64 打包工具及 `COPYING`。Windows 安装包随附实际所用工具的 `COPYING`，压缩模块及插件适用各自许可。        |
| WebView2 / Windows 桌面依赖 | NuGet 下载的具体包和微软随附许可                                                                                                        | 原生桌面包装会使用这些文件；需核对具体版本的再分发条款和声明，不在 CodeR 原创授权范围内。                          |
| 阿里巴巴普惠体              | [本地字体来源说明](apps/mobile/src/static/fonts/README.md)                                                                              | 历史 WOFF2 已移除，改用系统字体，源码导出和正式包均阻止重新带入。Git 历史和旧产物仍需在公开前清理。                |
| E5 向量模型                 | [下载版本配置](apps/pc-agent/src/services/knowledgeEmbeddingFiles.mjs)；[模型来源](https://huggingface.co/Xenova/multilingual-e5-large) | 权重、转换版本及推理库各自核对许可；离线模型包需要随附对应声明，本清单不替代模型授权。                             |
| 桌面宠物、图标和其他图片    | 仓库中的实际文件及各自来源                                                                                                              | 尚未完成来源与授权逐项核对；不得仅因位于仓库内就当作 CodeR 原创授权。                                              |

## 桌宠导入样例

`scripts/desktop-pet/xiaoma.zip` 中的机器人由 [仓库内的脚本](scripts/desktop-pet/generate-sample.mjs) 绘制，适用项目的 [Apache-2.0](LICENSE)。安装依赖后运行 `node scripts/desktop-pet/generate-sample.mjs` 可重建样例。

## 发布边界

2026-12-23 的进一步核对和处理见 [开源核对记录](docs/open-source-review.md)：已移除字体和 Claude 图形标志、停止 Claude 网页代收授权码，并阻止正式包带入旧 Mihomo。旧安装和 Git 历史尚未改写。elkjs 采用 EPL-2.0，许可及源码说明见 `third-party/elkjs-LICENSE.md` 和 `third-party/elkjs-SOURCE.md`。前述待核对项应结合该记录阅读，不能把旧描述当作当前仍在分发。

第三方商标、产品名、标志不因开源代码许可而获得授权。接入名称应准确描述兼容关系，不能暗示官方出品或背书。尚未核对的项目必须在正式公开或分发前处理；本文件不会自动解决凭据、隐私、账号共享、服务转售、地区限制或其他服务条款问题。
