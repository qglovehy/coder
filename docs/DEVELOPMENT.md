# Development

沿用 `apps/mobile`、`apps/pc-agent`、`packages/protocol` 和 `apps/relay-server` 结构。移动端使用标准 uni-app Vue 3 H5 工程，src 下包含 App、main、pages 与 manifest。

- 视图组件仅接收 props、发出用户操作，不解析 WebSocket 或原始 Codex RPC。
- composables 协调状态，services 处理通信，Pinia store 处理共享业务数据。
- 具名函数、方法及构造函数具有 JSDoc；全部入参具有说明，使用 `scripts/check-comments.mjs` 检查。
- 条件和循环始终使用大括号，逻辑块、返回和调用前保留空行。
- DOM 同级主要区块间保留空行，优先使用 flex。
- 所有文件使用 UTF-8，避免通过 PowerShell 正则拼接源码。
- TypeScript 使用 strict，禁止显式 any；原始 Codex 数据结构仅在电脑端维护。
- SCSS 和源码使用 Prettier；ESLint 使用 flat config，旧空配置已移除。

`npm run typecheck` 验证移动端及电脑代理类型；`npm run lint` 验证 ESLint 规则和函数文档；`npm run format:check` 验证格式。按照要求不执行静态构建。

电脑代理集成测试通过真实 WebSocket + 内存 Codex 边界验证认证、项目隔离、流式订阅、重复提交、审批、额度和恢复。它不消耗模型额度。实际 H5 页面另行连接本机 Codex 验证真实对话。

`ProjectDiscovery` 用 `thread/list` 分页发现电脑目录，明确包含 app-server 来源和所有模型提供方；并发扫描复用同一个 Promise，短期重连复用 30 秒缓存，手动刷新强制重新发现。重复游标报错，单次最多 500 页，避免无限分页。`ProjectRegistry` 按系统路径规则去重并原子保存手机添加的目录；`DirectoryBrowser` 只列一层目录，每页 100 项。新增测试覆盖跨页发现、桌面名称回退、并发合并、重复游标、目录校验、持久化重载及目录分页。

移动端状态测试验证完成事件与流式增量的合并、跨会话隔离，以及单额度桶推送保留其他额度桶。

长会话测试覆盖 2000 条历史任务及 20000 次增量，验证缓存更新的响应式行为及完成事件后的缓存失效。项目加载每批最多四个请求，额度刷新去重，重连只有一个退避定时器，流式 RAF 配合 80ms 超时防止后台队列积压；网关积压超过 4MB 时断开慢连接，客户端重新同步。

聊天区按单条消息做动态高度虚拟滚动，只挂载视口及上下 600px 内的消息；单轮任务中的大量工具记录也会被卸载。`VirtualList.vue` 负责滚动、尺寸观察及阅读位置补偿，`virtualLayout.ts` 使用前缀和树实现 O(log n) 定位与高度更新，消息结构改变时才重建索引。折叠工具正文按需挂载，关闭动画结束后释放；展开状态由聊天视图按消息标识保存。宽度变化时清除失效高度，重新测量已挂载消息。新增测试覆盖一万条消息、动态高度、定位边界、新增消息及宽度重置；状态处理测试不代表真实设备帧率。

协议以当前安装的 Codex CLI schema 为准：`codex app-server generate-json-schema --out <临时目录>`。官方文档负责解释生命周期，安装版本的 schema 负责确定请求字段与枚举。
