import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'

/** 创建一条独立 MCP 连接，不输出子进程日志或服务端原始异常。
 * @param config 已校验的连接配置。
 * @param changed 工具或连接状态变化回调。
 */
export function createConnection(config, changed) {
  const client = new Client({ name: 'coder-mcp-connector', version: '0.1.0' })
  let closed = false
  let refreshing
  const state = { status: 'connecting', error: '', tools: [] }

  /** 限制建连等待，保留 SDK 的取消信号；收到响应头后不截断 SSE 流。
   * @param url SDK 请求地址。
   * @param init SDK 请求选项。
   */
  async function request(url, init) {
    const controller = new AbortController()
    const headers = new Headers(init?.headers)
    const timer = setTimeout(
      () => controller.abort(),
      (init?.method === 'POST' ? config.timeoutSeconds : 10) * 1000,
    )

    for (const [name, value] of Object.entries(config.headers || {})) {
      headers.set(name, value)
    }

    try {
      return await fetch(url, {
        ...init,
        headers,
        signal: init?.signal
          ? AbortSignal.any([init.signal, controller.signal])
          : controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }
  const transport =
    config.type === 'stdio'
      ? new StdioClientTransport({
          command: config.command,
          args: config.args,
          env: config.env,
          cwd: config.cwd,
          stderr: 'pipe',
        })
      : config.type === 'sse'
        ? new SSEClientTransport(new URL(config.url), {
            requestInit: { headers: config.headers },
            fetch: request,
          })
        : new StreamableHTTPClientTransport(new URL(config.url), {
            requestInit: { headers: config.headers },
            fetch: request,
            reconnectionOptions: {
              maxRetries: 0,
              initialReconnectionDelay: 1000,
              maxReconnectionDelay: 1000,
              reconnectionDelayGrowFactor: 1,
            },
          })

  // 子进程可能在日志里输出凭据，消费但不转发至宿主日志。
  transport.stderr?.on('data', () => {})

  /** 分页读取全部工具，失败时不保留一半工具列表。 */
  async function refresh() {
    if (refreshing) {
      return refreshing
    }

    refreshing = (async () => {
      const tools = []
      const cursors = new Set()
      let cursor

      do {
        const page = await client.listTools(cursor ? { cursor } : {}, {
          timeout: 10000,
        })

        tools.push(...page.tools)

        if (
          tools.length > 2000 ||
          (page.nextCursor && cursors.has(page.nextCursor))
        ) {
          throw new Error('工具列表超过上限或分页异常')
        }

        cursor = page.nextCursor

        cursors.add(cursor)
      } while (cursor)

      if (new Set(tools.map((tool) => tool.name)).size !== tools.length) {
        throw new Error('工具名称重复')
      }

      if (!closed) {
        state.tools = tools

        state.status = 'ready'

        state.error = ''

        changed()
      }
    })().finally(() => {
      refreshing = undefined
    })

    return refreshing
  }

  /** 清除失效的工具，提示重新连接而不重放业务调用。 */
  function failed() {
    if (!closed) {
      state.status = 'error'

      state.error = '服务不可用或工具发现失败，请检查地址、认证和服务状态后重连'

      state.tools = []

      changed()
    }
  }

  client.onclose = failed

  client.onerror = () => {}

  client.setNotificationHandler(ToolListChangedNotificationSchema, () =>
    refresh().catch(failed),
  )

  return {
    state,
    /** 在后台连接并完成工具发现，连接失败不影响其他服务。 */
    async start() {
      try {
        await client.connect(transport, { timeout: 10000 })

        if (!closed) {
          await refresh()
        }
      } catch {
        failed()

        await client.close().catch(() => {})
      }
    },
    /** 转发一次调用；超时或取消后不自动重试写操作。
     * @param name 服务端原始工具名。
     * @param args 模型提交的参数。
     * @param signal 宿主的取消信号。
     */
    async call(name, args, signal) {
      if (closed || state.status !== 'ready') {
        throw new Error('MCP 服务未连接，请重新连接')
      }

      try {
        return await client.callTool({ name, arguments: args }, undefined, {
          timeout: config.timeoutSeconds * 1000,
          signal,
        })
      } catch (cause) {
        throw new Error(
          signal?.aborted
            ? 'MCP 调用已取消；请核对服务端执行状态'
            : 'MCP 调用失败或超时；请核对服务端执行状态，不要直接重复提交',
          { cause },
        )
      }
    },
    /** 关闭连接及其子进程，旧连接的迟到结果不再更新界面。 */
    async close() {
      closed = true

      state.tools = []

      await client.close()
    },
  }
}
