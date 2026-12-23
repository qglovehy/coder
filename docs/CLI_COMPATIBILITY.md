# CLI 支持范围

| 接入                    | 实现                  | 授权             |
| ----------------------- | --------------------- | ---------------- |
| Codex / Codex2 / Codex3 | Codex 原生协议        | 浏览器授权       |
| Deep Code               | Deep Code 适配器      | DeepSeek API Key |
| Claude                  | Claude CLI 流式适配器 | 官方 Claude 账号 |
| Grok                    | 通用 ACP 适配器       | 官方设备授权     |
| Codex API               | 独立 Codex 子进程     | 独立 API Key     |
| DeepSeek API            | 独立 Deep Code 子进程 | 独立 API Key     |

所有安装入口均不检测、下载或安装 Git。CLI 原生能力按实际返回的能力声明展示，不补造模型、推理档位或压缩能力。

共享 ACP 仅供 Grok 使用；Deep Code 保留自己的适配器。前端、子服务目录、版本更新和安装器使用同一组支持范围。

验证包含 `retiredProviders.test.ts`、`grokSessions.test.ts`、`deepseek.test.ts`、`unifiedWorkspace.test.ts`，以及安装器、代理与分平台交付回归。
