# Claude CLI

在「设置 → 电脑 → CLI 工具」点击 Claude CLI 的「下载」。下载由电脑代理执行并校验版本，完成后 CLI 切换菜单会显示 Claude。已安装并可被电脑代理找到的 Claude Code 可以直接使用。安装 CodeR 或更新程序时不会下载 Claude CLI。

Claude 和 Codex 共用连接地址和口令。Claude 的账号与原生会话保存在私有配置的 `cli/claude`，代理会话数据在 `agent/claude`。在 Claude 工作区按提示登录即可。开发环境也可以运行 `npm run claude:login` 为该独立目录登录。

可在 `agent.claude.env` 中通过 `CLAUDE_BIN` 指定已有的 Claude 原生程序或 `cli.js`，详见 `apps/pc-agent/.env.claude.example`。主代理按需启动 Claude 子服务，内部端口可通过主配置中的 `CLAUDE_MANAGED_PORT` 调整。

运行 `npm run test:claude --workspace pc-agent` 可验证 WebSocket 和 CLI 协议。测试使用独立目录和模拟 CLI 子进程。
