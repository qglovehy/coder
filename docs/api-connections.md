# API 接入

在接入管理中填写自己的服务地址、名称、API Key 和模型类型。项目不内置第三方中转服务地址。模型类型决定使用哪个 CLI。

Codex 使用 Responses 协议和独立 `config.toml`；DeepSeek 使用 Deep Code。每条接入的模型、凭据、端口与会话目录独立，密钥仅保存在电脑私有配置中。手机只显示密钥是否已配置，不持久化或回传原始密钥。

新增、修改和删除均校验配置修订号；运行中的接入不能修改或删除。切换接入保留统一聊天、项目和历史。服务地址与模型名称必须符合所选引擎协议。

额度读取服务商提供的 New API 兼容只读接口 `GET /api/usage/token/`，也可设置同源查询地址。显示 Key 已用、剩余、总额度及有效期；查询失败如实显示，不能推断为零。API 计费额度与订阅账号的用量分开。

API Key 接入直接访问模型服务商，包括读取模型、查询额度和会话请求。使用 API Key 可跳过对应的 CLI 账号登录。Codex、Deep Code、Claude 与 Grok 的账号模式继续读取 `agent.env` 的 HTTP/HTTPS 代理配置，默认地址为 `http://127.0.0.1:7890`。

安装相应 CLI 后，API 接入管理会显示 Claude、Grok 和 Gemini。Claude 使用 Anthropic Messages 协议，Grok 可使用 xAI 官方地址或 OpenAI Chat Completions 兼容网关。Gemini 的服务地址留空时使用 Google Gemini API。自定义 Gemini 服务需要支持 Gemini 的 `generateContent` 和流式接口。

使用 `/生图` 时，在 API 接入中填写图片服务地址、API Key 和 `gpt-image-` 或 `dall-e-` 系列模型名。服务需提供 `/images/generations` 接口，并返回 Base64 图片或与服务地址同源的图片链接。

模型下拉菜单中的「本地模型管理」独立管理自行部署的 OpenAI 兼容服务。默认地址为 `http://127.0.0.1:11434/v1`，也可填写其他本机端口或局域网服务地址；地址由运行 CodeR 代理的电脑访问。支持多条配置和可选 API Key，编辑时留空保留已有密钥，也可明确清除密钥。API 接入与本地模型共用私有存储和版本锁，分类展示，历史 API 配置无需迁移。

「读取可用模型」访问该服务的 `/models`，不发起模型推理。Chat Completions 适配器将 Codex 的消息、图片、函数工具、自由文本工具和工具结果转换为兼容请求，支持流式答复、取消与断流报错；Responses 接口直接使用服务原生协议。兼容接口不等于模型具备工具调用或视觉能力，文件操作须使用支持工具调用的模型。

本地 Chat Completions 接入关闭 Codex 的服务商托管联网搜索，兼容层会移除旧会话残留的 `web_search` / `web_search_preview` 声明；普通函数形式的搜索工具和本机文件、终端工具照常保留。联调测试复用正式配置生成逻辑。

新增本地模型时，上下文窗口默认填入 262144 Token，可在管理弹窗调整。CodeR 使用该窗口设置压缩阈值；确认是 Ollama 的服务后通过原生 `/api/chat` 传递 `options.num_ctx` 并禁止静默截断，笔记和资料库使用相同窗口。其他兼容服务须在服务端配置对应窗口。上下文超限保留 400 与 `context_length_exceeded`，不会包装为可反复重试的 502。窗口增大可能增加内存占用。

Ollama 的 `thinking`、兼容服务的 `reasoning_content` / `reasoning` 转换为独立思考流，正文、工具调用、用量和历史继续使用统一会话协议。引导队列、压缩状态、知识库引用与混排渲染沿用现有功能；实际模型的格式遵循和工具调用能力取决于模型本身。

会话、笔记整理与资料库分析使用同一来源目录：已登录账号、已配置 API 接入和本地服务。会话中的本地模型列表读取服务真实发布的完整目录，不使用 Codex 内置模型列表；笔记与资料库保留每个模型的接入来源及完整模型名，避免相同名称或含冒号的模型串用。休眠、未登录或读取失败的账号不会伪装成可用模型。CLI 的思考强度仅使用目录实际返回的选项，本地服务未发布此信息时不显示虚构档位。

验证：`npx tsx --experimental-sqlite --import ./tests/setup.ts --test tests/localModels.test.ts tests/knowledgeModelSources.test.ts`（在 `apps/pc-agent`），真实 Codex 与本地接口夹具联调用 `tests/localModels.integration.ts`；浏览器适配检查为根目录的 `node --test scripts/tests/local-model-ui.test.mjs`。实际 Ollama 模型的推理质量、显存需求和工具调用能力须在部署后验证。

真实 Ollama 对话测试：设置 `OLLAMA_TEST_BASE_URL=http://127.0.0.1:11434/v1`，可用 `OLLAMA_TEST_MODEL` 指定模型，然后运行 `tests/localOllama.integration.ts`。测试使用隔离临时目录与正式配置，通过真实 Codex app-server 验证思考流及正文；本机 `qwen3.5:4b` 已通过此项验证。
