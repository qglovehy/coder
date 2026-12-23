import { createHash } from 'node:crypto'

/** 验证用户输入的 JSON 对象，不接受数组或空值。
 * @param value 待校验的配置。
 */
export function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 校验字符串映射，避免请求头换行和非法环境变量。
 * @param value 请求头或环境变量映射。
 * @param headers 是否按 HTTP 请求头规则校验。
 */
function stringMap(value, headers = false) {
  if (!object(value) || Object.keys(value).length > 100) {
    throw new Error('请求头或环境变量必须是 JSON 对象')
  }

  for (const [key, entry] of Object.entries(value)) {
    if (
      typeof entry !== 'string' ||
      (headers ? new RegExp('[\\r\\n\\0]') : new RegExp('\\0')).test(entry) ||
      !(
        headers
          ? new RegExp("^[!#$%&'*+.^_`|~\\w-]+$")
          : new RegExp('^[A-Za-z_][A-Za-z0-9_]*$')
      ).test(key)
    ) {
      throw new Error('请求头或环境变量格式无效')
    }
  }

  return value
}

/** 标准化连接配置；未知连接类型不被自动降级。
 * @param input 单个 MCP 服务配置。
 */
export function connectionConfig(input) {
  if (!object(input)) {
    throw new Error('MCP 服务配置必须是 JSON 对象')
  }
  const type = input.type || (input.command ? 'stdio' : 'http')
  const timeoutSeconds = Number(input.timeoutSeconds ?? 180)

  if (
    !Number.isInteger(timeoutSeconds) ||
    timeoutSeconds < 10 ||
    timeoutSeconds > 600
  ) {
    throw new Error('超时须为 10–600 秒的整数')
  }

  if (type === 'stdio') {
    if (
      typeof input.command !== 'string' ||
      !input.command.trim() ||
      input.command.length > 4096 ||
      new RegExp('[\\r\\n\\0]').test(input.command) ||
      (input.args !== undefined &&
        (!Array.isArray(input.args) ||
          input.args.length > 100 ||
          input.args.some(
            (arg) => typeof arg !== 'string' || arg.includes('\0'),
          ))) ||
      (input.cwd !== undefined &&
        (typeof input.cwd !== 'string' || input.cwd.includes('\0')))
    ) {
      throw new Error('请输入启动命令，参数使用 JSON 字符串数组')
    }

    return {
      type,
      command: input.command.trim(),
      args: input.args || [],
      env: stringMap(input.env || {}),
      cwd: input.cwd || undefined,
      timeoutSeconds,
    }
  }

  if (
    !['http', 'streamable-http', 'sse'].includes(type) ||
    typeof input.url !== 'string'
  ) {
    throw new Error('支持 HTTP、SSE 或 stdio 服务')
  }
  let address

  try {
    address = new URL(input.url)
  } catch {
    throw new Error('请输入完整的 HTTP 服务地址')
  }

  if (
    !['http:', 'https:'].includes(address.protocol) ||
    address.username ||
    address.password ||
    address.hash
  ) {
    throw new Error('服务地址须为 HTTP(S)，认证请使用令牌或请求头')
  }
  const headers = stringMap(input.headers || {}, true)

  if (
    Object.keys(headers).some((name) =>
      ['host', 'content-length', 'connection'].includes(name.toLowerCase()),
    )
  ) {
    throw new Error('不能手动设置 Host、Content-Length 或 Connection')
  }

  return {
    type: type === 'streamable-http' ? 'http' : type,
    url: address.href,
    headers,
    timeoutSeconds,
  }
}

/** 解析常见客户端的 mcpServers 配置，先完整校验再导入。
 * @param text 用户粘贴的 JSON 配置。
 */
export function importServers(text) {
  let value

  try {
    value = JSON.parse(text)
  } catch {
    throw new Error('MCP 配置不是有效的 JSON')
  }
  const servers = value?.mcpServers

  if (
    !object(servers) ||
    !Object.keys(servers).length ||
    Object.keys(servers).length > 20
  ) {
    throw new Error('配置须包含 1–20 个 mcpServers 服务')
  }

  return Object.entries(servers).map(([name, config]) => {
    if (!name.trim() || name.length > 80) {
      throw new Error('服务名称须为 1–80 个字符')
    }

    return { name, config: connectionConfig(config) }
  })
}

/** 为外部工具生成稳定且符合各 CLI 限制的名称。
 * @param serverId 持久化的服务标识。
 * @param toolName 外部工具原名。
 */
export function toolName(serverId, toolName) {
  const suffix = createHash('sha256')
    .update(serverId + '\0' + toolName)
    .digest('hex')
    .slice(0, 20)
  const label = toolName
    .replace(new RegExp('[^a-zA-Z0-9-]', 'g'), '-')
    .slice(0, 24)

  return 't-' + label + '-' + suffix
}

/** 为一次添加操作生成稳定标识，失败重试不会重复创建。
 * @param operationId 界面提交标识。
 * @param name 服务名称。
 */
export function serverId(operationId, name) {
  return createHash('sha256')
    .update(operationId + '\0' + name)
    .digest('hex')
    .slice(0, 24)
}
