# 状态管理

`index.ts` 是应用统一入口，`main.ts` 仅调用 `createApplicationPinia()` 注册一次 Pinia 与持久化插件。已有模块按业务划分，避免重复创建另一套 `stores` 目录或在组件中建立独立的共享状态。

| 模块                       | 职责                                             | 持久化                             |
| -------------------------- | ------------------------------------------------ | ---------------------------------- |
| `preferences.ts`           | 连接、主题、项目折叠、按会话及接入保存的模型设置 | 本机 `coder:preferences:v1`        |
| `composer.ts`              | 草稿、待发送内容与附件文件引用的完整存档         | 本机 `coder:composer-drafts:v1`    |
| `workspace.ts`             | 当前工作区、执行接入能力、编辑框和请求状态       | 内存，草稿通过 composer 提交       |
| `apiConnections.ts`        | 当前电脑的公开接入列表、版本、请求与事件订阅     | 内存，配置与 Key 保存在电脑端      |
| `project.ts` / `thread.ts` | 项目分组、当前会话、流式内容与队列快照           | 电脑端为完整历史权威来源           |
| `usage.ts` / `approval.ts` | 真实额度与当前审批                               | 内存，切换接入或恢复连接后重新同步 |
| `appLock.ts`               | 本机应用锁及认证                                 | 原有独立锁存档，验证成功后才写入   |
| `persistence.ts`           | 持久化插件与集中错误状态                         | 不持久化自身                       |

`storage.ts` 提供统一的文本适配器、JSON 校验读写和存储键。使用 uni-app Storage：H5 底层为 localStorage，App 和小程序使用各自原生存储。附件二进制仍使用现有文件或 IndexedDB 存储，不进入 localStorage。

持久化插件只处理显式登记的 Store，保存前按白名单规范化。运行标记、流式正文、API 表单 Key 和临时能力目录不会被整体序列化。损坏存档保留原文并通过 `usePersistenceStore().errors` 报告；草稿写入确认成功后才更新共享存档和清理附件。`plugins/persist.ts` 仅保留旧导入路径兼容。

composable 负责视图生命周期、网络协调、异步版本校验和局部预览，不再各自维护独立的 API 列表或持久化入口。多个 API 视图复用同一 Store、同一刷新请求和同一事件订阅。

普通会话统一展示最近 80 轮，常量在 `@coder/protocol/thread` 的 `CONVERSATION_HISTORY_LIMIT`。归档和电脑端完整导出保留全部历史，跨 CLI 接力从电脑端完整记录生成。清理浏览器站点数据不会删除电脑端聊天历史。
