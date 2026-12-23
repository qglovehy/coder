import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
} from '@modelcontextprotocol/sdk/types.js'
import { privateConfigDirectory } from '../../../config/local.mjs'

let initialized = false
let previousTools = ''
const requests = new Map()

/** 调用本机插件宿主，不将授权令牌交给模型或输出到日志。
 * @param action 工具列表或调用动作。
 * @param input 工具调用参数。
 */
async function call(action, input = {}) {
  const endpoint = JSON.parse(
    readFileSync(join(privateConfigDirectory(), 'plugins', 'mcp.json'), 'utf8'),
  )
  const address = new URL(endpoint.url)

  if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1') {
    throw new Error('插件宿主地址无效')
  }
  const response = await fetch(address, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + endpoint.token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action, input }),
    signal: AbortSignal.timeout(action === 'tool.call' ? 655000 : 50000),
  })
  const result = await response.json()

  if (!response.ok || result.error) {
    throw new Error(result.error || '插件服务不可用')
  }

  return result.result
}

/** 处理 MCP stdio 请求，通知不产生响应。
 * @param message CLI 发送的 JSON-RPC 帧。
 */
async function handle(message) {
  if (message.method === 'notifications/cancelled') {
    const requestId = requests.get(message.params?.requestId)

    if (requestId) {
      await call('tool.cancel', { requestId }).catch(() => {})
    }

    return
  }

  if (message.method === 'notifications/initialized') {
    initialized = true
  }

  if (message.id === undefined) {
    return
  }

  try {
    let result

    switch (message.method) {
      case 'initialize':
        result = {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(
            message.params?.protocolVersion,
          )
            ? message.params.protocolVersion
            : LATEST_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name: 'coder-plugins', version: '0.1.0' },
        }
        break
      case 'ping':
        result = {}
        break
      case 'tools/list':
        try {
          result = { tools: await call('tools') }
        } catch (error) {
          if (error.code !== 'ENOENT' && error.cause?.code !== 'ECONNREFUSED') {
            throw error
          }

          result = { tools: [] }
        }

        previousTools = JSON.stringify(result.tools)
        break
      case 'tools/call':
        try {
          const requestId = randomUUID()

          requests.set(message.id, requestId)

          const value = await call('tool.call', {
            ...message.params,
            requestId,
          })

          result =
            value && Object.hasOwn(value, '_coderMcpResult')
              ? value._coderMcpResult
              : {
                  content: [
                    { type: 'text', text: JSON.stringify(value) ?? 'null' },
                  ],
                }
        } catch (error) {
          result = {
            isError: true,
            content: [{ type: 'text', text: error.message }],
          }
        } finally {
          requests.delete(message.id)
        }
        break
      default:
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32601, message: 'Method not found' },
          }) + '\n',
        )

        return
    }

    process.stdout.write(
      JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n',
    )
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32603, message: error.message },
      }) + '\n',
    )
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })

input.on('line', (line) => {
  try {
    if (line.length > 256 * 1024) {
      throw new Error('MCP 消息过大')
    }

    void handle(JSON.parse(line))
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      }) + '\n',
    )
  }
})

const poll = setInterval(async () => {
  if (!initialized) {
    return
  }

  try {
    const tools = JSON.stringify(await call('tools'))

    if (previousTools && tools !== previousTools) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/tools/list_changed',
        }) + '\n',
      )
    }

    previousTools = tools
  } catch {
    // 插件服务重启期间保留 stdio 连接；具体调用仍返回真实错误。
  }
}, 3000)

poll.unref()
