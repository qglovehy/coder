# Architecture

## RAG 数据源

RAG 在独立工作区包 `packages/rag` 中。知识库和 Soul 记忆从 `@coder/rag` 接入，通过 `RagSource` 提供可读原件、稳定标识和独立索引目录。各来源管理原件导入、权限、保存和保留规则。私有或易变的数据源可提供 `original`，供引擎在返回检索结果前复核原件。

`RagIndex` 统一执行资料指纹校验、切片、向量化、SQLite 向量和全文索引、增量更新与删除、混合召回和三轮重排。前两轮按问题相关性选出候选，再结合上下文和内容覆盖排序。第三轮检查关键词、编号或语义匹配证据，相关证据不足时减少引用。CodeR 通过 `RagEmbedding` 注入本地 E5。新增资料类型可以提供自己的 `kind` 和可选 `tags`。标签统一规范化后参与向量和全文索引。原件变更成功后，通过稳定标识调用 `RagIndex.invalidate()`。

## 组件关系

```text
uni-app H5
  pages/workspace/components   纯视图组件和用户操作
  composables/useWorkspace    页面业务协调
  composables/useCliCatalog   接入活动、登录状态和模型目录查询
  store/index                 Pinia 初始化与共享状态统一入口
  store                       偏好、工作区、草稿、API 接入、项目、会话、审批、额度
  store/storage,persistence   跨端本机存储、字段白名单、存档校验与错误状态
  services/transport          认证、请求匹配、重连和事件订阅
             │ WebSocket / RemoteMessage
PC Agent
  websocket/AgentGateway      认证、心跳、请求响应、按会话广播
  services/AgentRuntime       会话范围、任务锁、审批及事件分流
  services/UnifiedWorkspace   跨 CLI 的逻辑会话调度与历史合并
  services/WorkspaceProtocol  统一标识与原生协议之间的转换和归属校验
  handlers                    项目、会话和任务处理
  project/ProjectRegistry     项目标识 → 电脑目录白名单
  codex/CodexAdapter          Codex 协议与业务 DTO 转换
  codex/CodexRpcClient        stdio RPC、超时和服务器请求
  codex/CodexProcess          进程生命周期和 UTF-8 流解析
             │ stdio JSON-RPC
codex app-server
```

共享手机协议在 `packages/protocol/src/remote.ts`，原始 Codex 类型仅存在于电脑代理的 `codex/types.ts`。

主入口在原生运行时上增加 `UnifiedWorkspace` 和 `WorkspaceHistory`：项目由主代理统一维护，逻辑聊天映射到各 CLI/API 的原生会话段；`ProviderGateway` 负责连接与执行来源路由，`UnifiedWorkspace` 负责逻辑会话调度。每段使用独立内部订阅，手机断线后仍保存流式结果。额度跟随当前聊天的执行选择，模型下拉通过只读目录接口汇总已登录 CLI 和 API 的真实模型。工具权限在新任务执行前同步到原生会话。直接连接独立 CLI 代理时沿用原有协议。完整迁移与接力边界见 [统一项目与会话](unified-workspace.md)。

`WorkspaceProtocol` 集中转换任务、活动任务、消息及附件标识，并在反向提交任务前校验来源。队列条目 ID 保持原值，编辑和排序不携带无关任务 ID。该模块不管理连接、任务锁或持久化；附件归属转换由历史层注入，避免协议转换依赖完整工作区服务。

`useWorkspace` 负责连接、会话、草稿和执行选择的协调。`useCliCatalog` 独立负责接入活动与模型目录的只读请求、登录状态同步、请求去重和迟到响应隔离，通过上下文与请求函数接入工作区，不自行建立连接或改变会话。页面继续使用工作区公开的方法，目录查询不会生成第二套全局状态管理。共享的 `CliProvider` 类型直接从协议包导入，下层服务不通过网关或界面工具模块反向引用类型。

现阶段主要维护热点仍是 `useWorkspace`、`AgentRuntime`、`UnifiedWorkspace` 和会话 Store：这些模块包含较多业务协调，但不因文件长度机械拆分。后续按连接恢复、任务提交和历史发现等独立任务逐步拆出有明确输入输出、可单独验证的模块；保持现有协议、持久化格式和 CLI 兼容边界。

移动端跨层源码导入使用 `@/…`，指向 `apps/mobile/src`，Vite 和 TypeScript 保持同一配置。同目录及相邻目录可继续使用相对路径。共享协议通过 `@coder/protocol/remote`、`@coder/protocol/attachments` 等包子路径导入，移动端和电脑代理都声明本地 `file:../../packages/protocol` 依赖；包导出直接指向 TypeScript 源码，开发和测试不需要先构建协议包。移动端测试显式读取自身 tsconfig，组件测试替身同时支持相对路径和 `@/`。

公网连接经过 `apps/relay-server`。电脑的 `RelayBridge` 主动建立 `/agent/<deviceId>` 连接，手机连接 `/ws/<deviceId>`。中转为每部手机分配独立通道，桥接到原有本地 `AgentGateway`，沿用电脑口令认证、任务锁和会话订阅隔离。中转不启动 Codex、不读电脑目录，也不保存会话数据。

中转在 WebSocket 升级前通过 Authorization 头校验电脑注册密钥，再确认注册帧；手机业务口令仍在电脑校验。地址集中配置在 `config/remote.json`，密钥通过环境变量提供。中转断线关闭旧手机连接，电脑退避重连，不重放旧任务。服务器使用单实例，宝塔 Nginx 将 80/443 端口的 WebSocket 路径转到本机 8788。

认证口令通过建立连接后的首条业务消息发送，不放在 URL 中。用户提交的连接地址和口令保存在本机偏好配置，重新进入时自动连接；明确口令错误会显示连接弹窗供修改。后续响应带 requestId；事件只广播到已认证且订阅该会话的连接。任务启动使用会话锁避免同一会话并发提交。

项目路径只在电脑端解析。线程恢复先读取会话目录并验证其所属项目。执行项中的命令和 diff 原文可能自然包含文件路径，但 UI 不用这些路径作为远程请求参数。

断线后保留电脑任务；手机重连读取历史、未完成任务和待审批操作。任务提交超时或断线时，不能据此推断电脑没有接受请求，所以绝不自动重发。

手机返回前台、关闭附件选择器或网络恢复时，合并检查连接。已连接时用 `device.status` 做 5 秒只读探测，失效或已断开时立即重连；后续失败按 1、2、4、8、15 秒退避重试。原生 `error` 不依赖 `close` 回调就能恢复，认证网络超时继续重试，明确口令错误与主动断开停止重连。新请求等待认证及前台恢复完成后才发送；已经发送但未确认的操作不会自动重发，切换电脑时旧请求不会发到新电脑。

额度读取与模型读取独立于会话功能，额度不可用不阻止发送任务。单桶主动推送按桶合并，多桶读取更新整个快照，缺失窗口字段保持不可用。读取期间已经收到更新的推送时，迟到响应或错误不覆盖当前状态。

`ModelControls.vue` 负责模型目录、Fast、重置与滑块交互，连续滑动位置仅在组件中预览，松手后发出真实强度。`useModelSettings` 管理目录校验和偏好持久化，`services/modelSettings` 提供默认值及强度排序。Fast 随普通发送与队列传给电脑；执行中引导不更改已启动任务的模型和速度。

`CodexAdapter` 合并并发模型读取并缓存 30 秒，分页限制 20 页且拒绝重复游标。真实模型目录中的服务档位转为业务协议的可选 `fastServiceTier`；开启 Fast 时用 `serviceTierForTurn` 传给 CLI，关闭时传 `default`，旧客户端未传开关时保持原行为。

`CodexProcess` 使用 `JsonLineBuffer` 解析分块标准输出，仅扫描新分块、完整行到达后才拼接。单行超过 64 Mi 字符时停止异常子进程并清理待响应请求；标准输入错误也会转为离线状态，避免管道错误成为未捕获异常。
