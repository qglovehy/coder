import { createHash } from 'node:crypto'
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js'
import { object, toolName } from './config.mjs'
import { repairInstructions } from './repair-policy.mjs'

const nextError = 'coder_next_error'
const getError = 'coder_get_error'
const eventIdPattern = new RegExp('^[a-zA-Z0-9_-]{1,80}$')

/** 检查服务是否提供已启用的自动修复工具。
 * @param server 已保存的 MCP 服务。
 * @param connection 当前 MCP 连接。
 */
export function supportsAutomation(server, connection) {
  return (
    connection?.state.status === 'ready' &&
    [nextError, getError].every(
      (name) =>
        !server.disabledTools.includes(name) &&
        connection.state.tools.some((tool) => tool.name === name),
    )
  )
}

/** 检查历史绑定，只接受可验证的游标和完整的会话授权。
 * @param value 持久化的自动修复绑定。
 */
export function validAutomation(value) {
  return (
    object(value) &&
    typeof value.projectId === 'string' &&
    typeof value.ticket === 'string' &&
    typeof value.since === 'string' &&
    Number.isFinite(Date.parse(value.since)) &&
    (value.cursor === null ||
      (typeof value.cursor === 'string' &&
        eventIdPattern.test(value.cursor))) &&
    (value.threadId === undefined ||
      new RegExp('^[a-f\\d-]{36}$').test(value.threadId))
  )
}

/** 将查询失败转换为可排查的状态，避免在界面泄露远端响应或凭据。
 * @param error MCP 客户端返回的调用错误。
 */
function queryError(error) {
  const code = error.cause?.code
  let detail = '连接中断或服务未返回有效响应'

  if (
    code === ErrorCode.RequestTimeout ||
    error.cause?.name === 'TimeoutError' ||
    error.cause?.name === 'AbortError'
  ) {
    detail = '调用超时，请检查服务响应或调长调用超时'
  } else if (code === ErrorCode.InvalidParams) {
    detail = '服务拒绝查询参数，请核对 after 和 since 的格式'
  } else if (Number.isInteger(code) && code >= 400 && code <= 599) {
    detail = '服务返回 HTTP ' + code
  } else if (Number.isInteger(code) && code < 0) {
    detail = '服务返回 MCP 错误 ' + code
  }

  return new Error('读取异常失败（coder_next_error）：' + detail)
}

/** 读取下一条异常并按项目规则启动修复，事件负载只能作为诊断数据。
 * @param api 插件宿主提供的项目会话能力。
 * @param server 当前启用的 MCP 服务。
 * @param connection 当前 MCP 连接。
 * @param signal 规则失效时终止查询并停止提交。
 * @param getPolicy 获取提交时适用的项目规则。
 */
export async function advanceAutomation(
  api,
  server,
  connection,
  signal,
  getPolicy,
) {
  const binding = server.automation
  const result = await connection
    .call(nextError, { after: binding.cursor, since: binding.since }, signal)
    .catch((error) => {
      throw queryError(error)
    })

  signal.throwIfAborted()
  const event = result.structuredContent

  if (result.isError) {
    throw new Error('读取异常失败（coder_next_error）：工具返回错误')
  }

  if (object(event) && event.id === null) {
    return undefined
  }

  if (
    !object(event) ||
    typeof event.id !== 'string' ||
    !eventIdPattern.test(event.id) ||
    event.id === binding.cursor
  ) {
    throw new Error('异常事件格式无效，请检查 coder_next_error 工具')
  }

  const id = createHash('sha256')
    .update(server.id + '\0' + event.id)
    .digest('hex')
  const tool = 'mcp-connector__' + toolName(server.id, getError)
  const started = await api.request('conversation.start', {
    ticket: binding.ticket,
    id,
    text: [
      '处理当前项目的运行异常。',
      '调用 ' +
        tool +
        '（coder_get_error），参数 {"id":"' +
        event.id +
        '"}，读取这条异常。',
      ...repairInstructions(getPolicy(binding.projectId)),
    ].join('\n'),
  })

  if (
    !object(started) ||
    typeof started.threadId !== 'string' ||
    !new RegExp('^[a-f\\d-]{36}$').test(started.threadId)
  ) {
    throw new Error('修复会话启动未确认，稍后自动重试')
  }

  return { ...binding, cursor: event.id, threadId: started.threadId }
}
