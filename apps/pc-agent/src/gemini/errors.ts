/** 为签名错误保留失败状态和请求编号，避免把已执行工具的任务误当作可安全重试。
 * @param message CLI 返回的原始失败信息，可能包含多层 JSON。
 */
export function geminiTaskError(message: string) {
  if (
    !new RegExp(
      '(?:invalid|missing)\\s+thought[_\\s-]*signature|thought[_\\s-]*signature.{0,80}(?:not valid|invalid|missing)',
      'i',
    ).test(message)
  ) {
    return message
  }
  const requestId = new RegExp(
    'request\\s+id\\s*:\\s*([a-z0-9_-]{8,100})',
    'i',
  ).exec(message)?.[1]

  return (
    'Gemini 上游思考签名校验失败（Invalid thought signature）。此前已执行的工具和文件改动仍然保留；请新建会话，检查改动后继续。若再次出现，请联系服务商检查 Gemini 签名透传与模型路由。' +
    (requestId ? '\n请求编号：' + requestId : '')
  )
}
