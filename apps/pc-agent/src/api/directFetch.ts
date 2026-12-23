import { Agent } from 'undici'

const directDispatcher = new Agent()

/** 仅让 API Key 的 HTTP 请求直连，账号模式继续使用全局代理。
 * @param input 服务商接口地址。
 * @param options 当前请求的鉴权、超时及重定向策略。
 */
export const directApiFetch: typeof fetch = (input, options) => {
  const request = { ...options, dispatcher: directDispatcher }

  return fetch(input, request)
}
