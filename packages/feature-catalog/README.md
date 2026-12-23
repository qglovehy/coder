# CodeR 功能清单

独立的 TypeScript 包。导入时不会注册功能、连接电脑或改动界面。工作区显式注册操作。每个工作区创建独立实例。

## 接入方式

1. 用 `createFeatureCatalog(host)` 创建清单。宿主提供当前工作区版本 `scope`、可用性检查 `allowed` 和用户确认 `confirm`。
2. 调用 `register(说明, 执行函数)` 注册一个业务操作。多个按钮与小R可以共用原有业务函数。返回的清理函数用于解绑。重复标识会报错。
3. 小R按客户端版本读取完整功能说明，由模型根据用户目标选择。需要实现搜索框时可用 `list(关键词)`。目录包含用途、使用场景、参数说明、影响和示例。不要在说明和示例中填写真实凭据或用户数据。
4. 宿主将模型返回的单个 JSON 对象传给 `prepare({ id, args })`。此时只检查参数和权限。宿主调用返回对象的 `execute()` 才会进入确认和执行流程。执行函数返回可序列化的结果，业务失败应抛出错误。

## 小R的工作区操作

共享定义放在 [workspace.ts](src/workspace.ts)。新增操作时，补全名称、用途、场景、影响、参数和示例，再在 [客户端](../../apps/mobile/src/services/assistantWorkspace.ts) 绑定实际执行函数。新增功能先在这里登记并绑定。旧版客户端仍按协议版本提供原有能力。原按钮保持原有调用方式。

- 新聊天、项目新会话与侧栏一致，首次发送时保存。打开与归档支持项目名和会话标题关键词。有多个结果时进行选择。
- 用户要求打开并修改已有项目时，可在 `project.task.project` 传完整路径。项目未在列表中时先检查路径，文件夹存在则加入项目列表并继续，新会话在首次提交时保存；路径不存在时提示检查，不创建空文件夹。明确要求新建项目时才用 `project.add`。添加项目目录时，绝对路径优先。路径末级不存在时尝试新建，父目录须存在。只有盘符时在盘下新建，未给位置时使用连接电脑的用户目录，Docker 使用项目挂载目录。同名文件夹不会被覆盖。
- 导出整库 ZIP。导入时选择 CodeR 备份文件，确认替换后先备份再恢复。笔记使用现有知识库分类字段 section，记录正文时一并创建或复用分类。
- 版本 2 支持 `agent.create`、`agent.update`、`project.task`，分工与交接见 [小R团队](../agent-team/README.md)。版本 1 仍只提供原有八项。
- 技能支持 `skill.list`、`skill.read`、`skill.create`、`skill.update`、`skill.delete`。共用设置页的查询、读写、来源权限和文件版本检查。删除会将整个技能目录移入回收目录。
- 版本 3 增加 `model.switch`。版本 4 增加 `thread.status`、`thread.send`、`thread.knowledge`、`thread.compact`、`agent.switch`、`settings.read`、`settings.update`、`settings.open`。可修改字段在 [settings.ts](src/settings.ts)，一次只提交一组，凭据走原设置页。
- 版本 4 的首个 `project.task` 可设定目标会话的知识库开关。每步可通过 `skill` 选用已有技能，缺少时在任务前列出引用的 `skill.create`。电脑代理使用同一套技能服务保存并读回，再将技能交给执行会话。
- 版本 5 增加只读的 `project.list`，使用与项目菜单相同的目录服务。独立电脑任务可把 `project.task` 的项目设为 `assistant-workspace`，由代理在小R工作目录创建执行会话。
- 版本 6 增加 `thread.stop`，按项目和会话名称或 ID 定位目标，重新读取活动任务后发送停止请求。小R仅在用户明确要求时停止目标会话。
- 版本 10 增加 `thread.permission`，小R派发任务时可在确认卡选择完全访问或操作前询问，默认完全访问。确认后先保存到目标会话，再启动任务。用户也可通过此功能修改当前会话权限。
- 版本 14 增加 `project.remove`。小R和侧栏共用移除确认与项目服务，确认后从项目列表移除目录，保留电脑文件和历史会话。
- 执行会话主动回报进展和异常。小R需要纠偏时，电脑代理使用清单里的 `turn.steer` 引导原轮，会话和轮次由当前分工确定。
- 日常自动执行、额度判断、备选模型顺序、上下文阈值和经验提取集中在 [automation.ts](src/automation.ts)。未加入自动执行范围的功能需确认。项目中断续跑复用会话模型切换，经验复用 `note.add`。新增清单项须补充公开示例和自动执行权限测试。
- 模型在规划每一步 `project.task` 和 `thread.send` 时按实际影响填写 `confirm`。只查询资料和核对来源可以填 `false`，付费、对外发布或影响不明时填 `true`。任何一步要求确认都暂停整组派发。功能权限和命令检查仍生效。缺少该字段的旧计划及运行中引导保留保守检查。
- 客户端声明兼容版本后，代理才向模型提供清单。每次返回一项提议或一组项目分工。自动领取或用户在原工作区确认后，代理先记录操作正在执行，阻止重复领取。十分钟内未确认或切换工作区后需重新发起。断线时先检查实际结果。
- 浏览器验收使用临时电脑代理、临时备份目录和固定模型回复。启动 H5 开发服务器后，设置 TEST_H5_URL 和 TEST_CHROME，在仓库根目录运行 `node_modules/.bin/tsx.cmd --import ./apps/pc-agent/tests/setup.ts --test scripts/tests/assistant-workspace.integration.mjs`。

## 注册示例

以下示例只说明接口，未注册到 CodeR。测试中的完整用例见 [catalog.test.ts](tests/catalog.test.ts)。

```ts
const unbind = catalog.register(
  {
    id: 'demo.select',
    title: '选择示例',
    purpose: '切换预览内容',
    scenario: '需要查看另一条示例时使用',
    effect: 'change',
    parameters: {
      id: { type: 'string', description: '示例编号', maxLength: 64 },
    },
    example: { id: 'demo-1' },
  },
  ({ id }) => preview.select(id),
)

const plan = catalog.prepare({ id: 'demo.select', args: { id: 'demo-1' } })
const result = await plan.execute()
unbind()
```

参数支持非空字符串、枚举、有限数值和布尔值。可配置可选参数、长度和数值范围。注册时会用同一套规则验证示例。无参数时传空对象。

## 宿主职责

- `scope()` 返回本地版本标识，断开时返回 null。账号、电脑、项目或目标会话切换时更换版本，即使切回原会话也要更新。请求模型前记录版本，响应到达后先核对，再调用 prepare。
- `allowed` 在列出功能时只收到说明，执行前还会收到实际参数。需要核对目标归属和可用状态。服务端继续执行原有权限检查与版本校验。
- 只读功能用 `read`，修改用 `change`，删除等不可逆操作用 `destructive`。后两类都经过宿主授权。日常操作由已登记的策略判断，其余须展示参数和后果并由用户确认，执行前再次检查权限及工作区。模型无法通过传参自行确认。
- 同一个计划只能执行一次，包括取消和失败的情形。跨设备、重连或网络重试应由业务端按请求编号去重。不要自动重试结果未知的写操作。异步业务函数仍需校验响应归属。
- 只把必要的执行结果交给模型。具体业务约束由原有业务函数负责。

## 验证

在仓库根目录执行 `npm run typecheck -w @coder/feature-catalog` 和 `npm test -w @coder/feature-catalog`。
