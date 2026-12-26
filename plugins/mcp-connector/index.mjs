import { connectionView } from './views.mjs'
import { randomUUID } from 'node:crypto'
import {
  connectionConfig,
  importServers,
  serverId,
  toolName,
  object,
} from './config.mjs'
import { createConnection } from './client.mjs'
import {
  advanceAutomation,
  supportsAutomation,
  validAutomation,
} from './automation.mjs'
import {
  defaultRepairPolicy,
  repairActions,
  repairPolicyFromForm,
  validRepairPolicy,
} from './repair-policy.mjs'

/** 管理多条 MCP 连接，凭据只以密文持久化且不进入视图。
 * @param api 宿主的私有存储、加密和变更通知接口。
 */
export function createPlugin(api) {
  const stored = api.load() ?? []
  let servers = Array.isArray(stored) ? stored : stored.servers
  let policies = new Map()
  let stopped = false
  const connections = new Map()
  const pages = new Map()
  const automationStatus = new Map()
  const automationChecks = new Map()

  if (
    (!Array.isArray(stored) &&
      (!object(stored.policies) ||
        Object.values(stored.policies).some(
          (policy) => !validRepairPolicy(policy),
        ))) ||
    !Array.isArray(servers) ||
    servers.length > 20 ||
    servers.some(
      (server) =>
        !object(server) ||
        !new RegExp('^[a-f0-9]{24}$').test(server.id) ||
        typeof server.name !== 'string' ||
        typeof server.enabled !== 'boolean' ||
        typeof server.connection !== 'string' ||
        !Array.isArray(server.disabledTools) ||
        server.disabledTools.some((name) => typeof name !== 'string') ||
        (server.assistantReadTools !== undefined &&
          (!Array.isArray(server.assistantReadTools) ||
            server.assistantReadTools.some(
              (name) => typeof name !== 'string',
            ))) ||
        (server.automation !== undefined &&
          !validAutomation(server.automation)),
    ) ||
    new Set(servers.map((server) => server.id)).size !== servers.length
  ) {
    throw new Error('MCP 连接数据损坏，请恢复插件数据')
  }

  if (!Array.isArray(stored)) {
    policies = new Map(Object.entries(stored.policies))
  }

  /** 读取项目规则，历史配置沿用原来的提交和推送流程。
   * @param projectId 当前项目标识。
   */
  function projectPolicy(projectId) {
    return policies.get(projectId) || defaultRepairPolicy
  }

  /** 原子保存服务和项目规则，写入成功后更新内存。
   * @param next 完整的下一版服务列表。
   * @param nextPolicies 完整的下一版项目规则。
   */
  function save(next, nextPolicies = policies) {
    api.save(
      nextPolicies.size
        ? { servers: next, policies: Object.fromEntries(nextPolicies) }
        : next,
    )

    servers = next

    policies = nextPolicies

    for (const [id, check] of automationChecks) {
      const current = servers.find((server) => server.id === id)

      if (
        !current?.enabled ||
        current.automation?.ticket !== check.ticket ||
        !supportsAutomation(current, connections.get(id))
      ) {
        check.controller.abort()
      }
    }

    api.changed()
  }

  /** 更新当前项目的配置，可同时启用一个新监听。
   * @param projectId 当前项目标识。
   * @param policy 要保存的项目配置。
   * @param next 保存后使用的服务列表。
   */
  function savePolicy(projectId, policy, next = servers) {
    const nextPolicies = new Map(policies)

    nextPolicies.set(projectId, policy)

    save(next, nextPolicies)
  }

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

  /** 更新单个服务的监听授权，保留其他服务和连接配置。
   * @param id 服务标识。
   * @param automation 新监听设置；省略时解除绑定。
   */
  function saveAutomation(id, automation) {
    save(
      servers.map((entry) =>
        entry.id === id ? { ...entry, automation } : entry,
      ),
    )
  }

  /** 获取当前界面的独立页面，不在服务之间共享编辑状态。
   * @param context 宿主提供的当前会话。
   */
  function pageKey(context) {
    return JSON.stringify([
      context?.projectId,
      context?.threadId,
      context?.mcpDrawer === true,
    ])
  }

  /** 切换页面，限制关闭会话遗留的页面记录数量。
   * @param context 当前界面会话。
   * @param page 仅含服务标识和页码的展示状态。
   */
  function setPage(context, page) {
    if (pages.size >= 100) {
      pages.delete(pages.keys().next().value)
    }

    pages.set(pageKey(context), page)

    return view(context)
  }

  /** 关闭一条旧连接，先移除索引以隔离迟到通知。
   * @param id 服务标识。
   */
  async function disconnect(id) {
    const previous = connections.get(id)

    connections.delete(id)

    automationChecks.get(id)?.controller.abort()

    try {
      await previous?.close?.()
    } catch {
      throw new Error('MCP 连接释放失败，请重启电脑代理后重试')
    }
  }

  /** 后台启动一条连接，凭据解密失败仅影响该服务。
   * @param server 已保存的服务配置。
   */
  function connect(server) {
    if (stopped || !server.enabled) {
      return
    }

    try {
      const config = connectionConfig(api.unseal(server.connection))
      const connection = createConnection(config, () => {
        if (!stopped && connections.get(server.id) === connection) {
          const total = [...connections.values()].reduce(
            (sum, entry) => sum + entry.state.tools.length,
            0,
          )

          if (total > 2000) {
            connection.state.status = 'error'

            connection.state.error =
              '已连接服务的工具总数超过 2000，请停用部分服务后重连'

            connection.state.tools = []
          }

          api.changed()
        }
      })

      connections.set(server.id, connection)

      void connection.start()
    } catch {
      connections.set(server.id, {
        state: {
          status: 'error',
          tools: [],
          error: '连接配置无法读取，请恢复 secrets.key 或删除服务后重新添加',
        },
      })
    }
  }

  /** Render this conversation's current page.
   * @param context Current conversation.
   */
  function view(context) {
    if (context?.resetView) {
      pages.delete(pageKey(context))
    }

    return connectionView(
      servers,
      connections,
      pages.get(pageKey(context)) || { kind: 'home' },
      api.unseal,
      context?.projectId,
      automationStatus,
      context?.projectName,
      context?.projects,
      context?.mcpDrawer === true,
    )
  }

  /** 从表单生成新连接，空白敏感字段保留旧值，{} 和 [] 可明确清空。
   * @param input 当前提交字段。
   * @param previous 已解密的旧连接。
   */
  function fromForm(input, previous) {
    const config = {
      ...previous,
      type: previous?.type || input.type,
      timeoutSeconds: input.timeoutSeconds ?? previous?.timeoutSeconds,
    }

    for (const key of ['url', 'command', 'cwd']) {
      if (input[key]?.trim()) {
        config[key] = input[key].trim()
      }
    }

    for (const key of ['headers', 'env', 'args']) {
      if (input[key]?.trim()) {
        try {
          config[key] = JSON.parse(input[key])
        } catch {
          const messages = {
            headers:
              '其他请求头须为 JSON 对象；仅使用 Bearer 令牌时请留空，并将令牌填入「Bearer 令牌」',
            env: '环境变量须为 JSON 对象，例如 {"KEY":"value"}',
            args: '启动参数须为 JSON 字符串数组，例如 ["server.mjs"]',
          }

          throw new Error(messages[key])
        }
      }
    }

    if (input.token?.trim()) {
      config.headers = Object.fromEntries(
        Object.entries(config.headers || {}).filter(
          ([key]) => key.toLowerCase() !== 'authorization',
        ),
      )

      config.headers.Authorization = 'Bearer ' + input.token.trim()
    }

    return connectionConfig(config)
  }

  /** 原子添加服务，重复提交使用稳定标识且不覆盖已存在的配置。
   * @param entries 完整验证过的待添加列表。
   * @param operationId 当前表单的稳定提交标识。
   */
  function addServers(entries, operationId) {
    const additions = entries.map(({ name, config }) => ({
      id: serverId(operationId, name),
      name,
      enabled: true,
      connection: api.seal(config),
      disabledTools: [],
    }))
    const fresh = additions.filter(
      (entry) => !servers.some((server) => server.id === entry.id),
    )

    if (
      servers.length + fresh.length > 20 ||
      fresh.some((entry) =>
        servers.some((server) => server.name === entry.name),
      )
    ) {
      throw new Error('服务名称重复或服务数量超过 20 个')
    }

    if (fresh.length) {
      save([...servers, ...fresh])

      fresh.forEach(connect)
    }
  }

  /** 返回适合放入小 R 对话的连接状态，省略配置及凭据。 */
  function summaries() {
    return servers.map((server) => {
      const state = connections.get(server.id)?.state

      return {
        name: server.name,
        status: server.enabled ? state?.status || 'connecting' : 'disabled',
        tools:
          state?.tools.filter(
            ({ name }) => !server.disabledTools.includes(name),
          ).length || 0,
      }
    })
  }

  /** 从自动管理操作读取可公开的连接字段。
   * @param config 已通过连接校验的配置。
   */
  function withoutCredentials(config) {
    if (
      Object.keys(config.headers || {}).length ||
      Object.keys(config.env || {}).length ||
      (config.url && new URL(config.url).search)
    ) {
      throw new Error('请在 MCP 连接界面填写请求头、环境变量或带查询参数的地址')
    }

    return config
  }

  for (const server of servers) {
    connect(server)
  }

  /** 恢复后台监听，读取失败后延迟重试；保存游标前依赖会话端的幂等标识。
   * @param server 当前启用的服务及持久化监听规则。
   * @param now 本次检查时间。
   * @param signal 规则停用或连接变更时取消查询。
   */
  async function checkAutomation(server, now, signal) {
    const previous = automationStatus.get(server.id)

    if (previous?.retryAt > now) {
      return
    }

    const connection = connections.get(server.id)

    if (connection?.state.status === 'error') {
      automationStatus.set(server.id, {
        retryAt: now + 30000,
        error: '服务连接失败，正在自动重连',
      })

      // Stop or edit may run while the old transport is closing.
      await disconnect(server.id)
      const current = servers.find((entry) => entry.id === server.id)

      if (current === server && !connections.has(server.id)) {
        connect(server)

        api.changed()
      }

      return
    }

    if (!supportsAutomation(server, connection)) {
      return
    }

    try {
      const next = await advanceAutomation(
        api,
        server,
        connection,
        signal,
        projectPolicy,
      )

      if (signal.aborted) {
        return
      }

      automationStatus.set(server.id, { retryAt: Date.now() + 30000 })

      if (next) {
        saveAutomation(server.id, next)
      } else if (previous?.error) {
        api.changed()
      }
    } catch (error) {
      if (signal.aborted) {
        return
      }

      automationStatus.set(server.id, {
        retryAt: Date.now() + 30000,
        error: error.message,
      })

      if (previous?.error !== error.message) {
        api.changed()
      }
    }
  }

  return {
    view,
    toolResultFormat: 'mcp',
    concurrentTools: true,
    /** 轮询各已绑定服务，网页关闭后仍由电脑代理调用。
     * @param now 宿主的检查时间。
     */
    tick(now) {
      // 新 CLI 启动时会向同一个宿主请求工具列表，不能阻塞宿主的请求队列。
      for (const server of servers) {
        if (
          !server.enabled ||
          !server.automation ||
          automationChecks.has(server.id)
        ) {
          continue
        }

        const controller = new AbortController()

        automationChecks.set(server.id, {
          controller,
          ticket: server.automation.ticket,
        })

        void checkAutomation(server, now, controller.signal)
          .catch(() => {
            automationStatus.set(server.id, {
              retryAt: Date.now() + 30000,
              error: '服务重连失败，正在等待重试',
            })

            api.changed()
          })
          .finally(() => automationChecks.delete(server.id))
      }
    },
    /** 返回当前已连接且启用的工具，原始名称不会因 CLI 字符限制丢失。 */
    get tools() {
      return servers
        .filter((server) => server.enabled)
        .flatMap((server) =>
          (connections.get(server.id)?.state.tools || [])
            .filter((tool) => !server.disabledTools.includes(tool.name))
            .map((tool) => ({
              name: toolName(server.id, tool.name),
              description:
                '[' +
                server.name +
                '] ' +
                tool.name +
                '\n' +
                (tool.description || ''),
              inputSchema: tool.inputSchema,
              ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
              ...(tool.annotations ? { annotations: tool.annotations } : {}),
            })),
        )
    },
    /** 查询用户是否已把未声明读写权限的工具授权给助手。
     * @param name 桥接后的工具名称。
     */
    assistantCanRead(name) {
      return servers.some(
        (server) =>
          server.enabled &&
          connections
            .get(server.id)
            ?.state.tools.some(
              (tool) =>
                toolName(server.id, tool.name) === name &&
                !server.disabledTools.includes(tool.name) &&
                tool.annotations?.readOnlyHint === undefined &&
                tool.annotations?.destructiveHint !== true &&
                server.assistantReadTools?.includes(tool.name),
            ),
      )
    },
    /** 仅允许调用当前仍启用且已发现的工具。
     * @param name 桥接后的稳定工具名称。
     * @param input 模型提交的参数对象。
     * @param options 宿主的取消信号。
     */
    async callTool(name, input, options) {
      if (!object(input)) {
        throw new Error('工具参数必须是对象')
      }

      for (const server of servers.filter((entry) => entry.enabled)) {
        const connection = connections.get(server.id)
        const tool = connection?.state.tools.find(
          (entry) =>
            toolName(server.id, entry.name) === name &&
            !server.disabledTools.includes(entry.name),
        )

        if (tool) {
          return connection.call(tool.name, input, options?.signal)
        }
      }

      throw new Error('MCP 工具已停用或连接已失效')
    },
    /** 处理连接管理操作；所有写入均先落盘，连接失败独立反馈。
     * @param action 用户点击的具名动作。
     * @param input 表单或卡片参数。
     * @param context 当前会话的展示上下文。
     */
    async invoke(action, input, context) {
      if (action === 'assistant-list') {
        return { servers: summaries() }
      }

      if (action === 'assistant-manage') {
        const { operation, name, configuration, operationId } = input
        const workspace = { threadId: 'assistant-mcp-management' }

        if (operation === 'import') {
          addServers(
            importServers(configuration).map(({ name, config }) => ({
              name,
              config: withoutCredentials(config),
            })),
            operationId || randomUUID(),
          )

          return { servers: summaries() }
        }
        const target = servers.find((server) => server.name === name)

        if (operation === 'add' || operation === 'edit') {
          if (operation === 'edit' && !target) {
            throw new Error('找不到指定的 MCP 服务')
          }
          let raw

          try {
            raw = JSON.parse(configuration)
          } catch {
            throw new Error('MCP 配置不是有效的 JSON')
          }

          if (!object(raw)) {
            throw new Error('MCP 服务配置必须是 JSON 对象')
          }
          const previous =
            target && operation === 'edit'
              ? api.unseal(target.connection)
              : undefined
          const config = withoutCredentials(
            connectionConfig({
              ...previous,
              headers: undefined,
              env: undefined,
              ...raw,
            }),
          )

          if (previous && previous.type !== config.type) {
            throw new Error('修改连接类型时请重新添加服务')
          }

          await this.invoke(
            'save',
            {
              id: operation === 'edit' ? target.id : undefined,
              name,
              ...config,
              args: config.args && JSON.stringify(config.args),
              headers: undefined,
              env: undefined,
              _coderOperationId: operationId,
            },
            workspace,
          )
        } else {
          if (!target) {
            throw new Error('找不到指定的 MCP 服务')
          }
          const id = target.id

          if (operation === 'remove') {
            await this.invoke('remove', { id }, workspace)

            await this.invoke('remove', { id, confirmed: true }, workspace)
          } else if (operation === 'enable' || operation === 'disable') {
            await this.invoke(
              'toggle',
              { id, enabled: operation === 'enable' },
              workspace,
            )
          } else if (operation === 'reconnect') {
            if (!target.enabled) {
              throw new Error('请先启用指定的 MCP 服务')
            }

            await this.invoke('reconnect', { id }, workspace)
          } else {
            throw new Error('不支持的 MCP 管理操作')
          }
        }

        pages.delete(pageKey(workspace))

        return { servers: summaries() }
      }

      if (action === 'home') {
        return setPage(context, { kind: 'home' })
      }

      if (['add', 'add-http', 'add-stdio', 'add-sse'].includes(action)) {
        if (!['http', 'stdio', 'sse'].includes(input.type)) {
          throw new Error('连接类型无效')
        }

        return setPage(context, { kind: 'form', type: input.type })
      }

      if (action === 'import-page') {
        return setPage(context, { kind: 'import' })
      }

      if (action === 'import') {
        addServers(
          importServers(input.json),
          input._coderOperationId || randomUUID(),
        )

        return setPage(context, { kind: 'home' })
      }

      if (action === 'save') {
        if (
          typeof input.name !== 'string' ||
          !input.name.trim() ||
          input.name.length > 80
        ) {
          throw new Error('服务名称须为 1–80 个字符')
        }
        const name = input.name.trim()
        const previous = input.id ? serverById(input.id) : undefined
        const previousConfig = previous
          ? api.unseal(previous.connection)
          : undefined
        const config = fromForm(input, previousConfig)

        if (previous) {
          if (
            servers.some(
              (server) => server.id !== previous.id && server.name === name,
            )
          ) {
            throw new Error('服务名称已存在')
          }
          const next = {
            ...previous,
            name,
            connection: api.seal(config),
            enabled: true,
          }

          const { timeoutSeconds, ...target } = config
          const { timeoutSeconds: previousTimeout, ...previousTarget } =
            connectionConfig(previousConfig)

          if (JSON.stringify(target) !== JSON.stringify(previousTarget)) {
            delete next.automation
          }

          if (!next.automation || timeoutSeconds !== previousTimeout) {
            automationStatus.delete(previous.id)
          }

          save(
            servers.map((server) =>
              server.id === previous.id ? next : server,
            ),
          )

          await disconnect(previous.id)

          connect(next)

          if (context?.mcpDrawer) {
            return setPage(context, { kind: 'tools', id: next.id })
          }
        } else {
          addServers(
            [{ name, config }],
            input._coderOperationId || randomUUID(),
          )
        }

        return setPage(context, { kind: 'home' })
      }

      if (['repair-settings', 'save-repair-settings'].includes(action)) {
        const projectId = context?.projectId

        if (!context?.ticket || !projectId || projectId === 'general-chat') {
          throw new Error('请先打开目标项目会话')
        }

        if (action === 'repair-settings') {
          return setPage(context, {
            kind: 'repair-settings',
            policy: projectPolicy(projectId),
          })
        }

        const page = pages.get(pageKey(context))

        if (
          page?.kind !== 'repair-settings' ||
          page.policy !== projectPolicy(projectId)
        ) {
          throw new Error('修复设置已更新，请重新打开设置后保存')
        }

        savePolicy(projectId, repairPolicyFromForm(input, page.policy))

        return setPage(context, { kind: 'home' })
      }

      const server = serverById(input.id)

      if (action === 'automation-page') {
        if (
          !context?.ticket ||
          !context.projectId ||
          context.projectId === 'general-chat' ||
          !supportsAutomation(server, connections.get(server.id))
        ) {
          throw new Error('请先打开目标项目会话并连接异常服务')
        }

        return setPage(context, {
          kind: 'automation',
          id: server.id,
          policy: projectPolicy(context.projectId),
        })
      }

      if (['enable-automation', 'disable-automation'].includes(action)) {
        if (!context?.ticket || context.projectId === 'general-chat') {
          throw new Error('请先打开目标项目会话')
        }

        if (
          server.automation &&
          server.automation.projectId !== context.projectId
        ) {
          throw new Error('该服务已绑定其他项目')
        }

        if (action === 'enable-automation') {
          const page = pages.get(pageKey(context))

          if (page?.kind !== 'automation' || page.id !== server.id) {
            throw new Error('请从当前项目会话确认启用自动修复')
          }

          if (page.policy !== projectPolicy(context.projectId)) {
            throw new Error('修复设置已更新，请重新打开设置后启用')
          }

          if (
            !server.enabled ||
            !supportsAutomation(server, connections.get(server.id))
          ) {
            throw new Error('MCP 服务须已连接并启用异常查询工具')
          }

          if (!server.automation) {
            const automation = {
              projectId: context.projectId,
              ticket: context.ticket,
              since: new Date().toISOString(),
              cursor: null,
            }
            const hasForm =
              Object.hasOwn(input, 'instructions') ||
              repairActions.some(
                ({ key, commandKey }) =>
                  Object.hasOwn(input, key) ||
                  (commandKey && Object.hasOwn(input, commandKey)),
              )

            if (hasForm) {
              const policy = repairPolicyFromForm(input, page.policy)
              const next = servers.map((entry) =>
                entry.id === server.id ? { ...entry, automation } : entry,
              )

              savePolicy(context.projectId, policy, next)
            } else {
              saveAutomation(server.id, automation)
            }
          }
        } else if (server.automation) {
          saveAutomation(server.id)
        }

        automationStatus.delete(server.id)

        return setPage(context, { kind: 'home' })
      }

      if (action === 'edit') {
        return setPage(context, { kind: 'form', id: server.id })
      }

      if (['tools', 'tools-prev', 'tools-next'].includes(action)) {
        return setPage(context, {
          kind: 'tools',
          id: server.id,
          query: String(input.query || '')
            .trim()
            .toLowerCase(),
          page: Math.max(0, Math.trunc(Number(input.page) || 0)),
        })
      }

      if (action === 'toggle-tool') {
        if (
          typeof input.enabled !== 'boolean' ||
          !connections
            .get(server.id)
            ?.state.tools.some((tool) => tool.name === input.tool)
        ) {
          throw new Error('工具列表已变化，请刷新后重试')
        }
        const disabledTools = server.disabledTools.filter(
          (name) => name !== input.tool,
        )

        if (!input.enabled) {
          disabledTools.push(input.tool)
        }

        save(
          servers.map((entry) =>
            entry.id === server.id ? { ...entry, disabledTools } : entry,
          ),
        )

        return view(context)
      }

      if (action === 'toggle-assistant-read') {
        const tool = connections
          .get(server.id)
          ?.state.tools.find((entry) => entry.name === input.tool)

        if (
          typeof input.enabled !== 'boolean' ||
          !server.enabled ||
          !tool ||
          server.disabledTools.includes(tool.name) ||
          tool.annotations?.readOnlyHint !== undefined ||
          tool.annotations?.destructiveHint === true
        ) {
          throw new Error('该工具当前无法设为助手只读工具')
        }

        const assistantReadTools = (server.assistantReadTools ?? []).filter(
          (name) => name !== tool.name,
        )

        if (input.enabled) {
          assistantReadTools.push(tool.name)
        }

        save(
          servers.map((entry) =>
            entry.id === server.id ? { ...entry, assistantReadTools } : entry,
          ),
        )

        return view(context)
      }

      if (['remove', 'clear-auth'].includes(action)) {
        if (
          input.confirmed !== true ||
          pages.get(pageKey(context))?.kind !== 'confirm' ||
          pages.get(pageKey(context))?.id !== server.id ||
          pages.get(pageKey(context))?.action !== action
        ) {
          return setPage(context, { kind: 'confirm', id: server.id, action })
        }

        if (action === 'remove') {
          save(servers.filter((entry) => entry.id !== server.id))
        } else {
          const config = api.unseal(server.connection)

          config.headers = {}

          config.env = {}

          save(
            servers.map((entry) =>
              entry.id === server.id
                ? {
                    ...entry,
                    enabled: false,
                    connection: api.seal(config),
                    assistantReadTools: [],
                    automation: undefined,
                  }
                : entry,
            ),
          )
        }

        automationStatus.delete(server.id)

        await disconnect(server.id)

        return setPage(context, { kind: 'home' })
      }

      if (action === 'toggle') {
        if (typeof input.enabled !== 'boolean') {
          throw new Error('启用状态无效')
        }

        save(
          servers.map((entry) =>
            entry.id === server.id
              ? { ...entry, enabled: input.enabled }
              : entry,
          ),
        )

        await disconnect(server.id)

        connect(serverById(server.id))
      } else if (action === 'reconnect') {
        automationStatus.delete(server.id)

        await disconnect(server.id)

        connect(server)
      } else {
        throw new Error('不支持该连接操作')
      }

      return view(context)
    },
    /** 停用插件时关闭全部连接和 stdio 子进程，不修改已保存的服务配置。 */
    async stop() {
      stopped = true

      await Promise.all([...connections.keys()].map(disconnect))

      pages.clear()
    },
  }
}
