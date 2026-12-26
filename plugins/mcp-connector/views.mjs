import { connectionConfig } from './config.mjs'
import { supportsAutomation } from './automation.mjs'
import { repairActions } from './repair-policy.mjs'

/** Render portable views without returning saved credentials.
 * @param servers Saved services.
 * @param connections Live connections.
 * @param page Current conversation page.
 * @param unseal Host credential decoder.
 * @param projectId 当前已授权会话所属项目。
 * @param automationStatus 各后台监听的最近状态。
 * @param projectName 当前项目的显示名称。
 * @param projects 用于显示绑定名称的项目列表。
 * @param drawer 是否显示独立 MCP 抽屉。
 */
export function connectionView(
  servers,
  connections,
  page,
  unseal,
  projectId,
  automationStatus = new Map(),
  projectName,
  projects = [],
  drawer = false,
) {
  /** 获取对应服务，拒绝失效的界面操作。
   * @param id 持久化服务标识。
   */
  function serverById(id) {
    const server = servers.find((entry) => entry.id === id)

    if (!server) {
      throw new Error('服务已移除，请刷新后重试')
    }

    return server
  }

  /** 构造短字段，已有敏感配置留空表示保留，不向前端返回旧值。
   * @param page 正在添加或编辑的页面。
   */
  function form(page) {
    const server = page.id ? serverById(page.id) : undefined
    const config = server
      ? connectionConfig(unseal(server.connection))
      : undefined
    const type = config?.type || page.type
    const keep = server ? '（留空保留）' : ''
    const fields = [
      {
        key: 'name',
        label: '名称',
        type: 'text',
        required: true,
        value: server?.name || '',
      },
    ]

    if (type === 'stdio') {
      fields.push(
        {
          key: 'command',
          label: '启动命令' + keep,
          type: 'text',
          required: !server,
        },
        { key: 'args', label: '参数 JSON 数组' + keep, type: 'textarea' },
        { key: 'env', label: '环境变量 JSON' + keep, type: 'secret' },
        { key: 'cwd', label: '工作目录' + keep, type: 'text' },
      )
    } else {
      fields.push(
        {
          key: 'url',
          label: '服务地址' + keep,
          type: 'text',
          required: !server,
        },
        { key: 'token', label: 'Bearer 令牌' + keep, type: 'secret' },
        { key: 'headers', label: '其他请求头 JSON' + keep, type: 'secret' },
      )
    }

    fields.push({
      key: 'timeoutSeconds',
      label: '调用超时（秒）',
      type: 'text',
      value: String(config?.timeoutSeconds || 180),
    })

    return {
      title: server
        ? '编辑 ' + server.name
        : type === 'stdio'
          ? '添加 stdio 服务'
          : type === 'sse'
            ? '添加 SSE 服务'
            : '添加 HTTP 服务',
      fields,
      actions: [
        { id: 'save', label: '保存并连接', input: { id: page.id, type } },
        {
          id: drawer && server ? 'tools' : 'home',
          label: server ? '取消' : '重新选择方式',
          submitForm: false,
          ...(drawer && server && { input: { id: server.id } }),
        },
      ],
    }
  }

  /** 构造已展开应用的工具列表，保留搜索、分页与启停操作。
   * @param server 当前展开的 MCP 应用。
   * @param state 应用的实时连接状态。
   */
  function toolList(server, state) {
    const tools = (state?.tools || []).filter((tool) =>
      (tool.name + ' ' + (tool.description || ''))
        .toLowerCase()
        .includes(page.query || ''),
    )
    const count = Math.max(1, Math.ceil(tools.length / 30))
    const current = Math.min(page.page || 0, count - 1)

    return {
      formLayout: 'inline',
      fields: [
        {
          key: 'query',
          label: '搜索工具',
          type: 'text',
          value: page.query || '',
        },
      ],
      actions: [
        { id: 'tools', label: '搜索', input: { id: server.id } },
        ...(current > 0
          ? [
              {
                id: 'tools-prev',
                label: '上一页',
                submitForm: false,
                input: { id: server.id, page: current - 1, query: page.query },
              },
            ]
          : []),
        ...(current < count - 1
          ? [
              {
                id: 'tools-next',
                label: '下一页',
                submitForm: false,
                input: { id: server.id, page: current + 1, query: page.query },
              },
            ]
          : []),
      ],
      cards: tools.length
        ? tools.slice(current * 30, (current + 1) * 30).map((tool) => {
            const description = tool.description || ''
            const disabled = server.disabledTools.includes(tool.name)
            const assistantRead = server.assistantReadTools?.includes(tool.name)

            return {
              id: tool.name,
              title: tool.name,
              text:
                description.length > 2000
                  ? description.slice(0, 2000) + '…'
                  : description,
              status: disabled ? '已停用' : '已启用',
              actionsAlign: 'heading',
              actions: [
                {
                  id: 'toggle-tool',
                  label: disabled ? '启用' : '停用',
                  input: { id: server.id, tool: tool.name, enabled: disabled },
                },
                ...(!disabled &&
                tool.annotations?.readOnlyHint === undefined &&
                tool.annotations?.destructiveHint !== true
                  ? [
                      {
                        id: 'toggle-assistant-read',
                        label: assistantRead
                          ? '撤销助手只读授权'
                          : '允许助手只读调用',
                        input: {
                          id: server.id,
                          tool: tool.name,
                          enabled: !assistantRead,
                        },
                      },
                    ]
                  : []),
              ],
            }
          })
        : [
            {
              id: 'empty',
              title: !server.enabled
                ? '服务已停用'
                : state?.status === 'ready'
                  ? page.query
                    ? '没有匹配的工具'
                    : '暂无工具'
                  : '服务尚未连接',
              error: state?.error,
            },
          ],
    }
  }

  /** 按会话展示连接、编辑和工具管理；不将配置密文解密到卡片。
   */
  function view() {
    if (page.kind === 'form') {
      return form(page)
    }

    if (page.kind === 'import') {
      return {
        title: '导入 MCP 配置',
        fields: [
          {
            key: 'json',
            label: 'mcpServers JSON',
            type: 'textarea',
            required: true,
          },
        ],
        actions: [
          { id: 'import', label: '导入并连接' },
          { id: 'home', label: '重新选择方式', submitForm: false },
        ],
      }
    }

    if (page.kind === 'confirm') {
      const server = serverById(page.id)

      return {
        title: page.action === 'remove' ? '删除服务' : '清除认证',
        cards: [{ id: server.id, title: server.name }],
        actions: [
          {
            id: page.action,
            label: '确认' + (page.action === 'remove' ? '删除' : '清除'),
            input: { id: server.id, confirmed: true },
          },
          { id: 'home', label: '取消' },
        ],
      }
    }

    if (page.kind === 'automation' || page.kind === 'repair-settings') {
      const enabling = page.kind === 'automation'
      const server = enabling ? serverById(page.id) : undefined

      return {
        title: enabling ? '启用自动修复' : '修复设置',
        fields: [
          {
            key: 'instructions',
            label: '修复指令',
            type: 'textarea',
            value: page.policy.instructions,
          },
          ...repairActions.flatMap(
            ({ key, label, commandKey, turnOffSwitches }) => [
              {
                key,
                label,
                type: 'switch',
                value: String(page.policy[key] === true),
                turnOffSwitches,
              },
              ...(commandKey
                ? [
                    {
                      key: commandKey,
                      label: label + '命令',
                      type: 'text',
                      placeholder: '留空由 AI 查找',
                      visibleWithSwitches: [key],
                      value: page.policy[commandKey] || '',
                    },
                  ]
                : []),
            ],
          ),
        ],
        cards: [
          {
            id: 'repair-project',
            title: projectName || '当前项目',
            text: server
              ? '连接「' +
                server.name +
                '」收到异常时，将为该项目创建修复会话。'
              : '设置从下一次创建修复会话时生效。',
          },
        ],
        actions: [
          {
            id: enabling ? 'enable-automation' : 'save-repair-settings',
            label: enabling ? '保存并启用' : '保存设置',
            input: server ? { id: server.id } : undefined,
          },
          { id: 'home', label: '取消', submitForm: false },
        ],
      }
    }

    const home = {
      title: 'MCP 连接',
      actions: [
        { id: 'add-http', label: '添加 HTTP', input: { type: 'http' } },
        { id: 'add-stdio', label: '添加 stdio', input: { type: 'stdio' } },
        { id: 'import-page', label: '导入配置' },
        { id: 'add-sse', label: '添加 SSE', input: { type: 'sse' } },
        ...(projectId && projectId !== 'general-chat'
          ? [{ id: 'repair-settings', label: '修复设置' }]
          : []),
      ],
      cards: servers.length
        ? servers.map((server) => {
            const connection = connections.get(server.id)
            const state = connection?.state
            const expanded = page.kind === 'tools' && page.id === server.id
            const enabledTools = (state?.tools || []).filter(
              (tool) => !server.disabledTools.includes(tool.name),
            ).length
            const boundHere =
              server.automation?.projectId === projectId && Boolean(projectId)
            const boundProject =
              server.automation &&
              projects.find(
                (project) => project.id === server.automation.projectId,
              )
            const canEnable =
              projectId &&
              projectId !== 'general-chat' &&
              !server.automation &&
              supportsAutomation(server, connection)
            const retryError =
              boundHere && automationStatus.get(server.id)?.error

            return {
              id: server.id,
              title: server.name,
              status: !server.enabled
                ? '已停用'
                : state?.status === 'ready'
                  ? '已连接 · ' + enabledTools + ' 个工具'
                  : state?.status === 'error'
                    ? '连接失败'
                    : '连接中',
              text: server.automation
                ? !boundHere
                  ? boundProject
                    ? `自动修复已绑定到「${boundProject.name}」`
                    : '自动修复已绑定其他项目'
                  : !server.enabled || !supportsAutomation(server, connection)
                    ? '自动修复等待服务或异常查询工具恢复'
                    : retryError
                      ? '自动修复等待重试'
                      : server.automation.threadId
                        ? '正在监听 · 已创建修复会话'
                        : '正在监听异常'
                : undefined,
              error: server.enabled ? retryError || state?.error : '',
              actionsAlign: 'end',
              disclosure: drawer
                ? {
                    action: {
                      id: 'tools',
                      label: '查看接入',
                      input: { id: server.id },
                      submitForm: false,
                    },
                  }
                : server.enabled
                  ? {
                      action: {
                        id: expanded ? 'home' : 'tools',
                        label: expanded ? '收起工具' : '展开工具',
                        input: { id: server.id },
                      },
                      content: expanded ? toolList(server, state) : undefined,
                    }
                  : undefined,
              actions: [
                {
                  id: 'toggle',
                  label: server.enabled ? '停用' : '启用',
                  input: { id: server.id, enabled: !server.enabled },
                },
                ...(server.enabled
                  ? [
                      {
                        id: 'reconnect',
                        label: '重连',
                        input: { id: server.id },
                      },
                    ]
                  : []),
                { id: 'edit', label: '编辑', input: { id: server.id } },
                ...(boundHere || canEnable
                  ? [
                      {
                        id: boundHere
                          ? 'disable-automation'
                          : 'automation-page',
                        label: boundHere ? '关闭自动修复' : '自动修复',
                        input: { id: server.id },
                      },
                    ]
                  : []),
                {
                  id: 'clear-auth',
                  label: '清除认证',
                  input: { id: server.id },
                },
                { id: 'remove', label: '删除', input: { id: server.id } },
              ],
            }
          })
        : [{ id: 'empty', title: '暂无 MCP 服务' }],
    }

    if (!drawer) {
      return home
    }
    const server =
      page.kind === 'tools' && servers.find(({ id }) => id === page.id)

    if (!server) {
      return {
        ...home,
        cardLayout: 'grid',
        cards: home.cards.map((card) => ({ ...card, actions: undefined })),
      }
    }

    const state = connections.get(server.id)?.state
    const card = home.cards.find(({ id }) => id === server.id)
    const tools = toolList(server, state)
    let configuration = ''

    try {
      const config = connectionConfig(unseal(server.connection))

      configuration = `连接方式 ${config.type} · 超时 ${config.timeoutSeconds} 秒`
    } catch {
      configuration = '连接配置暂时无法读取'
    }

    return {
      ...tools,
      title: server.name,
      actions: [
        { id: 'home', label: '全部 MCP', submitForm: false },
        ...tools.actions,
      ],
      cards: [
        {
          ...card,
          title: '接入配置',
          text: [configuration, card.text].filter(Boolean).join('\n'),
          disclosure: undefined,
        },
        ...tools.cards,
      ],
    }
  }

  return view()
}
