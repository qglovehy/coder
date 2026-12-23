# CodeR 与桌面 Codex 技能

在 CodeR 会话中创建的用户技能默认保存在 `~/.coder/skills/<技能名>/SKILL.md`。Codex 三个账号及 Codex 类型的 API Key 接入共用这个目录，各接入的凭据、配置与会话仍保存在自己的 `CODEX_HOME`。项目专用技能可以显式保存到项目目录。

在「设置 → 技能」可搜索和查看共享技能与桌面 Codex 技能。新增技能进入 CodeR 共享目录，共享技能和桌面 Codex 的普通用户技能可编辑。系统和插件技能可查看。删除操作会把技能目录移到原技能根目录旁的 `skills-trash`，随附文件一并保留。

Claude、Gemini、Grok、Deep Code 和 API Key 接入的技能菜单同时展示当前项目主 Codex 有权读取的技能。CodeR 在发送任务时提供技能名称、使用说明和原文件路径，CLI 可按需读取对应的 `SKILL.md`。当前项目的专属技能只在该项目共享。主 Codex 目录暂时不可用时，CodeR 继续提供共享目录里的用户技能。

原先保存在 `~/.coder/cli/<账号>/skills` 的技能仍由原接入读取，历史消息中的路径继续有效。要在所有接入使用其中某个技能，可以把含 `SKILL.md` 和随附资源的整个技能文件夹复制到 `~/.coder/skills`。

CodeR 初始化时通过原生 `skills/list` 读取桌面 Codex 的全局技能。源目录使用 `CODER_DESKTOP_HOME`，默认是 `~/.codex`。读取范围包括用户技能、兼容位置、系统技能及已经安装的插件技能。

扫描进程只执行初始化和技能查询，不发送模型任务、登录、退出、配置修改或数据库命令。代理账号、API Key 和历史继续使用原有独立目录。技能正文、脚本和资源保留原位置，不复制到源码或代理账号目录，也不覆盖同名技能文件。

目录按真实技能路径合并，保留插件命名空间、说明、禁用状态和扫描错误。同名但不同路径的技能继续分别保留。共享目录与已启用的桌面技能目录通过原生 `skills/extraRoots/set` 注册到各接入。项目技能由当前项目单独发现。

Codex 三个账号和 Codex 类型的 API Key 接入使用同一逻辑。打开会话框 `/` 菜单时刷新当前账号和项目的技能。新增的共享技能由运行中的 Codex 原生发现。已有桌面技能文件被编辑或删除后，下一次技能查询会刷新桌面目录。可以输入 `/frontend-code-zip`、`/前端源码` 等关键字，选择后插入原 `SKILL.md` 的显式引用。搜索同时匹配原始名称、原始说明和本地化文案。

扫描失败会在技能菜单显示错误，仍保留代理已有目录；额外目录注册失败时，不把新桌面技能标为可执行。已存入队列的显式引用继续由执行时的技能目录校验，不绕过禁用和项目归属。

验证：

```powershell
npx tsx --import ./apps/pc-agent/tests/setup.ts --test apps/pc-agent/tests/desktopSkills.test.ts apps/pc-agent/tests/agent.test.ts
npx tsx --tsconfig apps/mobile/tsconfig.json --test apps/mobile/tests/skillSearch.test.ts
```

本机安装 Codex CLI 后，可额外验证真实桌面扫描与临时独立代理的完整合并；该验证不调用模型：

```powershell
npx tsx --test apps/pc-agent/tests/desktopSkills.integration.ts
```

更新并重启电脑代理后，在 CodeR 中创建用户技能，切换 Codex 账号或 API Key 接入并打开 `/` 菜单，核对技能路径指向 `~/.coder/skills`。桌面技能应能在同一个菜单中找到，并保留原始路径。

原生规则与接口：[Codex 技能位置](https://developers.openai.com/codex/skills)、[App Server 技能目录及额外扫描目录](https://developers.openai.com/codex/app-server)。
